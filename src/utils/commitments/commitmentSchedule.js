// src/utils/commitments/commitmentSchedule.js
import {
  toMYDate,
  dayKey,
  dueDateForMonth,
  daysBetweenMY,
  getPayCycle
} from '../dateHelpers'
import { resolveAccountScope } from '../accounts/accountPortfolio'

// How many calendar months back to look for unpaid periods
const CARRY_OVER_MONTHS = 3

/**
 * Parse a "YYYY-MM-DD" date-only string into { year, monthIdx, day }
 * without going through JS Date (which would apply the local timezone).
 */
const parseDateOnly = (dateStr) => {
  if (!dateStr) return null
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number)
  if (!y || !m || !d) return null
  return { year: y, monthIdx: m - 1, day: d }
}

/**
 * Resolve the billing day-of-month for a commitment (honouring first_payment_date for BNPL).
 */
const getCommitmentDueDay = (comm) => {
  if (comm.kind === 'bnpl' && comm.first_payment_date) {
    return parseDateOnly(comm.first_payment_date)?.day ?? null
  }
  return comm.due_day_of_month ?? null
}

export const computeCommitmentSchedule = ({
  commitments = [],
  payments = [],
  accounts = [],
  scopeAccountId = 'all',
  now = new Date(),
  horizon = null,
  paydayType = 'last_working_day',
  paydayDate = null
}) => {
  const { accountIds } = resolveAccountScope(accounts, scopeAccountId)
  const nowMY = toMYDate(now)
  const { startDate: cycleStart, endDate: cycleEnd } = getPayCycle(
    now,
    paydayType,
    paydayDate
  )
  const cycleStartKey = dayKey(cycleStart)
  const cycleEndKey = dayKey(cycleEnd)

  // If no horizon is passed (e.g., from Dashboard radar), use the end of the current pay cycle
  const horizonFinal = horizon || new Date(cycleEnd.getTime() + 86400000)

  const horizonKey = dayKey(horizonFinal)
  const horizonMY = toMYDate(horizonFinal)
  const horizonYear = horizonMY.getUTCFullYear()
  const horizonMonthIdx = horizonMY.getUTCMonth()

  const oldestMY = new Date(Date.UTC(
    nowMY.getUTCFullYear(),
    nowMY.getUTCMonth() - CARRY_OVER_MONTHS,
    1
  ))
  const oldestYear = oldestMY.getUTCFullYear()
  const oldestMonthIdx = oldestMY.getUTCMonth()

  // Index payments in one pass for O(1) period lookup and BNPL/delete counts.
  const handledKeys = new Set()
  const paidCountByCommitment = new Map()
  const paymentCountByCommitment = new Map()
  const paymentsByCommitment = new Map()

  for (const p of payments) {
    handledKeys.add(`${p.commitment_id}:${p.period_year}:${p.period_month}`)
    paymentCountByCommitment.set(
      p.commitment_id,
      (paymentCountByCommitment.get(p.commitment_id) || 0) + 1
    )
    if (p.status === 'paid') {
      paidCountByCommitment.set(
        p.commitment_id,
        (paidCountByCommitment.get(p.commitment_id) || 0) + 1
      )
    }
    if (!paymentsByCommitment.has(p.commitment_id)) {
      paymentsByCommitment.set(p.commitment_id, [])
    }
    paymentsByCommitment.get(p.commitment_id).push(p)
  }

  const unpaidPeriods = []
  const paidPeriods = []
  const skippedPeriods = []
  const needsAttention = []
  const commitmentById = new Map()

  for (const comm of commitments) {
    commitmentById.set(comm.id, comm)
    if (!comm.is_active) continue

    const isBnpl = comm.kind === 'bnpl'

    // Project current-cycle paid and skipped instances across ALL payment rows
    // so prior-month payments never shadow the current cycle.
    const dueDay = getCommitmentDueDay(comm)
    if (dueDay != null) {
      const commPayments = paymentsByCommitment.get(comm.id) || []
      for (const pmt of commPayments) {
        if (pmt.status !== 'paid' && pmt.status !== 'skipped') continue
        const due = dueDateForMonth(dueDay, pmt.period_year, pmt.period_month - 1)
        const dueKeyStr = dayKey(due)
        if (dueKeyStr >= cycleStartKey && dueKeyStr <= cycleEndKey) {
          const entry = {
            commitmentId: comm.id,
            commitment: comm,
            pmt,
            periodYear: pmt.period_year,
            periodMonth: pmt.period_month,
            dueDate: due,
            dueKey: dueKeyStr,
            amount: Number(comm.amount) || 0,
            accountId: comm.account_id
          }
          if (pmt.status === 'paid') paidPeriods.push(entry)
          else skippedPeriods.push(entry)
        }
      }
    }

    // Completed BNPL plans are history — no unpaid periods or attention flags.
    if (isBnpl && comm.term_months != null) {
      const paid = paidCountByCommitment.get(comm.id) || 0
      if (paid >= comm.term_months) continue
    }

    // Account checks
    if (!comm.account_id) {
      needsAttention.push({ commitment: comm, reason: 'no_account' })
      continue
    }
    if (!accountIds.has(comm.account_id)) {
      const acc = accounts.find(a => a.id === comm.account_id)
      needsAttention.push({
        commitment: comm,
        reason: acc?.is_archived ? 'archived' : 'out_of_scope'
      })
      continue
    }

    // --- Determine starting cursor + skip-floor key ---
    let cy, cm, startKey, dayForMonth

    if (isBnpl && comm.first_payment_date) {
      const fp = parseDateOnly(comm.first_payment_date)
      if (!fp) continue

      const fpIsAfterOldest =
        fp.year > oldestYear ||
        (fp.year === oldestYear && fp.monthIdx >= oldestMonthIdx)

      if (fpIsAfterOldest) {
        cy = fp.year
        cm = fp.monthIdx
      } else {
        cy = oldestYear
        cm = oldestMonthIdx
      }

      startKey = String(comm.first_payment_date).slice(0, 10)
      dayForMonth = fp.day
    } else {
      const createdMY = comm.created_at ? toMYDate(new Date(comm.created_at)) : null
      const createdYear = createdMY ? createdMY.getUTCFullYear() : null
      const createdMonthIdx = createdMY ? createdMY.getUTCMonth() : null
      startKey = comm.created_at ? dayKey(new Date(comm.created_at)) : null
      dayForMonth = comm.due_day_of_month

      if (createdMY) {
        const createdIsAfterOldest =
          createdYear > oldestYear ||
          (createdYear === oldestYear && createdMonthIdx >= oldestMonthIdx)
        if (createdIsAfterOldest) {
          cy = createdYear
          cm = createdMonthIdx
        } else {
          cy = oldestYear
          cm = oldestMonthIdx
        }
      } else {
        cy = oldestYear
        cm = oldestMonthIdx
      }
    }

    // Cursor is past the horizon → nothing to generate
    if (cy > horizonYear || (cy === horizonYear && cm > horizonMonthIdx)) {
      continue
    }

    // --- Walk months ---
    while (cy < horizonYear || (cy === horizonYear && cm <= horizonMonthIdx)) {
      const dueDate = dueDateForMonth(dayForMonth, cy, cm)
      const dueKey = dayKey(dueDate)

      const skipDueToBeforeStart = startKey && dueKey < startKey
      const skipDueToAfterHorizon = dueKey > horizonKey
      const skipDueToHandled = handledKeys.has(`${comm.id}:${cy}:${cm + 1}`)

      if (!skipDueToBeforeStart && !skipDueToAfterHorizon && !skipDueToHandled) {
        const diffDays = daysBetweenMY(now, dueDate)
        const daysOverdue = diffDays < 0 ? -diffDays : 0
        const daysUntil = diffDays > 0 ? diffDays : 0

        unpaidPeriods.push({
          commitmentId: comm.id,
          commitment: comm,
          periodYear: cy,
          periodMonth: cm + 1,
          dueDate,
          daysOverdue,
          daysUntil,
          amount: Number(comm.amount) || 0,
          accountId: comm.account_id,
          accountShort: false
        })
      }

      cm++
      if (cm > 11) { cm = 0; cy++ }
    }
  }

  unpaidPeriods.sort((a, b) => {
    if (a.daysOverdue !== b.daysOverdue) return b.daysOverdue - a.daysOverdue
    if (a.daysUntil !== b.daysUntil) return a.daysUntil - b.daysUntil
    return b.amount - a.amount
  })

  const byDueDay = (a, b) =>
    (a.commitment.due_day_of_month ?? 0) - (b.commitment.due_day_of_month ?? 0)
  paidPeriods.sort(byDueDay)
  skippedPeriods.sort(byDueDay)

  const total = unpaidPeriods.reduce((s, p) => s + p.amount, 0)

  // ----- Cumulative per-account shortfall -----
  const byAccount = new Map()
  for (const p of unpaidPeriods) {
    if (!byAccount.has(p.accountId)) byAccount.set(p.accountId, [])
    byAccount.get(p.accountId).push(p)
  }

  const accountShortfalls = []

  for (const [accountId, periods] of byAccount.entries()) {
    const account = accounts.find(a => a.id === accountId)
    if (!account) continue

    const ordered = [...periods].sort((a, b) => a.dueDate - b.dueDate)

    let running = 0
    let firstShortIdx = -1

    for (let i = 0; i < ordered.length; i++) {
      running += ordered[i].amount
      if (firstShortIdx === -1 && running > (Number(account.balance) || 0)) {
        firstShortIdx = i
      }
      if (firstShortIdx !== -1) {
        ordered[i].accountShort = true
      }
    }

    if (firstShortIdx !== -1) {
      accountShortfalls.push({
        accountId,
        accountName: account.account_name,
        balance: Number(account.balance) || 0,
        totalRequired: running,
        shortfall: running - (Number(account.balance) || 0)
      })
    }
  }

  accountShortfalls.sort((a, b) => b.shortfall - a.shortfall)

  // ----- Calendar day summary (unpaid + paid) -----
  const calendarDays = new Map()
  const getDayEntry = (key) => {
    if (!calendarDays.has(key)) {
      calendarDays.set(key, { unpaid: 0, paid: 0, unpaidTotal: 0, paidTotal: 0 })
    }
    return calendarDays.get(key)
  }

  for (const p of unpaidPeriods) {
    const entry = getDayEntry(dayKey(p.dueDate))
    entry.unpaid += 1
    entry.unpaidTotal += p.amount
  }

  for (const pmt of payments) {
    if (pmt.status !== 'paid') continue
    const comm = commitmentById.get(pmt.commitment_id)
    if (!comm) continue
    const dueDay = getCommitmentDueDay(comm)
    if (dueDay == null) continue
    const due = dueDateForMonth(dueDay, pmt.period_year, pmt.period_month - 1)
    const entry = getDayEntry(dayKey(due))
    entry.paid += 1
    entry.paidTotal += Number(comm.amount) || 0
  }

  return {
    unpaidPeriods,
    paidPeriods,
    skippedPeriods,
    total,
    needsAttention,
    accountShortfalls,
    paidCountByCommitment,
    paymentCountByCommitment,
    calendarDays
  }
}
