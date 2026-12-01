// src/lib/split/supabaseSplitRepository.js
import { supabase } from '../supabaseClient'
import { buildLockSessionPayloads } from '../../utils/split/splitSettlement'

/**
 * Production SplitDebtsRepository adapter backed by Supabase tables and RPCs.
 */
export const supabaseSplitRepository = {
  async fetchActiveDebts(userId) {
    const { data: debtRows, error: debtErr } = await supabase
      .from('split_debts')
      .select(
        'id, amount, status, created_at, creditor_id, debtor_user_id, debtor_contact_id, session_id, debtor_marked_paid_at, dispute_status, dispute_reason'
      )
      .or(`creditor_id.eq.${userId},debtor_user_id.eq.${userId}`)
      .in('status', ['pending', 'pending_confirmation'])
      .order('created_at', { ascending: false })

    if (debtErr) throw debtErr
    const rows = debtRows || []

    const userIds = new Set()
    const contactIds = new Set()
    const sessionIds = new Set()
    rows.forEach((r) => {
      if (r.debtor_user_id) userIds.add(r.debtor_user_id)
      if (r.creditor_id) userIds.add(r.creditor_id)
      if (r.debtor_contact_id) contactIds.add(r.debtor_contact_id)
      if (r.session_id) sessionIds.add(r.session_id)
    })
    userIds.delete(userId)

    const [profilesRes, contactsRes, sessionsRes] = await Promise.all([
      userIds.size
        ? supabase
            .from('profiles')
            .select('id, first_name, username')
            .in('id', [...userIds])
        : Promise.resolve({ data: [] }),
      contactIds.size
        ? supabase
            .from('contacts')
            .select('id, name')
            .in('id', [...contactIds])
        : Promise.resolve({ data: [] }),
      sessionIds.size
        ? supabase
            .from('split_sessions')
            .select(
              'id, merchant, subtotal, tax, service_charge, total, created_at'
            )
            .in('id', [...sessionIds])
        : Promise.resolve({ data: [] })
    ])

    const profileMap = {}
    ;(profilesRes.data || []).forEach((p) => {
      profileMap[p.id] = p
    })

    const contactMap = {}
    ;(contactsRes.data || []).forEach((c) => {
      contactMap[c.id] = c
    })

    const sessionMap = {}
    ;(sessionsRes.data || []).forEach((s) => {
      sessionMap[s.id] = s
    })

    return { debts: rows, profileMap, contactMap, sessionMap }
  },

  async fetchPendingCreditorCount(userId) {
    const { count, error } = await supabase
      .from('split_debts')
      .select('id', { count: 'exact', head: true })
      .eq('creditor_id', userId)
      .in('status', ['pending', 'pending_confirmation'])

    if (error) throw error
    return count || 0
  },

  async fetchSettledHistory(userId, limit = 20) {
    const { data: sessionRows, error: sessErr } = await supabase
      .from('split_sessions')
      .select(
        'id, merchant, total, subtotal, tax, service_charge, created_at, settled_at, host_id'
      )
      .eq('status', 'settled')
      .order('settled_at', { ascending: false, nullsFirst: false })
      .limit(limit + 1)

    if (sessErr) throw sessErr

    const rows = sessionRows || []
    const hasMore = rows.length > limit
    const sessions = rows.slice(0, limit)

    if (sessions.length === 0) {
      return { sessions: [], debtsBySession: {}, nameMap: {}, hasMore: false }
    }

    const sessionIds = sessions.map((s) => s.id)
    const { data: debtRows } = await supabase
      .from('split_debts')
      .select('id, session_id, amount, status, debtor_user_id, debtor_contact_id')
      .in('session_id', sessionIds)

    const debtsBySession = {}
    ;(debtRows || []).forEach((d) => {
      if (!debtsBySession[d.session_id]) debtsBySession[d.session_id] = []
      debtsBySession[d.session_id].push(d)
    })

    const userIds = new Set()
    const contactIds = new Set()
    ;(debtRows || []).forEach((d) => {
      if (d.debtor_user_id) userIds.add(d.debtor_user_id)
      if (d.debtor_contact_id) contactIds.add(d.debtor_contact_id)
    })
    sessions.forEach((s) => {
      if (s.host_id && s.host_id !== userId) userIds.add(s.host_id)
    })

    const [profilesRes, contactsRes] = await Promise.all([
      userIds.size
        ? supabase
            .from('profiles')
            .select('id, first_name, username')
            .in('id', [...userIds])
        : Promise.resolve({ data: [] }),
      contactIds.size
        ? supabase
            .from('contacts')
            .select('id, name')
            .in('id', [...contactIds])
        : Promise.resolve({ data: [] })
    ])

    const nameMap = {}
    ;(profilesRes.data || []).forEach((p) => {
      nameMap[p.id] = p.first_name || p.username || 'Unknown'
    })
    ;(contactsRes.data || []).forEach((c) => {
      nameMap[c.id] = c.name || 'Guest'
    })

    return { sessions, debtsBySession, nameMap, hasMore }
  },

  async lockSession({
    hostId,
    receiptData,
    claims,
    participants,
    ledgerPreview,
    logToLedger,
    logAccountId
  }) {
    const { data: session, error: sessionErr } = await supabase
      .from('split_sessions')
      .insert({
        host_id: hostId,
        merchant: receiptData.merchant,
        subtotal: receiptData.subtotal,
        tax: receiptData.tax || 0,
        service_charge: receiptData.service_charge || 0,
        total: receiptData.total,
        status: 'locked'
      })
      .select()
      .single()

    if (sessionErr) throw sessionErr

    const { claimsPayload, debtsPayload, transactionPayload } =
      buildLockSessionPayloads({
        sessionId: session.id,
        hostId,
        receiptData,
        claims,
        participants,
        ledgerPreview,
        logToLedger,
        logAccountId
      })

    let loggedTransaction = null
    if (transactionPayload) {
      const { data: tx, error: txErr } = await supabase
        .from('transactions')
        .insert([transactionPayload])
        .select()
        .single()
      if (txErr) throw txErr
      loggedTransaction = tx
    }

    if (claimsPayload.length > 0) {
      const { error: claimsErr } = await supabase
        .from('split_claims')
        .insert(claimsPayload)
      if (claimsErr) throw claimsErr
    }

    if (debtsPayload.length > 0) {
      const { error: debtsErr } = await supabase
        .from('split_debts')
        .insert(debtsPayload)
      if (debtsErr) throw debtsErr
    }

    return { session, loggedTransaction }
  },

  async settleDebt(debtId) {
    const { data, error } = await supabase.rpc('settle_split_debt', {
      p_debt_id: debtId
    })
    if (error) throw error
    if (!data?.success) throw new Error('Settlement failed')
  },

  async rejectDebtConfirmation(debtId) {
    const { data, error } = await supabase.rpc(
      'reject_split_debt_confirmation',
      { p_debt_id: debtId }
    )
    if (error) throw error
    if (!data?.success) throw new Error('Reject failed')
  },

  async markDebtPaid(debtId) {
    const { data, error } = await supabase.rpc('mark_split_debt_paid', {
      p_debt_id: debtId
    })
    if (error) throw error
    if (!data?.success) throw new Error('Mark failed')
  },

  async deleteSession(sessionId) {
    const { error: claimsErr } = await supabase
      .from('split_claims')
      .delete()
      .eq('session_id', sessionId)
    if (claimsErr) throw claimsErr

    const { error: debtsErr } = await supabase
      .from('split_debts')
      .delete()
      .eq('session_id', sessionId)
    if (debtsErr) throw debtsErr

    const { error: sessionErr } = await supabase
      .from('split_sessions')
      .delete()
      .eq('id', sessionId)
    if (sessionErr) throw sessionErr
  }
}
