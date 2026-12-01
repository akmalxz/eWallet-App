// src/lib/split/createSplitDebtsController.js
import { groupDebtsByCounterparty } from '../../utils/split/splitSettlement'

/**
 * Coordinates split-bill session locking, debt queries, counterparty grouping,
 * settlements, and session deletion behind a single repository seam.
 */
export function createSplitDebtsController({ repository, userId }) {
  const loadActiveDebts = async () => {
    if (!userId) {
      return {
        debts: [],
        profileMap: {},
        contactMap: {},
        sessionMap: {},
        owedToYouDebts: [],
        youOweDebts: [],
        groupedOwedToYou: [],
        groupedYouOwe: [],
        owedToYouTotal: 0,
        youOweTotal: 0,
        totalAwaitingConfirm: 0
      }
    }

    const { debts, profileMap, contactMap, sessionMap } =
      await repository.fetchActiveDebts(userId)

    const owedToYouDebts = debts.filter((d) => d.creditor_id === userId)
    const youOweDebts = debts.filter((d) => d.debtor_user_id === userId)

    const owedToYouTotal = owedToYouDebts.reduce(
      (s, d) => s + (Number(d.amount) || 0),
      0
    )
    const youOweTotal = youOweDebts.reduce(
      (s, d) => s + (Number(d.amount) || 0),
      0
    )

    const groupedOwedToYou = groupDebtsByCounterparty({
      debts: owedToYouDebts,
      side: 'owed_to_you',
      profileMap,
      contactMap
    })

    const groupedYouOwe = groupDebtsByCounterparty({
      debts: youOweDebts,
      side: 'you_owe',
      profileMap,
      contactMap
    })

    const totalAwaitingConfirm = owedToYouDebts.filter(
      (d) => d.status === 'pending_confirmation'
    ).length

    return {
      debts,
      profileMap,
      contactMap,
      sessionMap,
      owedToYouDebts,
      youOweDebts,
      groupedOwedToYou,
      groupedYouOwe,
      owedToYouTotal,
      youOweTotal,
      totalAwaitingConfirm
    }
  }

  const settleDebt = async (debtId) => {
    await repository.settleDebt(debtId)
    return loadActiveDebts()
  }

  const rejectDebtConfirmation = async (debtId) => {
    await repository.rejectDebtConfirmation(debtId)
    return loadActiveDebts()
  }

  const markDebtPaid = async (debtId) => {
    await repository.markDebtPaid(debtId)
    return loadActiveDebts()
  }

  const deleteSession = async (sessionId) => {
    await repository.deleteSession(sessionId)
    return loadActiveDebts()
  }

  return {
    loadActiveDebts,
    settleDebt,
    rejectDebtConfirmation,
    markDebtPaid,
    deleteSession
  }
}
