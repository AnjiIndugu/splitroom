import type {
  Expense,
  Participant,
  SettlementTransfer,
  SyncStatus,
} from '@shared/types'

export interface MemberBalance {
  participantId: string
  totalPaid: number
  fairShare: number
  netBalance: number
}

export function createSettlementExpense(
  transfer: SettlementTransfer,
  roomId: string,
  offlineMode: boolean,
): Expense {
  const syncStatus: SyncStatus = offlineMode ? 'pending_offline' : 'synced'
  return {
    id: crypto.randomUUID(),
    clientUuid: crypto.randomUUID(),
    roomId,
    type: 'transfer',
    splitMode: 'exact',
    paidById: transfer.fromParticipantId,
    amount: transfer.amount,
    description: 'Settlement payment',
    rawMessage: 'Marked settled',
    syncStatus,
    createdAt: new Date().toISOString(),
    splits: [{
      participantId: transfer.toParticipantId,
      owedAmount: transfer.amount,
    }],
  }
}

function toCents(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100)
}

function calculateNetBalances(
  expenses: Expense[],
  participants: Participant[],
): Map<string, number> {
  const balances = new Map(participants.map((participant) => [participant.id, 0]))

  for (const expense of expenses) {
    if (expense.type === 'transfer') {
      const senderBalance = balances.get(expense.paidById)
      const recipient = expense.splits[0]
      const recipientBalance = recipient
        ? balances.get(recipient.participantId)
        : undefined

      if (senderBalance !== undefined) {
        balances.set(expense.paidById, senderBalance + toCents(expense.amount))
      }
      if (recipient && recipientBalance !== undefined) {
        balances.set(
          recipient.participantId,
          recipientBalance - toCents(expense.amount),
        )
      }
      continue
    }

    const payerBalance = balances.get(expense.paidById)
    if (payerBalance !== undefined) {
      balances.set(expense.paidById, payerBalance + toCents(expense.amount))
    }

    for (const split of expense.splits) {
      const participantBalance = balances.get(split.participantId)
      if (participantBalance !== undefined) {
        balances.set(
          split.participantId,
          participantBalance - toCents(split.owedAmount),
        )
      }
    }
  }

  return balances
}

export function calculateMemberBalances(
  expenses: Expense[],
  participants: Participant[],
): MemberBalance[] {
  const balances = calculateNetBalances(expenses, participants)
  const paidByParticipant = new Map(participants.map((participant) => [participant.id, 0]))
  const fairShareByParticipant = new Map(participants.map((participant) => [participant.id, 0]))

  for (const expense of expenses) {
    if (expense.type !== 'expense') {
      continue
    }

    const totalPaid = paidByParticipant.get(expense.paidById)
    if (totalPaid !== undefined) {
      paidByParticipant.set(expense.paidById, totalPaid + toCents(expense.amount))
    }
    for (const split of expense.splits) {
      const fairShare = fairShareByParticipant.get(split.participantId)
      if (fairShare !== undefined) {
        fairShareByParticipant.set(
          split.participantId,
          fairShare + toCents(split.owedAmount),
        )
      }
    }
  }

  return participants.map((participant) => ({
    participantId: participant.id,
    totalPaid: (paidByParticipant.get(participant.id) ?? 0) / 100,
    fairShare: (fairShareByParticipant.get(participant.id) ?? 0) / 100,
    netBalance: (balances.get(participant.id) ?? 0) / 100,
  }))
}

export function calculateMinSettlements(
  expenses: Expense[],
  participants: Participant[],
): SettlementTransfer[] {
  const netBalances = calculateNetBalances(expenses, participants)
  const transfers: SettlementTransfer[] = []

  while (true) {
    const debtor = [...netBalances.entries()]
      .filter(([, balance]) => balance < 0)
      .sort((left, right) => left[1] - right[1])[0]
    const creditor = [...netBalances.entries()]
      .filter(([, balance]) => balance > 0)
      .sort((left, right) => right[1] - left[1])[0]

    if (!debtor || !creditor) {
      break
    }

    const amountInCents = Math.min(-debtor[1], creditor[1])
    transfers.push({
      id: `settlement-${debtor[0]}-${creditor[0]}-${amountInCents}`,
      fromParticipantId: debtor[0],
      toParticipantId: creditor[0],
      amount: amountInCents / 100,
      isSettled: false,
    })
    netBalances.set(debtor[0], debtor[1] + amountInCents)
    netBalances.set(creditor[0], creditor[1] - amountInCents)
  }

  return transfers
}
