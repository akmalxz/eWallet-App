// src/hooks/useLedgerStore.js
import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { createLedgerController } from '../lib/ledger/createLedgerController'
import { supabaseLedgerRepository } from '../lib/ledger/supabaseLedgerRepository'

export function useLedgerStore(user, showToast) {
  const [accounts, setAccounts] = useState([])
  const [recentTransactions, setRecentTransactions] = useState([])
  const [commitments, setCommitments] = useState([])
  const [commitmentPayments, setCommitmentPayments] = useState([])
  const [monthlyExpenses, setMonthlyExpenses] = useState([])
  const [monthlyInflows, setMonthlyInflows] = useState([])
  const [pendingReceivables, setPendingReceivables] = useState([])
  const [categories, setCategories] = useState([])
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [error, setError] = useState(null)

  const busyRef = useRef(false)
  const userId = user?.id

  const controller = useMemo(
    () =>
      createLedgerController({
        repository: supabaseLedgerRepository,
        userId
      }),
    [userId]
  )

  const applySnapshot = useCallback((snapshot) => {
    if (!snapshot) return
    if ('accounts' in snapshot) setAccounts(snapshot.accounts)
    if ('categories' in snapshot) setCategories(snapshot.categories)
    if ('recentTransactions' in snapshot) {
      setRecentTransactions(snapshot.recentTransactions)
    }
    if ('commitments' in snapshot) setCommitments(snapshot.commitments)
    if ('monthlyExpenses' in snapshot) setMonthlyExpenses(snapshot.monthlyExpenses)
    if ('commitmentPayments' in snapshot) {
      setCommitmentPayments(snapshot.commitmentPayments)
    }
    if ('monthlyInflows' in snapshot) setMonthlyInflows(snapshot.monthlyInflows)
    if ('pendingReceivables' in snapshot) {
      setPendingReceivables(snapshot.pendingReceivables)
    }
  }, [])

  const fetchAccounts = useCallback(async () => {
    if (!user) return
    try {
      const data = await controller.fetchAccounts()
      setAccounts(data)
    } catch {
      // Best-effort single refresh
    }
  }, [user, controller])

  const fetchCategories = useCallback(async () => {
    if (!user) return
    try {
      const data = await controller.fetchCategories()
      setCategories(data)
    } catch {
      // Best-effort single refresh
    }
  }, [user, controller])

  const fetchRecentTransactions = useCallback(
    async (options = {}) => {
      if (!user) return { hasMore: false, data: [] }
      const {
        search = '',
        accountId = '',
        category = '',
        subcategory = '',
        append = false
      } = options
      const isFiltered = Boolean(
        (search || '').trim() || accountId || category || subcategory
      )

      try {
        const { data, hasMore } = await controller.fetchRecentTransactions(options)
        setRecentTransactions((prev) => {
          if (append) return [...prev, ...data]
          if (isFiltered) {
            const pending = (prev || []).filter((tx) => tx.needs_review)
            const dataIds = new Set(data.map((d) => d.id))
            return [...pending.filter((p) => !dataIds.has(p.id)), ...data]
          }
          return data
        })
        return { hasMore, data }
      } catch {
        return { hasMore: false, data: [] }
      }
    },
    [user, controller]
  )

  const fetchCommitments = useCallback(async () => {
    if (!user) return
    try {
      const data = await controller.fetchCommitments()
      setCommitments(data)
    } catch {
      // Best-effort single refresh
    }
  }, [user, controller])

  const fetchMonthlyData = useCallback(async () => {
    if (!user) return
    try {
      const monthly = await controller.fetchMonthlyData()
      applySnapshot(monthly)
    } catch {
      // Best-effort single refresh
    }
  }, [user, controller, applySnapshot])

  const fetchReceivables = useCallback(async () => {
    if (!user) return
    try {
      const data = await controller.fetchReceivables()
      setPendingReceivables(data)
    } catch {
      setPendingReceivables([])
    }
  }, [user, controller])

  const fetchInitialData = useCallback(async () => {
    if (!user) {
      setIsLoading(false)
      return
    }
    setIsLoading(true)
    setError(null)
    try {
      const snapshot = await controller.loadInitial()
      applySnapshot(snapshot)
    } catch (err) {
      setError(err.message)
      showToast?.(`Failed to load data: ${err.message}`, 'error')
    } finally {
      setIsLoading(false)
    }
  }, [user, controller, applySnapshot, showToast])

  const refreshLedger = useCallback(
    async (showToastMessage = true) => {
      if (busyRef.current || !user) return
      busyRef.current = true
      setIsRefreshing(true)
      try {
        const snapshot = await controller.refreshAll()
        applySnapshot(snapshot)
        if (showToastMessage) {
          showToast?.('Ledger refreshed successfully!', 'success')
        }
      } catch (err) {
        if (showToastMessage) {
          showToast?.('Failed to refresh ledger: ' + err.message, 'error')
        }
      } finally {
        busyRef.current = false
        setIsRefreshing(false)
      }
    },
    [user, controller, applySnapshot, showToast]
  )

  useEffect(() => {
    if (!user) return
    const id = setInterval(() => refreshLedger(false), 60000)
    return () => clearInterval(id)
  }, [user, refreshLedger])

  useEffect(() => {
    if (!user?.id) return
    const handler = () => fetchReceivables()
    window.addEventListener('debts-changed', handler)
    return () => window.removeEventListener('debts-changed', handler)
  }, [fetchReceivables, user])

  useEffect(() => {
    if (!user?.id) return
    return supabaseLedgerRepository.subscribeTransactions(user.id, () => {
      fetchRecentTransactions({ limit: 50, offset: 0, append: false })
    })
  }, [user, fetchRecentTransactions])

  const createTransaction = useCallback(
    async (payload) => {
      try {
        const res = await controller.createTransaction(payload)
        applySnapshot(res.snapshot)
        showToast?.('Transaction logged successfully!', 'success')
        return { success: true }
      } catch (err) {
        showToast?.('Error saving transaction: ' + err.message, 'error')
        return { success: false, error: err.message }
      }
    },
    [controller, applySnapshot, showToast]
  )

  const approveTransaction = useCallback(
    async (id, updatedCategory, updatedDate = null, updatedDescription = null) => {
      try {
        const res = await controller.approveTransaction(id, {
          category: updatedCategory,
          date: updatedDate,
          description: updatedDescription
        })
        if (!res.ok) {
          showToast?.(res.error, res.severity || 'warning')
          return
        }
        applySnapshot(res.snapshot)
        showToast?.('Transaction approved successfully!', 'success')
      } catch (err) {
        showToast?.('Error approving transaction: ' + err.message, 'error')
      }
    },
    [controller, applySnapshot, showToast]
  )

  const deleteTransaction = useCallback(
    async (id) => {
      try {
        const res = await controller.deleteTransaction(id)
        applySnapshot(res.snapshot)
        showToast?.('Transaction deleted successfully', 'success')
      } catch (err) {
        showToast?.('Error deleting transaction: ' + err.message, 'error')
      }
    },
    [controller, applySnapshot, showToast]
  )

  const editTransaction = useCallback(
    async (id, updatedData) => {
      try {
        const res = await controller.editTransaction(id, updatedData)
        if (!res.ok) {
          showToast?.(res.error, res.severity || 'error')
          return
        }
        applySnapshot(res.snapshot)
        showToast?.('Transaction updated successfully!', 'success')
      } catch (err) {
        showToast?.(
          `Error updating transaction: ${err.message || 'Unknown error'}`,
          'error'
        )
      }
    },
    [controller, applySnapshot, showToast]
  )

  const migrateSavings = useCallback(
    async (ids, destinationAccountId) => {
      try {
        const res = await controller.migrateSavings(ids, destinationAccountId)
        applySnapshot(res.snapshot)
        showToast?.(
          `Converted ${ids.length} savings contribution${ids.length === 1 ? '' : 's'} to transfers`,
          'success'
        )
        return { success: true }
      } catch (err) {
        showToast?.('Conversion failed: ' + err.message, 'error')
        return { success: false, error: err.message }
      }
    },
    [controller, applySnapshot, showToast]
  )

  const renameCategory = useCallback(
    async (params) => {
      try {
        const res = await controller.renameCategory(params)
        applySnapshot(res.snapshot)
        showToast?.('Category updated everywhere', 'success')
        return { success: true }
      } catch (err) {
        showToast?.(err.message, 'error')
        return { success: false, error: err.message }
      }
    },
    [controller, applySnapshot, showToast]
  )

  const deleteCategory = useCallback(
    async (params) => {
      try {
        const res = await controller.deleteCategory(params)
        applySnapshot(res.snapshot)
        showToast?.(
          'Category deleted and transactions moved to Uncategorized',
          'success'
        )
        return { success: true }
      } catch (err) {
        showToast?.('Cannot delete category: ' + err.message, 'error')
        return { success: false, error: err.message }
      }
    },
    [controller, applySnapshot, showToast]
  )

  const hasPendingOCR = useMemo(
    () => (recentTransactions || []).some((tx) => Boolean(tx?.needs_review)),
    [recentTransactions]
  )

  const { pendingReceivablesThisMonth, pendingReceivablesCount } = useMemo(() => {
    const thisMonth = (pendingReceivables || []).filter((r) => r.isThisMonth)
    return {
      pendingReceivablesThisMonth: thisMonth.reduce((s, r) => s + r.amount, 0),
      pendingReceivablesCount: thisMonth.length
    }
  }, [pendingReceivables])

  return {
    accounts,
    recentTransactions,
    commitments,
    commitmentPayments,
    monthlyExpenses,
    monthlyInflows,
    pendingReceivables,
    pendingReceivablesThisMonth,
    pendingReceivablesCount,
    hasPendingOCR,
    categories,
    isLoading,
    isRefreshing,
    error,
    fetchInitialData,
    fetchAccounts,
    fetchCategories,
    fetchRecentTransactions,
    fetchCommitments,
    fetchMonthlyData,
    fetchReceivables,
    refreshLedger,
    createTransaction,
    approveTransaction,
    deleteTransaction,
    editTransaction,
    migrateSavings,
    renameCategory,
    deleteCategory
  }
}
