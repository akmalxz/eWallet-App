// src/lib/split/memorySplitRepository.js

/**
 * In-memory SplitDebtsRepository adapter for controller tests.
 */
export function createMemorySplitRepository(initial = {}) {
  const state = {
    debts: [...(initial.debts || [])],
    sessions: [...(initial.sessions || [])],
    claims: [...(initial.claims || [])],
    profiles: [...(initial.profiles || [])],
    contacts: [...(initial.contacts || [])]
  }

  return {
    state,

    async fetchActiveDebts(userId) {
      const debts = state.debts.filter(
        (d) =>
          (d.creditor_id === userId || d.debtor_user_id === userId) &&
          (d.status === 'pending' || d.status === 'pending_confirmation')
      )

      const profileMap = Object.fromEntries(
        state.profiles.map((p) => [p.id, p])
      )
      const contactMap = Object.fromEntries(
        state.contacts.map((c) => [c.id, c])
      )
      const sessionMap = Object.fromEntries(
        state.sessions.map((s) => [s.id, s])
      )

      return { debts, profileMap, contactMap, sessionMap }
    },

    async settleDebt(debtId) {
      state.debts = state.debts.map((d) =>
        d.id === debtId ? { ...d, status: 'settled' } : d
      )
    },

    async rejectDebtConfirmation(debtId) {
      state.debts = state.debts.map((d) =>
        d.id === debtId ? { ...d, status: 'pending' } : d
      )
    },

    async markDebtPaid(debtId) {
      state.debts = state.debts.map((d) =>
        d.id === debtId ? { ...d, status: 'pending_confirmation' } : d
      )
    },

    async deleteSession(sessionId) {
      state.claims = state.claims.filter((c) => c.session_id !== sessionId)
      state.debts = state.debts.filter((d) => d.session_id !== sessionId)
      state.sessions = state.sessions.filter((s) => s.id !== sessionId)
    }
  }
}
