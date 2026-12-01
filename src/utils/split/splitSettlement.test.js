// src/utils/split/splitSettlement.test.js
import { describe, it, expect } from 'vitest'
import {
  buildSplitLedger,
  buildLockSessionPayloads,
  computeDebtDetailBreakdown,
  groupDebtsByCounterparty
} from './splitSettlement'

describe('splitSettlement', () => {
  it('allocates proportional tax/service and reconciles penny rounding onto host', () => {
    const ledger = buildSplitLedger({
      items: [
        { name: 'Nasi', price: 10 },
        { name: 'Mee', price: 10 },
        { name: 'Teh', price: 10 }
      ],
      claims: { 0: ['host'], 1: ['u2'], 2: ['u3'] },
      participants: [
        { id: 'host', name: 'Me', type: 'user' },
        { id: 'u2', name: 'Ali', type: 'user' },
        { id: 'u3', name: 'Bob', type: 'ghost' }
      ],
      subtotal: 30,
      tax: 1,
      serviceCharge: 0,
      hostId: 'host'
    })

    const sumTax = ledger.reduce((s, p) => s + p.tax_share, 0)
    expect(Number(sumTax.toFixed(2))).toBe(1)
    expect(ledger.find((p) => p.id === 'host').tax_share).toBeCloseTo(0.34, 2)
    expect(ledger.find((p) => p.id === 'u2').tax_share).toBeCloseTo(0.33, 2)
  })

  it('builds claims, debts, and host auto-log transaction payloads', () => {
    const ledgerPreview = [
      { id: 'host', name: 'Me', type: 'user', final_owed: 15.5 },
      { id: 'u2', name: 'Ali', type: 'user', final_owed: 24.5 }
    ]
    const payloads = buildLockSessionPayloads({
      sessionId: 'sess-1',
      hostId: 'host',
      receiptData: {
        merchant: 'Kopitiam',
        total: 40,
        items: [{ name: 'Shared', price: 40 }]
      },
      claims: { 0: ['host', 'u2'] },
      participants: [
        { id: 'host', name: 'Me', type: 'user' },
        { id: 'u2', name: 'Ali', type: 'user' }
      ],
      ledgerPreview,
      logToLedger: true,
      logAccountId: 'acc-1'
    })

    expect(payloads.claimsPayload).toHaveLength(2)
    expect(payloads.debtsPayload).toHaveLength(1)
    expect(payloads.debtsPayload[0].amount).toBe(24.5)
    expect(payloads.transactionPayload.amount).toBe(15.5)
    expect(payloads.transactionPayload.metadata.receivables).toBe(24.5)
  })

  it('computes debt detail breakdown with rounding tolerance check', () => {
    const breakdown = computeDebtDetailBreakdown({
      debt: { amount: 11.67 },
      session: { subtotal: 30, tax: 3, service_charge: 2 },
      claims: [{ item_price: 10, share_weight: 1 }],
      mismatchTolerance: 0.02
    })

    expect(breakdown.myItemTotal).toBe(10)
    expect(breakdown.myTax).toBeCloseTo(1, 2)
    expect(breakdown.myService).toBeCloseTo(0.6667, 2)
    expect(breakdown.hasRounding).toBe(false)
  })

  it('groups debts by counterparty descending by total', () => {
    const grouped = groupDebtsByCounterparty({
      debts: [
        { id: 'd1', debtor_user_id: 'u1', amount: 12, status: 'pending' },
        { id: 'd2', debtor_user_id: 'u1', amount: 8, status: 'pending_confirmation' },
        { id: 'd3', debtor_contact_id: 'g1', amount: 30, status: 'pending' }
      ],
      side: 'owed_to_you',
      profileMap: { u1: { first_name: 'Ali' } },
      contactMap: { g1: { name: 'Guest' } }
    })

    expect(grouped.map((g) => g.id)).toEqual(['g1', 'u1'])
    expect(grouped[1].total).toBe(20)
    expect(grouped[1].awaitingCount).toBe(1)
  })
})
