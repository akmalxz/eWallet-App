// src/lib/ledger/createLedgerController.js

/**
 * Coordinates ledger reads, mutations, validation, and cascade refreshes
 * across transactions, accounts, commitments, categories, and receivables.
 */
export function createLedgerController({
  repository,
  userId,
  now = () => new Date()
}) {
  const getMonthlyWindow = () => {
    const current = now()
    const startOfLastMonth = new Date(
      current.getFullYear(),
      current.getMonth() - 1,
      1
    ).toISOString()
    const minPaymentYear = current.getFullYear() - 1
    return { startOfLastMonth, minPaymentYear }
  }

  const fetchAccounts = () => {
    if (!userId) return Promise.resolve([])
    return repository.fetchAccounts(userId)
  }

  const fetchCategories = () => {
    if (!userId) return Promise.resolve([])
    return repository.fetchCategories(userId)
  }

  const fetchRecentTransactions = (options = {}) => {
    if (!userId) return Promise.resolve({ hasMore: false, data: [] })
    return repository.fetchRecentTransactions(userId, options)
  }

  const fetchCommitments = () => {
    if (!userId) return Promise.resolve([])
    return repository.fetchCommitments(userId)
  }

  const fetchMonthlyData = () => {
    if (!userId) {
      return Promise.resolve({
        monthlyExpenses: [],
        commitmentPayments: [],
        monthlyInflows: []
      })
    }
    return repository.fetchMonthlyData(userId, getMonthlyWindow())
  }

  const fetchReceivables = () => {
    if (!userId) return Promise.resolve([])
    return repository.fetchReceivables(userId, now())
  }

  const loadInitial = async () => {
    if (!userId) {
      return {
        accounts: [],
        categories: [],
        recentTransactions: [],
        commitments: [],
        monthlyExpenses: [],
        commitmentPayments: [],
        monthlyInflows: [],
        pendingReceivables: []
      }
    }

    const [
      accounts,
      categories,
      recentResult,
      commitments,
      monthly,
      pendingReceivables
    ] = await Promise.all([
      fetchAccounts(),
      fetchCategories(),
      fetchRecentTransactions({ limit: 50, offset: 0 }),
      fetchCommitments(),
      fetchMonthlyData(),
      fetchReceivables()
    ])

    return {
      accounts,
      categories,
      recentTransactions: recentResult.data,
      commitments,
      ...monthly,
      pendingReceivables
    }
  }

  const refreshAfterTransactionMutation = async () => {
    const [recentResult, accounts, monthly] = await Promise.all([
      fetchRecentTransactions({ limit: 50, offset: 0, append: false }),
      fetchAccounts(),
      fetchMonthlyData()
    ])

    return {
      recentTransactions: recentResult.data,
      accounts,
      ...monthly
    }
  }

  const refreshAfterCategoryMutation = async () => {
    const [categories, recentResult, monthly] = await Promise.all([
      fetchCategories(),
      fetchRecentTransactions({ limit: 50, offset: 0, append: false }),
      fetchMonthlyData()
    ])

    return {
      categories,
      recentTransactions: recentResult.data,
      ...monthly
    }
  }

  const refreshAll = async () => {
    if (!userId) return null
    const [recentResult, accounts, commitments, monthly] = await Promise.all([
      fetchRecentTransactions({ limit: 50, offset: 0, append: false }),
      fetchAccounts(),
      fetchCommitments(),
      fetchMonthlyData()
    ])

    return {
      recentTransactions: recentResult.data,
      accounts,
      commitments,
      ...monthly
    }
  }

  const createTransaction = async (payload) => {
    await repository.createTransaction({
      ...payload,
      user_id: payload.user_id || userId
    })
    const snapshot = await refreshAfterTransactionMutation()
    return { ok: true, snapshot }
  }

  const approveTransaction = async (
    id,
    { category, date = null, description = null }
  ) => {
    if (!category || category === 'uncategorized') {
      return {
        ok: false,
        severity: 'warning',
        error: 'Please select a category before approving'
      }
    }

    const updatePayload = {
      needs_review: false,
      category
    }
    if (date) {
      updatePayload.transaction_date = new Date(`${date}T12:00:00`).toISOString()
    }
    if (description && description.trim().length > 0) {
      updatePayload.description = description.trim()
    }

    await repository.updateTransaction(id, updatePayload)
    const snapshot = await refreshAfterTransactionMutation()
    return { ok: true, snapshot }
  }

  const editTransaction = async (id, updatedData) => {
    if (updatedData.amount <= 0) {
      return {
        ok: false,
        severity: 'error',
        error: 'Amount must be greater than 0'
      }
    }
    if (!updatedData.description || updatedData.description.trim().length < 2) {
      return {
        ok: false,
        severity: 'error',
        error: 'Description must be at least 2 characters'
      }
    }
    if (!updatedData.category || updatedData.category === 'uncategorized') {
      return {
        ok: false,
        severity: 'error',
        error: 'Please select a valid category'
      }
    }

    const updatePayload = {
      description: updatedData.description.trim(),
      category: updatedData.category,
      amount: updatedData.amount,
      source_account_id: updatedData.source_account_id || null,
      destination_account_id: updatedData.destination_account_id || null,
      needs_review: false
    }
    if (updatedData.transaction_date) {
      updatePayload.transaction_date = new Date(
        `${updatedData.transaction_date}T12:00:00`
      ).toISOString()
    }

    await repository.updateTransaction(id, updatePayload, { select: true })
    const snapshot = await refreshAfterTransactionMutation()
    return { ok: true, snapshot }
  }

  const deleteTransaction = async (id) => {
    await repository.deleteTransaction(id)
    const snapshot = await refreshAfterTransactionMutation()
    return { ok: true, snapshot }
  }

  const migrateSavings = async (ids, destinationAccountId) => {
    await repository.migrateSavingsTransactions(ids, destinationAccountId)
    const snapshot = await refreshAfterTransactionMutation()
    return { ok: true, snapshot }
  }

  const renameCategory = async (params) => {
    await repository.renameCategory({ ...params, userId })
    const snapshot = await refreshAfterCategoryMutation()
    return { ok: true, snapshot }
  }

  const deleteCategory = async (params) => {
    await repository.deleteCategory({ ...params, userId })
    const snapshot = await refreshAfterCategoryMutation()
    return { ok: true, snapshot }
  }

  return {
    fetchAccounts,
    fetchCategories,
    fetchRecentTransactions,
    fetchCommitments,
    fetchMonthlyData,
    fetchReceivables,
    loadInitial,
    refreshAll,
    createTransaction,
    approveTransaction,
    editTransaction,
    deleteTransaction,
    migrateSavings,
    renameCategory,
    deleteCategory
  }
}
