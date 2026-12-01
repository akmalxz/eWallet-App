// src/utils/accounts/accountPortfolio.test.js
import { describe, it, expect } from 'vitest'
import {
  isLockedAccount,
  isSemiLiquidAccount,
  isSavingsAccount,
  resolveAccountScope,
  computeOperationalBalance,
  computeSpendableCash,
  computeSpendableDailyTarget,
  groupAccountsForNetWorth
} from './accountPortfolio'

const NOW = new Date(Date.UTC(2026, 9, 15, 4, 0, 0)) // Oct 15 MY

const ACCOUNTS = [
  { id: 'hub', account_name: 'Maybank', classification: 'hub', balance: 2000, is_archived: false },
  { id: 'sav', account_name: 'Goals', classification: 'savings', balance: 1500, is_archived: false },
  { id: 'asb', account_name: 'ASB', classification: 'fixed_price_ut', balance: 10000, is_archived: false },
  { id: 'inv', account_name: 'Stocks', classification: 'investment', balance: 5000, is_archived: false },
  { id: 'cc', account_name: 'Visa', classification: 'credit', balance: -600, is_archived: false },
  { id: 'old', account_name: 'Old', classification: 'hub', balance: 999, is_archived: true }
]

describe('accountPortfolio', () => {
  it('classifies liquidity tiers consistently from CLASSIFICATIONS', () => {
    expect(isLockedAccount(ACCOUNTS[3])).toBe(true)
    expect(isLockedAccount(ACCOUNTS[4])).toBe(true)
    expect(isLockedAccount(ACCOUNTS[0])).toBe(false)

    expect(isSemiLiquidAccount(ACCOUNTS[2])).toBe(true)
    expect(isSemiLiquidAccount(ACCOUNTS[1])).toBe(false)

    expect(isSavingsAccount(ACCOUNTS[1])).toBe(true)
  })

  it('resolves account scope excluding archived accounts', () => {
    const all = resolveAccountScope(ACCOUNTS, 'all')
    expect(all.accountIds.has('old')).toBe(false)
    expect(all.scopedAccounts).toHaveLength(5)

    const one = resolveAccountScope(ACCOUNTS, 'hub')
    expect(one.scopeLabel).toBe('Maybank')
    expect(one.scopedAccounts).toHaveLength(1)
  })

  it('computes operational balance including savings only when funding an active bill', () => {
    expect(computeOperationalBalance({ accounts: ACCOUNTS, commitments: [] })).toBe(2000)

    const commitments = [{ id: 'c1', is_active: true, account_id: 'sav' }]
    expect(computeOperationalBalance({ accounts: ACCOUNTS, commitments })).toBe(3500)
  })

  it('computes spendable cash and daily target excluding savings and wealth accounts', () => {
    const res = computeSpendableCash({
      accounts: ACCOUNTS,
      commitments: [
        {
          id: 'c1',
          name: 'Internet',
          amount: 100,
          due_day_of_month: 20,
          account_id: 'hub',
          is_active: true,
          created_at: '2026-10-01T00:00:00.000Z'
        }
      ],
      commitmentPayments: [],
      profile: { payday_type: 'fixed_day', payday_date: 30 },
      now: NOW
    })

    expect(res.nonSavingsBalance).toBe(2000)
    expect(res.unpaidBills).toBe(100)
    expect(res.spendableCash).toBe(1900)
    expect(res.accountCount).toBe(1)

    expect(
      computeSpendableDailyTarget({
        accounts: ACCOUNTS,
        commitments: [],
        commitmentPayments: [],
        profile: { payday_type: 'fixed_day', payday_date: 30 },
        now: NOW,
        customLimit: 75
      })
    ).toBe(75)
  })

  it('groups active accounts into assets and liabilities for Net Worth', () => {
    const nw = groupAccountsForNetWorth(ACCOUNTS)
    expect(nw.active).toHaveLength(5)
    expect(nw.totalAssets).toBe(18500)
    expect(nw.totalLiabilities).toBe(600)
    expect(nw.assets[0].key).toBe('fixed_price_ut')
    expect(nw.liabilities[0].key).toBe('credit')
  })
})
