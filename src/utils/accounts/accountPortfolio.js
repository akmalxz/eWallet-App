// src/utils/accounts/accountPortfolio.js
import { CLASSIFICATIONS } from './accountClassifications'
import { nextPayday, daysBetweenMY } from '../dateHelpers'
import { computeCommitmentSchedule } from '../commitments/commitmentSchedule'

const CLASSIFICATION_META_MAP = Object.fromEntries(
  CLASSIFICATIONS.map((c) => [c.key_name, c])
)

const NON_OPERATIONAL_CLASSES = new Set([
  'savings',
  'fixed_price_ut',
  'pilgrimage',
  'investment',
  'credit'
])

export const getClassificationMeta = (classification) => {
  const key = (classification || 'hub').toLowerCase()
  return (
    CLASSIFICATION_META_MAP[key] || {
      key_name: key,
      label: classification || 'Account',
      icon_name: 'Landmark',
      color_class: 'text-fg-subtle',
      bg_class: 'bg-surface-2',
      kind: 'asset',
      liquidity: 'liquid'
    }
  )
}

export const isLockedAccount = (acc) =>
  getClassificationMeta(acc?.classification).liquidity === 'locked'

export const isSemiLiquidAccount = (acc) =>
  getClassificationMeta(acc?.classification).liquidity === 'semi_liquid'

export const isSavingsAccount = (acc) =>
  (acc?.classification || '').toLowerCase() === 'savings'

/**
 * Resolve which active accounts are in scope for a given scope id.
 *   - 'all' or empty → all active accounts (not archived)
 *   - specific id    → that account, only if it's active
 */
export const resolveAccountScope = (accounts = [], scopeAccountId = 'all') => {
  const isAll = !scopeAccountId || scopeAccountId === 'all'
  const scopedAccounts = isAll
    ? (accounts || []).filter((a) => !a.is_archived)
    : (accounts || []).filter((a) => a.id === scopeAccountId && !a.is_archived)

  const accountIds = new Set(scopedAccounts.map((a) => a.id))

  const scopeLabel = isAll
    ? 'All accounts'
    : scopedAccounts[0]?.account_name || 'Account'

  return { isAll, scopedAccounts, accountIds, scopeLabel }
}

/**
 * Operational cash balance for the Bills radar:
 * excludes locked / semi-liquid wealth accounts and credit cards,
 * and excludes savings accounts unless explicitly designated to pay an active bill.
 */
export const computeOperationalBalance = ({
  accounts = [],
  commitments = []
} = {}) => {
  const billAccountIds = new Set(
    (commitments || [])
      .filter((c) => c.is_active && c.account_id)
      .map((c) => c.account_id)
  )

  return (accounts || [])
    .filter((a) => {
      if (a.is_archived) return false
      const cls = (a.classification || '').toLowerCase()
      if (cls === 'credit') return false
      if (!NON_OPERATIONAL_CLASSES.has(cls)) return true
      if (cls === 'savings' && billAccountIds.has(a.id)) return true
      return false
    })
    .reduce((sum, a) => sum + (Number(a.balance) || 0), 0)
}

/**
 * Spendable liquid cash (excluding savings, semi-liquid, and locked accounts)
 * net of unpaid commitments due before the next payday.
 */
export const computeSpendableCash = ({
  accounts = [],
  commitments = [],
  commitmentPayments = [],
  profile,
  now = new Date()
} = {}) => {
  const nonSavingsAccounts = (accounts || []).filter((a) => {
    if (a.is_archived) return false
    return (
      !isSavingsAccount(a) &&
      !isSemiLiquidAccount(a) &&
      !isLockedAccount(a)
    )
  })

  const nonSavingsBalance = nonSavingsAccounts.reduce(
    (sum, a) => sum + (Number(a.balance) || 0),
    0
  )

  const payday = nextPayday(
    now,
    () => false,
    profile?.payday_type,
    profile?.payday_date
  )
  const daysToPayday = Math.max(1, daysBetweenMY(now, payday))

  const schedule = computeCommitmentSchedule({
    commitments: commitments || [],
    payments: commitmentPayments || [],
    accounts: accounts || [],
    scopeAccountId: 'all',
    now,
    horizon: payday,
    paydayType: profile?.payday_type,
    paydayDate: profile?.payday_date
  })

  const unpaidBills = schedule?.total || 0
  const spendableCash = Math.max(0, nonSavingsBalance - unpaidBills)

  return {
    spendableCash,
    nonSavingsBalance,
    unpaidBills,
    daysToPayday,
    accountCount: nonSavingsAccounts.length
  }
}

/**
 * Daily spendable cash target synchronized between Trends and Categories views.
 */
export const computeSpendableDailyTarget = ({
  accounts = [],
  commitments = [],
  commitmentPayments = [],
  profile,
  now = new Date(),
  customLimit = null
} = {}) => {
  if (customLimit && Number(customLimit) > 0) return Number(customLimit)

  const { spendableCash, daysToPayday } = computeSpendableCash({
    accounts,
    commitments,
    commitmentPayments,
    profile,
    now
  })

  const pace = spendableCash / daysToPayday
  return pace >= 15 ? Math.max(20, Math.round(pace / 5) * 5) : 50
}

/**
 * Group active accounts by classification into assets and liabilities for Net Worth display.
 */
export const groupAccountsForNetWorth = (accounts = []) => {
  const active = (accounts || []).filter((a) => !a.is_archived)
  const byClass = new Map()

  for (const acc of active) {
    const key = acc.classification || 'hub'
    const existing = byClass.get(key) || { total: 0, accounts: [] }
    existing.total += Number(acc.balance) || 0
    existing.accounts.push(acc)
    byClass.set(key, existing)
  }

  const groups = [...byClass.entries()].map(([key, { total, accounts: list }]) => {
    const meta = getClassificationMeta(key)
    return {
      key,
      total,
      accounts: [...list].sort(
        (a, b) => (Number(b.balance) || 0) - (Number(a.balance) || 0)
      ),
      count: list.length,
      label: meta.label,
      kind: meta.kind,
      color: meta.color_class,
      iconName: meta.icon_name
    }
  })

  const assets = groups
    .filter((g) => g.kind === 'asset')
    .sort((a, b) => b.total - a.total)
  const liabilities = groups
    .filter((g) => g.kind === 'liability')
    .sort((a, b) => a.total - b.total)

  const totalAssets = assets.reduce((s, g) => s + g.total, 0)
  const totalLiabilities = Math.abs(
    liabilities.reduce((s, g) => s + g.total, 0)
  )

  return { active, assets, liabilities, totalAssets, totalLiabilities }
}
