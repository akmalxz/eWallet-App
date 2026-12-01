// src/utils/analytics/transactionClassifier.test.js
import { describe, it, expect } from 'vitest'
import {
  isIncomeCategory,
  isCommitmentPayment,
  isSavingsContributionCategory,
  classifyTransaction,
  isRealExpense,
  partitionTransactions,
  computeDailyTotals,
  computeSavingsRateMetrics
} from './transactionClassifier'

describe('transactionClassifier', () => {
  it('prioritizes Income-prefixed category over source-only shape across all helpers', () => {
    const misloggedSalary = {
      id: 'tx-salary',
      amount: 5000,
      source_account_id: 'acc-main',
      destination_account_id: null,
      category: 'Income > Salary',
      transaction_date: '2026-10-15T12:00:00.000Z'
    }

    expect(isIncomeCategory(misloggedSalary)).toBe(true)
    expect(classifyTransaction(misloggedSalary)).toBe('income')
    expect(isRealExpense(misloggedSalary)).toBe(false)
    expect(computeDailyTotals([misloggedSalary])).toEqual({
      moneyIn: 5000,
      moneyOut: 0
    })

    const partitioned = partitionTransactions([misloggedSalary])
    expect(partitioned.income).toHaveLength(1)
    expect(partitioned.expenses).toHaveLength(0)
    expect(partitioned.everydayExpenses).toHaveLength(0)
  })

  it('partitions expenses, commitments, income, and transfers accurately', () => {
    const txs = [
      { id: 'e1', amount: 25, source_account_id: 'a1', destination_account_id: null, category: 'Food > Lunch' },
      { id: 'c1', amount: 150, source_account_id: 'a1', destination_account_id: null, category: 'Commitments', metadata: { commitment_id: 'cm1' } },
      { id: 'i1', amount: 3000, source_account_id: null, destination_account_id: 'a1', category: 'Income' },
      { id: 't1', amount: 500, source_account_id: 'a1', destination_account_id: 'a2', category: 'Transfer' }
    ]

    const result = partitionTransactions(txs)
    expect(result.expenses.map(t => t.id)).toEqual(['e1', 'c1'])
    expect(result.everydayExpenses.map(t => t.id)).toEqual(['e1'])
    expect(result.commitments.map(t => t.id)).toEqual(['c1'])
    expect(result.income.map(t => t.id)).toEqual(['i1'])
    expect(result.transfers.map(t => t.id)).toEqual(['t1'])
    expect(isCommitmentPayment(txs[1])).toBe(true)
    expect(computeDailyTotals(txs)).toEqual({ moneyIn: 3000, moneyOut: 175 })
  })

  it('detects savings contributions only for recognized wealth keywords under Savings >', () => {
    expect(isSavingsContributionCategory('Savings > ASB')).toBe(true)
    expect(isSavingsContributionCategory('Savings > Tabung Haji')).toBe(true)
    expect(isSavingsContributionCategory('Savings > EPF Voluntary')).toBe(true)
    expect(isSavingsContributionCategory('Savings > Gift')).toBe(false)
    expect(isSavingsContributionCategory('Food > ASB Cafe')).toBe(false)
  })

  it('computes savings rate metrics across pay cycles and excludes intra-wealth transfers', () => {
    const now = new Date(Date.UTC(2026, 9, 15, 4, 0, 0)) // Oct 15 MY
    const accounts = [
      { id: 'hub', classification: 'hub', is_archived: false },
      { id: 'asb', classification: 'fixed_price_ut', is_archived: false },
      { id: 'th', classification: 'pilgrimage', is_archived: false }
    ]

    const transactions = [
      { id: 'exp1', amount: 1000, source_account_id: 'hub', destination_account_id: null, category: 'Food > Groceries', transaction_date: '2026-10-10T04:00:00.000Z' },
      { id: 'sal-mis', amount: 4000, source_account_id: 'hub', destination_account_id: null, category: 'Income > Bonus', transaction_date: '2026-10-05T04:00:00.000Z' }
    ]

    const inflows = [
      { id: 'inc1', amount: 1000, source_account_id: null, destination_account_id: 'hub', category: 'Income > Freelance', transaction_date: '2026-10-08T04:00:00.000Z' },
      { id: 'w1', amount: 800, source_account_id: 'hub', destination_account_id: 'asb', category: 'Transfer', transaction_date: '2026-10-12T04:00:00.000Z' },
      { id: 'w-intra', amount: 300, source_account_id: 'asb', destination_account_id: 'th', category: 'Transfer', transaction_date: '2026-10-13T04:00:00.000Z' }
    ]

    const metrics = computeSavingsRateMetrics({
      transactions,
      inflows,
      accounts,
      profile: { payday_type: 'fixed_day', payday_date: 1 },
      now
    })

    expect(metrics.hasIncome).toBe(true)
    expect(metrics.current.income).toBe(5000)
    expect(metrics.current.consumption).toBe(1000)
    expect(metrics.current.savings).toBe(4000)
    expect(metrics.current.rate).toBe(80)
    expect(metrics.current.wealthContribution).toBe(800)
  })
})
