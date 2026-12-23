import type {
  DraftExpense,
  ExpenseSplit,
  Participant,
} from '@shared/types'

const amountPattern = /(?<![\w.])([+-]?)\s*(₹\s*)?((?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d+)?)(?![\w.])/gu

interface AmountToken {
  amount: number
  start: number
  end: number
  hasCurrency: boolean
  hasPlusSign: boolean
}

export type ExpenseMessageResult =
  | { kind: 'draft'; draft: DraftExpense }
  | { kind: 'note'; text: string }
  | { kind: 'invalid'; reason: string }

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function roundToCents(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function getAmountTokens(raw: string): AmountToken[] {
  return [...raw.matchAll(amountPattern)].flatMap((match) => {
    const sign = match[1] === '-' ? -1 : 1
    const amount = Number(match[3].replace(/,/g, '')) * sign
    if (!Number.isFinite(amount)) {
      return []
    }

    return [{
      amount,
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
      hasCurrency: Boolean(match[2]),
      hasPlusSign: match[1] === '+',
    }]
  })
}

function getEvenSplits(
  amount: number,
  participants: Participant[],
): ExpenseSplit[] {
  if (participants.length === 0) {
    return []
  }

  const amountInCents = Math.round(amount * 100)
  const roundedShareCents = Math.round(amountInCents / participants.length)
  const roundingAdjustment = amountInCents - roundedShareCents * participants.length

  return participants.map((participant, index) => ({
    participantId: participant.id,
    owedAmount: (roundedShareCents + (index === 0 ? roundingAdjustment : 0)) / 100,
  }))
}

function findExplicitTransfer(
  raw: string,
  participants: Participant[],
): { payer: Participant; recipient: Participant; amount: number } | null {
  const orderedParticipants = [...participants].sort(
    (left, right) => right.displayName.length - left.displayName.length,
  )

  for (const payer of orderedParticipants) {
    for (const recipient of orderedParticipants) {
      if (payer.id === recipient.id) {
        continue
      }

      const transferPattern = new RegExp(
        `^\\s*${escapeRegExp(payer.displayName)}\\s+gave\\s+(?:₹\\s*)?((?:\\d{1,3}(?:,\\d{2,3})+|\\d+)(?:\\.\\d+)?)\\s+to\\s+${escapeRegExp(recipient.displayName)}\\s*[.!]?\\s*$`,
        'i',
      )
      const match = raw.match(transferPattern)
      if (match) {
        const amount = Number(match[1].replace(/,/g, ''))
        if (Number.isFinite(amount) && amount > 0) {
          return { payer, recipient, amount: roundToCents(amount) }
        }
      }
    }
  }

  return null
}

function findExplicitPayer(
  raw: string,
  participants: Participant[],
): Participant | null {
  const orderedParticipants = [...participants].sort(
    (left, right) => right.displayName.length - left.displayName.length,
  )

  return orderedParticipants.find((participant) => {
    const payerPattern = new RegExp(
      `^\\s*${escapeRegExp(participant.displayName)}\\s+(?:paid|spent|covered)\\b`,
      'i',
    )
    return payerPattern.test(raw)
  }) ?? null
}

export function parseExpenseMessage(
  raw: string,
  roomId: string,
  participants: Participant[],
  currentUserId: string,
): ExpenseMessageResult {
  const transfer = findExplicitTransfer(raw, participants)
  const amountTokens = getAmountTokens(raw)
  const positiveTokens = amountTokens.filter((token) => token.amount > 0)

  if (positiveTokens.length === 0) {
    return amountTokens.length > 0
      ? { kind: 'invalid', reason: 'Enter an amount greater than zero.' }
      : { kind: 'note', text: raw }
  }

  const hasExplicitAddition = positiveTokens.length > 1
    && positiveTokens.slice(1).every((token, index) => (
      token.hasPlusSign
        || raw.slice(positiveTokens[index].end, token.start).includes('+')
    ))
  const parsedAmount = transfer
    ? transfer.amount
    : hasExplicitAddition
      ? positiveTokens.reduce((total, token) => total + token.amount, 0)
      : (positiveTokens.find((token) => token.hasCurrency)
        ?? positiveTokens.reduce((largest, token) => (
          token.amount > largest.amount ? token : largest
        ))).amount

  const amount = roundToCents(parsedAmount)
  if (amount <= 0) {
    return { kind: 'invalid', reason: 'Enter an amount greater than zero.' }
  }
  if (participants.length === 0) {
    return { kind: 'invalid', reason: 'Add a room member before recording an expense.' }
  }

  const explicitPayer = transfer?.payer ?? findExplicitPayer(raw, participants)
  const paidById = explicitPayer?.id
    ?? (participants.some((participant) => participant.id === currentUserId)
      ? currentUserId
      : participants[0].id)
  const excludedParticipantIds = new Set<string>()
  let description = raw

  const namedExclusions = [...participants].sort(
    (left, right) => right.displayName.length - left.displayName.length,
  )

  for (const participant of namedExclusions) {
    const exclusionPattern = new RegExp(
      `(?:\\bexcept\\s+|-)${escapeRegExp(participant.displayName)}(?=$|[\\s,.;!?])`,
      'gi',
    )
    if (exclusionPattern.test(description)) {
      excludedParticipantIds.add(participant.id)
      description = description.replace(exclusionPattern, ' ')
    }
  }

  let type: DraftExpense['type'] = 'expense'
  let splitMode: DraftExpense['splitMode'] = 'equal'
  let splits: ExpenseSplit[]

  if (transfer) {
    type = 'transfer'
    splitMode = 'exact'
    description = `Transfer to ${transfer.recipient.displayName}`
    splits = [{
      participantId: transfer.recipient.id,
      owedAmount: amount,
    }]
  } else {
    description = description
      .replace(amountPattern, ' ')
      .replace(/\+/g, ' ')
      .replace(/^\s*[\p{P}\p{S}]+\s*/u, '')
      .replace(/\s+/g, ' ')
      .replace(/^[\s,.;:!?-]+|[\s,.;:!?-]+$/g, '')

    const explicitPayerPrefix = explicitPayer
      ? new RegExp(`^\\s*${escapeRegExp(explicitPayer.displayName)}\\s+(?:paid|spent|covered)\\s*`, 'i')
      : null
    if (explicitPayerPrefix) {
      description = description.replace(explicitPayerPrefix, '')
    }

    description = description
      .replace(/^(?:i\s+)?(?:paid|spent|added|bought)(?:\s+for)?(?:\s+|$)/i, '')
      .replace(/(?:\b(?:for|on|at|of)\b[\s,.;:!?-]*)+$/i, '')
      .trim()

    const includedParticipants = participants.filter(
      (participant) => !excludedParticipantIds.has(participant.id),
    )
    if (includedParticipants.length === 0) {
      return { kind: 'invalid', reason: 'Include at least one member in the split.' }
    }
    splits = getEvenSplits(amount, includedParticipants)
  }

  const multipleNumbersNeedReview = !transfer
    && positiveTokens.length > 1
    && !hasExplicitAddition

  return {
    kind: 'draft',
    draft: {
      clientUuid: crypto.randomUUID(),
      roomId,
      type,
      splitMode,
      paidById,
      amount,
      description,
      rawMessage: raw,
      splits,
      confidence: description.length === 0 || amount > 100000 || multipleNumbersNeedReview
        ? 'needs_review'
        : 'high',
      ...(multipleNumbersNeedReview
        ? { reviewNote: 'Multiple numbers detected — please verify amount.' }
        : {}),
    },
  }
}
