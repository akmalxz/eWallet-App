// src/lib/ledger/createLedgerController.test.js
import { describe, it, expect } from 'vitest'
import { createLedgerController } from './createLedgerController'
import { createMemoryLedgerRepository } from './memoryLedgerRepository'

const USER_ID = 'user-1'
const OTHER_USER = 'user-2'
const FIXED_NOW = new Date('2026-10-15T04:00:00.000Z')

const makeRepoAndController = (initial = {}) => {
  const repository = createMemoryLedgerRepository({
    accounts: [
      { id: 'acc-1', user_id: USER_ID, account_name: 'Maybank', balance: 1000 },
      { id: 'acc-asb', user_id: USER_ID, account_name: 'ASB', balance: 5000 }
    ],
    categories: [
      { id: 'cat-food', user_id: USER_ID, name: 'Food', parent_id: null },
      { id: 'cat-lunch', user_id: USER_ID, name: 'Lunch', parent_id: 'cat-food' },
      { id: 'cat-other-food', user_id: OTHER_USER, name: 'Food', parent_id: null }
    ],
    transactions: [
      {
        id: 'tx-ocr',
        user_id: USER_ID,
        amount: 25,
        source_account_id: 'acc-1',
        destination_account_id: null,
        category: 'uncategorized',
        description: 'Receipt scan',
        needs_review: true,
        transaction_date: '2026-10-14T12:00:00.000Z'
      },
      {
        id: 'tx-sav',
        user_id: USER_ID,
        amount: 200,
        source_account_id: 'acc-1',
        destination_account_id: null,
        category: 'Savings > ASB',
        description: 'Monthly ASB',
        needs_review: false,
        transaction_date: '2026-10-10T12:00:00.000Z'
      },
      {
        id: 'tx-other',
        user_id: OTHER_USER,
        amount: 99,
        source_account_id: 'acc-x',
        destination_account_id: null,
        category: 'Food > Lunch',
        description: 'Other user lunch',
        needs_review: false,
        transaction_date: '2026-10-10T12:00:00.000Z'
      }
    ],
    commitments: [
      { id: 'cm-1', user_id: USER_ID, name: 'Internet', amount: 100 },
      { id: 'cm-other', user_id: OTHER_USER, name: 'Other', amount: 50 }
    ],
    commitmentPayments: [
      { id: 'pmt-1', user_id: USER_ID, commitment_id: 'cm-1', period_year: 2026, period_month: 10, status: 'paid' },
      { id: 'pmt-other', user_id: OTHER_USER, commitment_id: 'cm-other', period_year: 2026, period_month: 10, status: 'paid' }
    ],
    ...initial
  })

  const controller = createLedgerController({
    repository,
    userId: USER_ID,
    now: () => FIXED_NOW
  })

  return { repository, controller }
}

describe('createLedgerController', () => {
  it('approves OCR transaction and refreshes accounts, recentTransactions, and monthlyData', async () => {
    const { repository, controller } = makeRepoAndController()

    const invalid = await controller.approveTransaction('tx-ocr', { category: 'uncategorized' })
    expect(invalid.ok).toBe(false)
    expect(invalid.severity).toBe('warning')

    const res = await controller.approveTransaction('tx-ocr', {
      category: 'Food > Lunch',
      date: '2026-10-15',
      description: 'Nasi Lemak'
    })

    expect(res.ok).toBe(true)
    const approved = repository.state.transactions.find((t) => t.id === 'tx-ocr')
    expect(approved.needs_review).toBe(false)
    expect(approved.category).toBe('Food > Lunch')
    expect(approved.description).toBe('Nasi Lemak')

    // Previously approveTransaction forgot fetchAccounts; verify all 3 run.
    expect(repository.calls.fetchAccounts).toHaveLength(1)
    expect(repository.calls.fetchRecentTransactions).toHaveLength(1)
    expect(repository.calls.fetchMonthlyData).toHaveLength(1)
  })

  it('creates, edits with validation, and deletes transactions with full cascade refresh', async () => {
    const { repository, controller } = makeRepoAndController()

    const createRes = await controller.createTransaction({
      amount: 15.5,
      description: 'Coffee',
      category: 'Food > Lunch',
      source_account_id: 'acc-1',
      destination_account_id: null,
      transaction_date: '2026-10-15T12:00:00.000Z',
      needs_review: false
    })
    expect(createRes.ok).toBe(true)
    expect(createRes.snapshot.recentTransactions.some((t) => t.description === 'Coffee')).toBe(true)

    const badEdit = await controller.editTransaction('tx-sav', {
      amount: 0,
      description: 'Valid',
      category: 'Food'
    })
    expect(badEdit.ok).toBe(false)
    expect(badEdit.severity).toBe('error')

    const editRes = await controller.editTransaction('tx-ocr', {
      amount: 30,
      description: 'Edited Meal',
      category: 'Food > Lunch',
      source_account_id: 'acc-1',
      destination_account_id: null,
      transaction_date: '2026-10-15'
    })
    expect(editRes.ok).toBe(true)
    expect(repository.state.transactions.find((t) => t.id === 'tx-ocr').amount).toBe(30)

    const delRes = await controller.deleteTransaction('tx-ocr')
    expect(delRes.ok).toBe(true)
    expect(repository.state.transactions.find((t) => t.id === 'tx-ocr')).toBeUndefined()
  })

  it('migrates savings transactions to transfers and refreshes ledger', async () => {
    const { repository, controller } = makeRepoAndController()

    const res = await controller.migrateSavings(['tx-sav'], 'acc-asb')
    expect(res.ok).toBe(true)

    const migrated = repository.state.transactions.find((t) => t.id === 'tx-sav')
    expect(migrated.destination_account_id).toBe('acc-asb')
    expect(migrated.category).toBe('Transfer')
    expect(res.snapshot.monthlyInflows.some((t) => t.id === 'tx-sav')).toBe(true)
  })

  it('renames and deletes categories scoped strictly to userId and cascades transactions', async () => {
    const { repository, controller } = makeRepoAndController({
      transactions: [
        {
          id: 'tx-food',
          user_id: USER_ID,
          amount: 12,
          source_account_id: 'acc-1',
          destination_account_id: null,
          category: 'Food > Lunch',
          transaction_date: '2026-10-12T12:00:00.000Z'
        },
        {
          id: 'tx-other',
          user_id: OTHER_USER,
          amount: 99,
          source_account_id: 'acc-x',
          destination_account_id: null,
          category: 'Food > Lunch',
          transaction_date: '2026-10-12T12:00:00.000Z'
        }
      ]
    })

    await controller.renameCategory({
      categoryId: 'cat-food',
      oldName: 'Food',
      newName: 'Dining',
      isSub: false,
      subCategories: [{ id: 'cat-lunch', name: 'Lunch' }]
    })

    expect(repository.state.transactions.find((t) => t.id === 'tx-food').category).toBe('Dining > Lunch')
    expect(repository.state.transactions.find((t) => t.id === 'tx-other').category).toBe('Food > Lunch')

    await controller.deleteCategory({
      categoryId: 'cat-food',
      fullName: 'Dining',
      isSub: false
    })

    expect(repository.state.transactions.find((t) => t.id === 'tx-food').category).toBe('Uncategorized')
    expect(repository.state.categories.find((c) => c.id === 'cat-food')).toBeUndefined()
    expect(repository.state.categories.find((c) => c.id === 'cat-other-food')).toBeDefined()
  })

  it('refreshAll scopes queries to userId and refreshes accounts, commitments, and monthly data', async () => {
    const { repository, controller } = makeRepoAndController()
    const snapshot = await controller.refreshAll()

    expect(snapshot.commitments.map((c) => c.id)).toEqual(['cm-1'])
    expect(snapshot.commitmentPayments.map((p) => p.id)).toEqual(['pmt-1'])
    expect(repository.calls.fetchAccounts).toEqual([USER_ID])
    expect(repository.calls.fetchCommitments).toEqual([USER_ID])
    expect(repository.calls.fetchMonthlyData).toHaveLength(1)
  })
})
