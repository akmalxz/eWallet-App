// src/hooks/useSavingsRate.js
import { useMemo } from 'react'
import { computeSavingsRateMetrics } from '../utils/analytics/transactionClassifier'

export function useSavingsRate({
  transactions = [],
  inflows = [],
  accounts = [],
  profile
}) {
  return useMemo(
    () =>
      computeSavingsRateMetrics({
        transactions,
        inflows,
        accounts,
        profile
      }),
    [transactions, inflows, accounts, profile]
  )
}
