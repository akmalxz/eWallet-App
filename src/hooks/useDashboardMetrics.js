// src/hooks/useDashboardMetrics.js
import { useMemo } from 'react'
import { computeBurnRate } from '../utils/analytics/burnRateEngine'
import { computeCashFlow } from '../utils/analytics/cashFlowEngine'
import { computeCommitmentSchedule } from '../utils/commitments/commitmentSchedule'
import { computeOperationalBalance } from '../utils/accounts/accountPortfolio'

export function useDashboardMetrics({
  accounts,
  commitments,
  commitmentPayments,
  monthlyExpenses,
  scopeAccountId = 'all',
  receivablesThisMonth = 0,
  profile,
  includeSavings = true // <-- NEW
}) {
  const radarSchedule = useMemo(() => {
    return computeCommitmentSchedule({
      commitments,
      payments: commitmentPayments,
      accounts,
      scopeAccountId: 'all',
      now: new Date(),
      paydayType: profile?.payday_type,
      paydayDate: profile?.payday_date
    })
  }, [commitments, commitmentPayments, accounts, profile?.payday_type, profile?.payday_date])

  const radarStats = useMemo(() => {
    const currentBalance = computeOperationalBalance({ accounts, commitments })
    const totalRequired = radarSchedule.total
    const isSafe = currentBalance >= totalRequired

    return {
      currentBalance,
      totalRequired,
      unpaidCount: radarSchedule.unpaidPeriods.length,
      isSafe,
      shortfall: Math.max(0, totalRequired - currentBalance)
    }
  }, [accounts, commitments, radarSchedule])

  const velocityStats = useMemo(() => {
    return computeBurnRate({
      accounts,
      expenses: monthlyExpenses || [],
      commitments,
      payments: commitmentPayments,
      scopeAccountId,
      now: new Date(),
      receivablesThisMonth,
      paydayType: profile?.payday_type,
      paydayDate: profile?.payday_date,
      includeSavings // <-- NEW
    })
  }, [
    accounts,
    monthlyExpenses,
    commitments,
    commitmentPayments,
    scopeAccountId,
    receivablesThisMonth,
    profile?.payday_type,
    profile?.payday_date,
    includeSavings // <-- NEW
  ])

  const cashFlowData = useMemo(
    () => computeCashFlow({
      accounts,
      expenses: monthlyExpenses || [],
      scopeAccountId,
      paydayType: profile?.payday_type,
      paydayDate: profile?.payday_date
    }),
    [accounts, monthlyExpenses, scopeAccountId, profile?.payday_type, profile?.payday_date]
  )

  return { radarSchedule, radarStats, velocityStats, cashFlowData }
}