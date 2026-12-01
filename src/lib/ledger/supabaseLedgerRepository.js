// src/lib/ledger/supabaseLedgerRepository.js
import { supabase } from '../supabaseClient'
import { monthKey } from '../../utils/dateHelpers'

/**
 * Production LedgerRepository adapter backed by Supabase tables/views and realtime.
 */
export const supabaseLedgerRepository = {
  async fetchAccounts(userId) {
    const { data, error } = await supabase
      .from('v_account_balances')
      .select('*')
      .eq('user_id', userId)
      .order('display_order', { ascending: true })

    if (error) throw error
    return (data || []).map((acc) => {
      const { account_id, ...rest } = acc
      return { id: account_id, ...rest }
    })
  },

  async fetchCategories(userId) {
    const { data, error } = await supabase
      .from('categories')
      .select('*')
      .eq('user_id', userId)
      .order('name')

    if (error) throw error
    return data || []
  },

  async fetchRecentTransactions(userId, options = {}) {
    const {
      limit = 50,
      offset = 0,
      search = '',
      accountId = '',
      category = '',
      subcategory = '',
      matchedAccountIds = []
    } = options

    const trimmedSearch = (search || '').trim()

    let query = supabase
      .from('transactions')
      .select(
        'id, amount, source_account_id, destination_account_id, category, transaction_date, description, needs_review, created_at, metadata'
      )
      .eq('user_id', userId)

    if (trimmedSearch) {
      const safeSearch = trimmedSearch.replace(/'/g, "''")
      const orClauses = [
        `description.ilike.%${safeSearch}%`,
        `category.ilike.%${safeSearch}%`
      ]
      if (Array.isArray(matchedAccountIds) && matchedAccountIds.length > 0) {
        const idList = matchedAccountIds.join(',')
        orClauses.push(`source_account_id.in.(${idList})`)
        orClauses.push(`destination_account_id.in.(${idList})`)
      }
      query = query.or(orClauses.join(','))
    }

    if (accountId) {
      query = query.or(
        `source_account_id.eq.${accountId},destination_account_id.eq.${accountId}`
      )
    }

    if (category && subcategory) {
      query = query.eq('category', `${category} > ${subcategory}`)
    } else if (category) {
      const safeCat = category.replace(/'/g, "''")
      query = query.or(
        `category.eq."${safeCat}",category.like."${safeCat} > %"`
      )
    }

    const { data, error } = await query
      .order('needs_review', { ascending: false })
      .order('transaction_date', { ascending: false })
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1)

    if (error) throw error
    const rows = data || []
    return { data: rows, hasMore: rows.length === limit }
  },

  async fetchCommitments(userId) {
    const { data, error } = await supabase
      .from('commitments')
      .select('*')
      .eq('user_id', userId)

    if (error) throw error
    return data || []
  },

  async fetchMonthlyData(userId, { startOfLastMonth, minPaymentYear }) {
    const [monthResult, paymentResult, inflowResult] = await Promise.all([
      supabase
        .from('transactions')
        .select(
          'id, amount, source_account_id, destination_account_id, category, transaction_date, description, needs_review, metadata'
        )
        .eq('user_id', userId)
        .is('destination_account_id', null)
        .gte('transaction_date', startOfLastMonth),
      supabase
        .from('commitments_payments')
        .select(
          'id, commitment_id, period_year, period_month, status, transaction_id, created_at'
        )
        .eq('user_id', userId)
        .gte('period_year', minPaymentYear),
      supabase
        .from('transactions')
        .select(
          'id, amount, source_account_id, destination_account_id, category, transaction_date, description, needs_review, metadata'
        )
        .eq('user_id', userId)
        .not('destination_account_id', 'is', null)
        .gte('transaction_date', startOfLastMonth)
    ])

    if (monthResult.error) throw monthResult.error
    if (paymentResult.error) throw paymentResult.error
    if (inflowResult.error) throw inflowResult.error

    return {
      monthlyExpenses: monthResult.data || [],
      commitmentPayments: paymentResult.data || [],
      monthlyInflows: inflowResult.data || []
    }
  },

  async fetchReceivables(userId, now = new Date()) {
    const { data: debts, error: debtsErr } = await supabase
      .from('split_debts')
      .select('id, amount, session_id')
      .eq('creditor_id', userId)
      .in('status', ['pending', 'pending_confirmation'])

    if (debtsErr) throw debtsErr
    if (!debts || debts.length === 0) return []

    const sessionIds = [...new Set(debts.map((d) => d.session_id).filter(Boolean))]
    const { data: sessions } = sessionIds.length
      ? await supabase
          .from('split_sessions')
          .select('id, created_at')
          .in('id', sessionIds)
      : { data: [] }

    const sessionMonth = new Map(
      (sessions || []).map((s) => [s.id, monthKey(s.created_at)])
    )
    const thisMonthK = monthKey(now)

    return debts.map((d) => ({
      id: d.id,
      amount: Number(d.amount) || 0,
      sessionId: d.session_id,
      sessionMonth: sessionMonth.get(d.session_id) || null,
      isThisMonth: sessionMonth.get(d.session_id) === thisMonthK
    }))
  },

  async createTransaction(payload) {
    const { error } = await supabase.from('transactions').insert([payload])
    if (error) throw error
  },

  async updateTransaction(id, payload, { select = false } = {}) {
    let q = supabase.from('transactions').update(payload).eq('id', id)
    if (select) q = q.select()
    const { error } = await q
    if (error) throw error
  },

  async deleteTransaction(id) {
    const { error } = await supabase.from('transactions').delete().eq('id', id)
    if (error) throw error
  },

  async migrateSavingsTransactions(ids, destinationAccountId) {
    const { error } = await supabase
      .from('transactions')
      .update({
        destination_account_id: destinationAccountId,
        category: 'Transfer'
      })
      .in('id', ids)

    if (error) throw error
  },

  async renameCategory({
    userId,
    categoryId,
    oldName,
    newName,
    isSub,
    parentName,
    subCategories = []
  }) {
    const { error: catError } = await supabase
      .from('categories')
      .update({ name: newName })
      .eq('id', categoryId)
      .eq('user_id', userId)

    if (catError) throw catError

    if (isSub) {
      const oldFullName = `${parentName} > ${oldName}`
      const newFullName = `${parentName} > ${newName}`
      const { error } = await supabase
        .from('transactions')
        .update({ category: newFullName })
        .eq('user_id', userId)
        .eq('category', oldFullName)
      if (error) throw error
      return
    }

    const { error: mainErr } = await supabase
      .from('transactions')
      .update({ category: newName })
      .eq('user_id', userId)
      .eq('category', oldName)
    if (mainErr) throw mainErr

    for (const sub of subCategories) {
      const { error: subErr } = await supabase
        .from('transactions')
        .update({ category: `${newName} > ${sub.name}` })
        .eq('user_id', userId)
        .eq('category', `${oldName} > ${sub.name}`)
      if (subErr) throw subErr
    }
  },

  async deleteCategory({ userId, categoryId, fullName, isSub }) {
    if (isSub) {
      const { error: txErr } = await supabase
        .from('transactions')
        .update({ category: 'Uncategorized' })
        .eq('user_id', userId)
        .eq('category', fullName)
      if (txErr) throw txErr
    } else {
      const { error: txErr } = await supabase
        .from('transactions')
        .update({ category: 'Uncategorized' })
        .eq('user_id', userId)
        .or(`category.eq."${fullName}",category.like."${fullName} > %"`)
      if (txErr) throw txErr
    }

    const { error } = await supabase
      .from('categories')
      .delete()
      .eq('id', categoryId)
      .eq('user_id', userId)

    if (error) throw error
  },

  subscribeTransactions(userId, onChange) {
    const channel = supabase
      .channel(`transactions_realtime_${userId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'transactions',
          filter: `user_id=eq.${userId}`
        },
        onChange
      )
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
    }
  }
}
