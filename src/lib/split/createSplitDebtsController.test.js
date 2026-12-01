// src/lib/split/createSplitDebtsController.test.js
import { describe, it, expect } from 'vitest'
import { createSplitDebtsController } from './createSplitDebtsController'
import { createMemorySplitRepository } from './memorySplitRepository'

const ME = 'u-me'

const makeController = () => {
  const repository = createMemorySplitRepository({
    profiles: [
      { id: 'u-ali', first_name: 'Ali' },
      { id: 'u-host', first_name: 'Host' }
    ],
    contacts: [{ id: 'g-1', name: 'Guest' }],
    sessions: [{ id: 's-1', merchant: 'Cafe', total: 60 }],
    debts: [
      {
        id: 'd-1',
        session_id: 's-1',
        creditor_id: ME,
        debtor_user_id: 'u-ali',
        amount: 20,
        status: 'pending_confirmation'
      },
      {
        id: 'd-2',
        session_id: 's-1',
        creditor_id: ME,
        debtor_contact_id: 'g-1',
        amount: 15,
        status: 'pending'
      },
      {
        id: 'd-3',
        session_id: 's-2',
        creditor_id: 'u-host',
        debtor_user_id: ME,
        amount: 12,
        status: 'pending'
      }
    ]
  })

  return {
    repository,
    controller: createSplitDebtsController({ repository, userId: ME })
  }
}

describe('createSplitDebtsController', () => {
  it('loads, partitions, and groups active debts with totals', async () => {
    const { controller } = makeController()
    const state = await controller.loadActiveDebts()

    expect(state.owedToYouTotal).toBe(35)
    expect(state.youOweTotal).toBe(12)
    expect(state.totalAwaitingConfirm).toBe(1)
    expect(state.groupedOwedToYou.map((g) => g.id)).toEqual(['u-ali', 'g-1'])
    expect(state.groupedYouOwe.map((g) => g.id)).toEqual(['u-host'])
  })

  it('settles, marks paid, rejects confirmation, and deletes session cleanly', async () => {
    const { repository, controller } = makeController()

    let next = await controller.rejectDebtConfirmation('d-1')
    expect(next.totalAwaitingConfirm).toBe(0)

    next = await controller.markDebtPaid('d-3')
    expect(next.youOweDebts[0].status).toBe('pending_confirmation')

    next = await controller.settleDebt('d-1')
    expect(next.owedToYouTotal).toBe(15)

    next = await controller.deleteSession('s-1')
    expect(next.owedToYouTotal).toBe(0)
    expect(repository.state.sessions).toHaveLength(0)
  })
})
