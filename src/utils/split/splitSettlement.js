// src/utils/split/splitSettlement.js

/**
 * Compute per-participant ledger shares with proportional tax + service charge
 * and deterministic penny-rounding adjustment onto the host (or largest share).
 */
export function buildSplitLedger({
  items = [],
  claims = {},
  participants = [],
  subtotal = 0,
  tax = 0,
  serviceCharge = 0,
  hostId
}) {
  const rawTotals = {}
  for (const p of participants) {
    rawTotals[p.id] = 0
  }

  items.forEach((item, index) => {
    const claimants = claims[index] || []
    if (claimants.length > 0) {
      const splitPrice = (Number(item.price) || 0) / claimants.length
      for (const id of claimants) {
        if (rawTotals[id] !== undefined) {
          rawTotals[id] += splitPrice
        }
      }
    }
  })

  const totalExtras = (Number(tax) || 0) + (Number(serviceCharge) || 0)
  const effectiveSubtotal = Number(subtotal) || 0
  let distributedExtras = 0
  const finalLedger = []

  for (const person of participants) {
    const itemTotal = rawTotals[person.id] || 0
    if (itemTotal === 0) continue

    const proportion = effectiveSubtotal > 0 ? itemTotal / effectiveSubtotal : 0
    const extraShare = Math.round(totalExtras * proportion * 100) / 100
    distributedExtras += extraShare

    finalLedger.push({
      id: person.id,
      name: person.name,
      type: person.type,
      items_total: itemTotal,
      tax_share: extraShare,
      final_owed: itemTotal + extraShare
    })
  }

  const difference = Math.round((totalExtras - distributedExtras) * 100) / 100
  if (difference !== 0 && finalLedger.length > 0) {
    const hostIndex = finalLedger.findIndex((p) => p.id === hostId)
    const targetIndex =
      hostIndex !== -1
        ? hostIndex
        : finalLedger.reduce(
            (best, p, i) =>
              p.final_owed > finalLedger[best].final_owed ? i : best,
            0
          )
    finalLedger[targetIndex].tax_share += difference
    finalLedger[targetIndex].final_owed += difference
  }

  return finalLedger
}

/**
 * Build database payloads for locking a split session, its claims, debts,
 * and optional host expense transaction.
 */
export function buildLockSessionPayloads({
  sessionId,
  hostId,
  receiptData,
  claims = {},
  participants = [],
  ledgerPreview = [],
  logToLedger = false,
  logAccountId = null
}) {
  const participantById = new Map(participants.map((p) => [p.id, p]))
  const claimsPayload = []

  ;(receiptData?.items || []).forEach((item, index) => {
    const claimants = claims[index] || []
    if (claimants.length === 0) return
    const splitWeight = 1 / claimants.length

    for (const claimantId of claimants) {
      const person = participantById.get(claimantId)
      if (!person) continue
      claimsPayload.push({
        session_id: sessionId,
        item_name: item.name,
        item_price: item.price,
        user_id: person.type === 'user' ? person.id : null,
        contact_id: person.type === 'ghost' ? person.id : null,
        share_weight: splitWeight
      })
    }
  })

  const debtsPayload = (ledgerPreview || [])
    .filter((person) => person.id !== hostId && person.final_owed > 0)
    .map((person) => ({
      creditor_id: hostId,
      debtor_user_id: person.type === 'user' ? person.id : null,
      debtor_contact_id: person.type === 'ghost' ? person.id : null,
      session_id: sessionId,
      amount: parseFloat(person.final_owed.toFixed(2)),
      status: 'pending'
    }))

  const hostShare =
    (ledgerPreview || []).find((p) => p.id === hostId)?.final_owed || 0

  const transactionPayload =
    logToLedger && logAccountId && hostShare > 0
      ? {
          user_id: hostId,
          description: `[Split] ${receiptData.merchant}`,
          amount: Number(hostShare.toFixed(2)),
          source_account_id: logAccountId,
          destination_account_id: null,
          category: 'Food & Beverage',
          needs_review: false,
          metadata: {
            split_session_id: sessionId,
            split_role: 'host',
            auto_logged: true,
            full_bill: Number(receiptData.total) || 0,
            receivables: Number((receiptData.total - hostShare).toFixed(2))
          }
        }
      : null

  return {
    claimsPayload,
    debtsPayload,
    hostShare,
    transactionPayload
  }
}

/**
 * Compute item, proportional tax/service, and rounding breakdown for a debt detail sheet.
 */
export function computeDebtDetailBreakdown({
  debt,
  session,
  claims = [],
  mismatchTolerance = 0.02
}) {
  const tax = Number(session?.tax) || 0
  const service = Number(session?.service_charge) || 0
  const subtotal = Number(session?.subtotal) || 0

  const myItemTotal = (claims || []).reduce(
    (s, c) => s + (Number(c.item_price) || 0) * (Number(c.share_weight) || 0),
    0
  )
  const sharePct = subtotal > 0 ? myItemTotal / subtotal : 0
  const myTax = tax * sharePct
  const myService = service * sharePct
  const computedTotal = myItemTotal + myTax + myService
  const roundingDiff = (Number(debt?.amount) || 0) - computedTotal
  const hasRounding = Math.abs(roundingDiff) >= mismatchTolerance

  return {
    tax,
    service,
    subtotal,
    myItemTotal,
    sharePct,
    myTax,
    myService,
    computedTotal,
    roundingDiff,
    hasRounding
  }
}

/**
 * Group active debts by counterparty ('owed_to_you' or 'you_owe') sorted by total descending.
 */
export function groupDebtsByCounterparty({
  debts = [],
  side = 'owed_to_you',
  profileMap = {},
  contactMap = {}
}) {
  const groups = {}

  for (const debt of debts || []) {
    const isOwedToYou = side === 'owed_to_you'
    const key = isOwedToYou
      ? debt.debtor_user_id || debt.debtor_contact_id
      : debt.creditor_id
    if (!key) continue

    if (!groups[key]) {
      const profile = isOwedToYou
        ? debt.debtor_user_id
          ? profileMap[debt.debtor_user_id]
          : null
        : profileMap[key]
      const contact =
        isOwedToYou && debt.debtor_contact_id
          ? contactMap[debt.debtor_contact_id]
          : null

      groups[key] = {
        id: key,
        type: isOwedToYou
          ? debt.debtor_user_id
            ? 'user'
            : 'ghost'
          : 'user',
        name: profile
          ? profile.first_name || profile.username || 'Unknown'
          : isOwedToYou
            ? contact?.name || 'Unknown'
            : 'Someone',
        total: 0,
        awaitingCount: 0,
        debts: []
      }
    }

    groups[key].total += Number(debt.amount) || 0
    if (debt.status === 'pending_confirmation') groups[key].awaitingCount++
    groups[key].debts.push(debt)
  }

  return Object.values(groups).sort((a, b) => b.total - a.total)
}
