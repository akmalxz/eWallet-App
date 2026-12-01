// src/lib/ledger/memoryLedgerRepository.js

/**
 * In-memory LedgerRepository adapter for deterministic controller unit tests.
 */
export function createMemoryLedgerRepository(initial = {}) {
  const state = {
    accounts: [...(initial.accounts || [])],
    categories: [...(initial.categories || [])],
    transactions: [...(initial.transactions || [])],
    commitments: [...(initial.commitments || [])],
    commitmentPayments: [...(initial.commitmentPayments || [])],
    receivables: [...(initial.receivables || [])]
  }

  const calls = {
    fetchAccounts: [],
    fetchCategories: [],
    fetchRecentTransactions: [],
    fetchCommitments: [],
    fetchMonthlyData: [],
    fetchReceivables: []
  }

  let nextId = 1

  return {
    state,
    calls,

    async fetchAccounts(userId) {
      calls.fetchAccounts.push(userId)
      return state.accounts
        .filter((a) => a.user_id === userId)
        .map((a) => ({ ...a }))
    },

    async fetchCategories(userId) {
      calls.fetchCategories.push(userId)
      return state.categories
        .filter((c) => c.user_id === userId)
        .sort((a, b) => a.name.localeCompare(b.name))
    },

    async fetchRecentTransactions(userId, options = {}) {
      calls.fetchRecentTransactions.push({ userId, options })
      const { limit = 50, offset = 0 } = options
      const rows = state.transactions
        .filter((t) => t.user_id === userId)
        .slice(offset, offset + limit)
      return { data: rows, hasMore: rows.length === limit }
    },

    async fetchCommitments(userId) {
      calls.fetchCommitments.push(userId)
      return state.commitments.filter((c) => c.user_id === userId)
    },

    async fetchMonthlyData(userId, { startOfLastMonth, minPaymentYear }) {
      calls.fetchMonthlyData.push({ userId, startOfLastMonth, minPaymentYear })
      const userTx = state.transactions.filter(
        (t) => t.user_id === userId && t.transaction_date >= startOfLastMonth
      )
      return {
        monthlyExpenses: userTx.filter((t) => !t.destination_account_id),
        commitmentPayments: state.commitmentPayments.filter(
          (p) => p.user_id === userId && p.period_year >= minPaymentYear
        ),
        monthlyInflows: userTx.filter((t) => Boolean(t.destination_account_id))
      }
    },

    async fetchReceivables(userId) {
      calls.fetchReceivables.push(userId)
      return state.receivables.filter((r) => r.user_id === userId)
    },

    async createTransaction(payload) {
      state.transactions.unshift({
        id: payload.id || `tx-mem-${nextId++}`,
        ...payload
      })
    },

    async updateTransaction(id, payload) {
      const idx = state.transactions.findIndex((t) => t.id === id)
      if (idx === -1) throw new Error(`Transaction ${id} not found`)
      state.transactions[idx] = { ...state.transactions[idx], ...payload }
    },

    async deleteTransaction(id) {
      state.transactions = state.transactions.filter((t) => t.id !== id)
    },

    async migrateSavingsTransactions(ids, destinationAccountId) {
      const idSet = new Set(ids)
      state.transactions = state.transactions.map((t) =>
        idSet.has(t.id)
          ? {
              ...t,
              destination_account_id: destinationAccountId,
              category: 'Transfer'
            }
          : t
      )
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
      state.categories = state.categories.map((c) =>
        c.id === categoryId && c.user_id === userId ? { ...c, name: newName } : c
      )

      if (isSub) {
        const oldFull = `${parentName} > ${oldName}`
        const newFull = `${parentName} > ${newName}`
        state.transactions = state.transactions.map((t) =>
          t.user_id === userId && t.category === oldFull
            ? { ...t, category: newFull }
            : t
        )
        return
      }

      const subMap = new Map(
        subCategories.map((s) => [`${oldName} > ${s.name}`, `${newName} > ${s.name}`])
      )
      state.transactions = state.transactions.map((t) => {
        if (t.user_id !== userId) return t
        if (t.category === oldName) return { ...t, category: newName }
        if (subMap.has(t.category)) {
          return { ...t, category: subMap.get(t.category) }
        }
        return t
      })
    },

    async deleteCategory({ userId, categoryId, fullName, isSub }) {
      state.categories = state.categories.filter(
        (c) => !(c.id === categoryId && c.user_id === userId)
      )
      state.transactions = state.transactions.map((t) => {
        if (t.user_id !== userId) return t
        if (isSub && t.category === fullName) {
          return { ...t, category: 'Uncategorized' }
        }
        if (
          !isSub &&
          (t.category === fullName || t.category.startsWith(`${fullName} > `))
        ) {
          return { ...t, category: 'Uncategorized' }
        }
        return t
      })
    }
  }
}
