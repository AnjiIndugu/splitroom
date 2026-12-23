import type { Expense, Participant, SettlementTransfer } from '@shared/types'
import { AppError } from '../utils/errors'
import { listRoomExpenses } from '../repositories/expense.repository'
import { findRoomByCode } from '../repositories/room.repository'

export interface ServerMemberBalance {
  participantId: string
  totalPaid: number
  fairShare: number
  netBalance: number
}

export interface ServerSettlementSummary {
  groupSpendToday: number
  totalTripSpend: number
  memberBalances: ServerMemberBalance[]
  transfers: SettlementTransfer[]
}

interface BalanceEntry {
  participantId: string
  cents: number
}

class PriorityQueue {
  private readonly items: BalanceEntry[] = []

  constructor(private readonly compare: (left: BalanceEntry, right: BalanceEntry) => number) {}

  get size(): number {
    return this.items.length
  }

  push(entry: BalanceEntry): void {
    this.items.push(entry)
    let index = this.items.length - 1
    while (index > 0) {
      const parentIndex = Math.floor((index - 1) / 2)
      const parent = this.items[parentIndex]
      const current = this.items[index]
      if (!parent || !current || this.compare(parent, current) >= 0) {
        break
      }
      this.items[parentIndex] = current
      this.items[index] = parent
      index = parentIndex
    }
  }

  pop(): BalanceEntry | undefined {
    const highestPriority = this.items[0]
    const last = this.items.pop()
    if (!highestPriority || !last || this.items.length === 0) {
      return highestPriority
    }

    this.items[0] = last
    let index = 0
    while (true) {
      const leftIndex = index * 2 + 1
      const rightIndex = leftIndex + 1
      let highestIndex = index
      const current = this.items[highestIndex]
      const left = this.items[leftIndex]
      const right = this.items[rightIndex]

      if (current && left && this.compare(left, current) > 0) {
        highestIndex = leftIndex
      }
      const highest = this.items[highestIndex]
      const candidateRight = this.items[rightIndex]
      if (highest && candidateRight && this.compare(candidateRight, highest) > 0) {
        highestIndex = rightIndex
      }
      if (highestIndex === index) {
        break
      }

      const parent = this.items[index]
      const child = this.items[highestIndex]
      if (!parent || !child) {
        break
      }
      this.items[index] = child
      this.items[highestIndex] = parent
      index = highestIndex
    }
    return highestPriority
  }
}

function toCents(amount: number): number {
  if (!Number.isFinite(amount)) {
    throw new AppError(500, 'INVALID_LEDGER_AMOUNT', 'Ledger contains a non-finite amount.')
  }
  return Math.round((amount + Number.EPSILON) * 100)
}

function addToMap(map: Map<string, number>, participantId: string, cents: number): void {
  const current = map.get(participantId)
  if (current === undefined) {
    throw new AppError(500, 'LEDGER_PARTICIPANT_MISSING', 'Ledger entry references a member outside this room.')
  }
  map.set(participantId, current + cents)
}

function stableTieBreak(left: BalanceEntry, right: BalanceEntry): number {
  return right.participantId.localeCompare(left.participantId)
}

export function calculateServerSettlements(
  expenses: Expense[],
  participants: Participant[],
): ServerSettlementSummary {
  const netCents = new Map(participants.map(({ id }) => [id, 0]))
  const paidCents = new Map(participants.map(({ id }) => [id, 0]))
  const fairShareCents = new Map(participants.map(({ id }) => [id, 0]))
  const today = new Date().toDateString()
  let totalTripCents = 0
  let groupSpendTodayCents = 0

  for (const expense of expenses) {
    const amountCents = toCents(expense.amount)
    if (expense.type === 'transfer') {
      const recipient = expense.splits[0]
      if (expense.splits.length !== 1
        || !recipient
        || recipient.participantId === expense.paidById
        || toCents(recipient.owedAmount) !== amountCents) {
        throw new AppError(500, 'INVALID_TRANSFER', 'Ledger contains an invalid transfer entry.')
      }
      addToMap(netCents, expense.paidById, amountCents)
      addToMap(netCents, recipient.participantId, -amountCents)
      continue
    }

    totalTripCents += amountCents
    if (new Date(expense.createdAt).toDateString() === today) {
      groupSpendTodayCents += amountCents
    }
    addToMap(netCents, expense.paidById, amountCents)
    addToMap(paidCents, expense.paidById, amountCents)
    for (const split of expense.splits) {
      const owedCents = toCents(split.owedAmount)
      addToMap(netCents, split.participantId, -owedCents)
      addToMap(fairShareCents, split.participantId, owedCents)
    }
  }

  const netTotalCents = [...netCents.values()].reduce((total, balance) => total + balance, 0)
  if (netTotalCents !== 0) {
    throw new AppError(500, 'LEDGER_NOT_CONSERVED', 'Ledger balances do not conserve the recorded amounts.')
  }

  const debtors = new PriorityQueue((left, right) => (
    right.cents - left.cents || stableTieBreak(left, right)
  ))
  const creditors = new PriorityQueue((left, right) => (
    left.cents - right.cents || stableTieBreak(left, right)
  ))

  for (const [participantId, cents] of netCents) {
    if (cents < 0) {
      debtors.push({ participantId, cents })
    } else if (cents > 0) {
      creditors.push({ participantId, cents })
    }
  }

  const transfers: SettlementTransfer[] = []
  while (debtors.size > 0 && creditors.size > 0) {
    const debtor = debtors.pop()
    const creditor = creditors.pop()
    if (!debtor || !creditor) {
      break
    }

    const amountCents = Math.min(-debtor.cents, creditor.cents)
    transfers.push({
      id: `settlement-${debtor.participantId}-${creditor.participantId}-${amountCents}`,
      fromParticipantId: debtor.participantId,
      toParticipantId: creditor.participantId,
      amount: amountCents / 100,
      isSettled: false,
    })

    const remainingDebt = debtor.cents + amountCents
    const remainingCredit = creditor.cents - amountCents
    if (remainingDebt < 0) {
      debtors.push({ ...debtor, cents: remainingDebt })
    }
    if (remainingCredit > 0) {
      creditors.push({ ...creditor, cents: remainingCredit })
    }
  }

  return {
    groupSpendToday: groupSpendTodayCents / 100,
    totalTripSpend: totalTripCents / 100,
    memberBalances: participants.map((participant) => ({
      participantId: participant.id,
      totalPaid: (paidCents.get(participant.id) ?? 0) / 100,
      fairShare: (fairShareCents.get(participant.id) ?? 0) / 100,
      netBalance: (netCents.get(participant.id) ?? 0) / 100,
    })),
    transfers,
  }
}

export async function getRoomSettlement(code: string): Promise<ServerSettlementSummary> {
  const room = await findRoomByCode(code)
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found.')
  }
  const expenses = await listRoomExpenses(room.id)
  return calculateServerSettlements(expenses, room.participants)
}
