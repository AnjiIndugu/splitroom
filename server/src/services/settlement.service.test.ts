import type { Expense, Participant } from '@shared/types'
import { describe, expect, it } from 'vitest'
import { calculateServerSettlements } from './settlement.service'

const participants: Participant[] = [
  { id: 'a', roomId: 'room', displayName: 'Aarav', isHost: true, isClaimed: true },
  { id: 'b', roomId: 'room', displayName: 'Kiran', isHost: false, isClaimed: true },
  { id: 'c', roomId: 'room', displayName: 'Priya', isHost: false, isClaimed: true },
  { id: 'd', roomId: 'room', displayName: 'Sai', isHost: false, isClaimed: true },
]

function makeExpense(input: {
  id: string
  type: Expense['type']
  paidById: string
  amount: number
  splits: Expense['splits']
  createdAt?: string
}): Expense {
  return {
    id: input.id,
    clientUuid: `client-${input.id}`,
    roomId: 'room',
    type: input.type,
    splitMode: input.type === 'transfer' ? 'exact' : 'equal',
    paidById: input.paidById,
    amount: input.amount,
    description: input.id,
    rawMessage: input.id,
    syncStatus: 'synced',
    createdAt: input.createdAt ?? new Date().toISOString(),
    splits: input.splits,
  }
}

describe('calculateServerSettlements', () => {
  it('uses the minimum number of transfers when debtor and creditor balances align', () => {
    const expenses = [
      makeExpense({
        id: 'expense-a',
        type: 'expense',
        paidById: 'a',
        amount: 100,
        splits: [
          { participantId: 'a', owedAmount: 50 },
          { participantId: 'c', owedAmount: 50 },
        ],
      }),
      makeExpense({
        id: 'expense-b',
        type: 'expense',
        paidById: 'b',
        amount: 100,
        splits: [
          { participantId: 'b', owedAmount: 50 },
          { participantId: 'd', owedAmount: 50 },
        ],
      }),
    ]

    const result = calculateServerSettlements(expenses, participants)
    expect(result.transfers).toHaveLength(2)
    expect(result.transfers.map(({ amount }) => amount)).toEqual([50, 50])
    expect(result.memberBalances.map(({ netBalance }) => netBalance)).toEqual([50, 50, -50, -50])
  })

  it('excludes cash advances from spend while applying them to net balances', () => {
    const expenses = [
      makeExpense({
        id: 'shared-expense',
        type: 'expense',
        paidById: 'a',
        amount: 120,
        splits: [
          { participantId: 'a', owedAmount: 60 },
          { participantId: 'b', owedAmount: 60 },
        ],
      }),
      makeExpense({
        id: 'cash-advance',
        type: 'transfer',
        paidById: 'a',
        amount: 20,
        splits: [{ participantId: 'b', owedAmount: 20 }],
      }),
    ]

    const result = calculateServerSettlements(expenses, participants)
    expect(result.totalTripSpend).toBe(120)
    expect(result.groupSpendToday).toBe(120)
    expect(result.memberBalances[0]?.netBalance).toBe(80)
    expect(result.memberBalances[1]?.netBalance).toBe(-80)
  })

  it('conserves every paise between creditors, debtors, and proposed transfers', () => {
    const expenses = [
      makeExpense({
        id: 'expense-one',
        type: 'expense',
        paidById: 'a',
        amount: 101.01,
        splits: [
          { participantId: 'a', owedAmount: 25.25 },
          { participantId: 'b', owedAmount: 25.25 },
          { participantId: 'c', owedAmount: 25.25 },
          { participantId: 'd', owedAmount: 25.26 },
        ],
      }),
      makeExpense({
        id: 'settlement',
        type: 'transfer',
        paidById: 'd',
        amount: 12.34,
        splits: [{ participantId: 'a', owedAmount: 12.34 }],
      }),
    ]

    const result = calculateServerSettlements(expenses, participants)
    const creditors = result.memberBalances
      .filter(({ netBalance }) => netBalance > 0)
      .reduce((total, { netBalance }) => total + Math.round(netBalance * 100), 0)
    const debtors = result.memberBalances
      .filter(({ netBalance }) => netBalance < 0)
      .reduce((total, { netBalance }) => total + Math.round(-netBalance * 100), 0)
    const transfers = result.transfers
      .reduce((total, { amount }) => total + Math.round(amount * 100), 0)

    expect(creditors).toBe(debtors)
    expect(transfers).toBe(creditors)
  })
})
