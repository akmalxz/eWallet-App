// src/utils/analytics/transactionClassifier.js
import { getPayCycle } from '../dateHelpers'

export const SAVINGS_SUBCATEGORY_KEYWORDS = [
  'asb',
  'asnb',
  'asm',
  'tabung haji',
  'tabunghaji',
  'epf',
  'prs'
]

const WEALTH_CLASSIFICATIONS = new Set([
  'fixed_price_ut',
  'pilgrimage',
  'investment'
])

/**
 * True when the transaction's category denotes income ("Income" or "Income > ...").
 * Handles mislogged salaries recorded with source_account_id and null destination.
 */
export const isIncomeCategory = (tx) =>
  (tx?.category || '').toLowerCase().trim().startsWith('income')

/**
 * True when the transaction represents a scheduled bill / commitment payment.
 */
export const isCommitmentPayment = (tx) => {
  if (!tx) return false
  const meta = tx.metadata
  if (meta && typeof meta === 'object' && meta.commitment_id) return true
  const cat = (tx.category || '').trim()
  return cat === 'Commitments'
}

/**
 * True when a "Savings > ..." category represents a genuine wealth contribution
 * (e.g. ASB, ASNB, ASM, Tabung Haji, EPF, PRS) rather than a generic gift/expense.
 */
export const isSavingsContributionCategory = (category) => {
  const lower = (category || '').toLowerCase().trim()
  if (!lower.startsWith('savings > ')) return false
  const sub = lower.replace('savings > ', '').trim()
  return SAVINGS_SUBCATEGORY_KEYWORDS.some((kw) => sub.includes(kw))
}

/**
 * Canonical classification of a transaction:
 * - 'income'     : Income-prefixed category OR destination set without source
 * - 'commitment' : Real outflow linked to a commitment / Commitments category
 * - 'everyday'   : Real outflow not tied to a commitment
 * - 'transfer'   : Both source and destination accounts set (non-Income category)
 * - 'other'      : Non-positive amount or missing both accounts without Income category
 */
export const classifyTransaction = (tx) => {
  if (!tx) return 'other'
  const amt = Number(tx.amount) || 0
  if (amt <= 0) return 'other'

  if (isIncomeCategory(tx)) return 'income'

  const hasSource = Boolean(tx.source_account_id)
  const hasDest = Boolean(tx.destination_account_id)

  if (hasSource && !hasDest) {
    return isCommitmentPayment(tx) ? 'commitment' : 'everyday'
  }
  if (!hasSource && hasDest) return 'income'
  if (hasSource && hasDest) return 'transfer'
  return 'other'
}

/**
 * True when a transaction is a positive real expense (everyday or commitment outflow),
 * excluding transfers and mislogged Income-categorized rows.
 */
export const isRealExpense = (tx) => {
  const kind = classifyTransaction(tx)
  return kind === 'everyday' || kind === 'commitment'
}

/**
 * Partition raw transactions into canonical buckets for analytics views.
 */
export const partitionTransactions = (transactions = []) => {
  const expenses = []
  const everydayExpenses = []
  const commitments = []
  const income = []
  const transfers = []

  for (const tx of transactions || []) {
    const kind = classifyTransaction(tx)
    if (kind === 'income') {
      income.push(tx)
    } else if (kind === 'everyday') {
      expenses.push(tx)
      everydayExpenses.push(tx)
    } else if (kind === 'commitment') {
      expenses.push(tx)
      commitments.push(tx)
    } else if (kind === 'transfer') {
      transfers.push(tx)
    }
  }

  return { expenses, everydayExpenses, commitments, income, transfers }
}

/**
 * Compute daily/list inflow and outflow totals using canonical classification.
 */
export const computeDailyTotals = (transactions = []) => {
  let moneyIn = 0
  let moneyOut = 0

  for (const tx of transactions || []) {
    const amt = Number(tx?.amount) || 0
    const kind = classifyTransaction(tx)
    if (kind === 'income') moneyIn += amt
    else if (kind === 'everyday' || kind === 'commitment') moneyOut += amt
  }

  return { moneyIn, moneyOut }
}

/**
 * Pure savings rate engine across current and previous pay cycles.
 * Keeps Income-category priority and wealth-transfer tracking in lockstep with
 * Analytics and Burn Rate classification rules.
 */
export const computeSavingsRateMetrics = ({
  transactions = [],
  inflows = [],
  accounts = [],
  profile,
  now = new Date()
} = {}) => {
  const paydayType = profile?.payday_type
  const paydayDate = profile?.payday_date

  const { startDate: currentStart, endDate: currentEnd } = getPayCycle(
    now,
    paydayType,
    paydayDate
  )
  const prevEndSeed = new Date(currentStart.getTime() - 86400000)
  const { startDate: prevStart, endDate: prevEnd } = getPayCycle(
    prevEndSeed,
    paydayType,
    paydayDate
  )

  const inRange = (dateStr, start, end) => {
    const d = new Date(dateStr)
    return d >= start && d <= end
  }

  const wealthIds = new Set(
    (accounts || [])
      .filter((a) => !a.is_archived && WEALTH_CLASSIFICATIONS.has(a.classification))
      .map((a) => a.id)
  )

  const calcForRange = (start, end) => {
    let income = 0
    let consumption = 0
    let wealthContribution = 0

    for (const tx of transactions || []) {
      if (!inRange(tx.transaction_date, start, end)) continue
      const amt = Number(tx.amount) || 0
      if (isIncomeCategory(tx)) {
        income += amt
        continue
      }
      consumption += amt
    }

    for (const tx of inflows || []) {
      if (!inRange(tx.transaction_date, start, end)) continue
      const amt = Number(tx.amount) || 0

      if (!tx.source_account_id || isIncomeCategory(tx)) {
        income += amt
        continue
      }

      if (
        wealthIds.has(tx.destination_account_id) &&
        !wealthIds.has(tx.source_account_id)
      ) {
        wealthContribution += amt
      }
    }

    const savings = income - consumption
    const rate = income > 0 ? (savings / income) * 100 : null

    return { income, consumption, savings, rate, wealthContribution }
  }

  const current = calcForRange(currentStart, currentEnd)
  const previous = calcForRange(prevStart, prevEnd)

  const trendPctPoints =
    current.rate !== null && previous.rate !== null
      ? current.rate - previous.rate
      : null

  return {
    current,
    previous,
    trendPctPoints,
    hasIncome: current.income > 0
  }
}
