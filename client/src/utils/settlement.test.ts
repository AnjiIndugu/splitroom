import { describe, expect, it } from 'vitest'
import type { Expense, Participant } from '@shared/types'
import {
  calculateMemberBalances,
  calculateMinSettlements,
  createSettlementExpense,
} from './settlement'

const participants: Participant[] = [
  { id: 'aarav', roomId: 'trip-1', displayName: 'Aarav', isHost: true, isClaimed: true },
  { id: 'kiran', roomId: 'trip-1', displayName: 'Kiran', isHost: false, isClaimed: true },
  { id: 'priya', roomId: 'trip-1', displayName: 'Priya', isHost: false, isClaimed: true },
]

function makeExpense(
  id: string,
  paidById: string,
  amount: number,
  splits: Expense['splits'],
  type: Expense['type'] = 'expense',
): Expense {
  return {
    id,
    clientUuid: `client-${id}`,
    roomId: 'trip-1',
    type,
    splitMode: type === 'transfer' ? 'exact' : 'equal',
    paidById,
    amount,
    description: id,
    rawMessage: id,
    syncStatus: 'synced',
    createdAt: '2026-12-23T08:00:00.000Z',
    splits,
  }
}

describe('settlement calculations', () => {
  it('accounts for payments between members before generating settlement transfers', () => {
    const expenses = [
      makeExpense('shared-bill', 'aarav', 100, [
        { participantId: 'aarav', owedAmount: 50 },
        { participantId: 'kiran', owedAmount: 50 },
      ]),
      makeExpense('cash-advance', 'kiran', 20, [
        { participantId: 'aarav', owedAmount: 20 },
      ], 'transfer'),
    ]

    expect(calculateMinSettlements(expenses, participants)).toEqual([
      expect.objectContaining({
        fromParticipantId: 'kiran',
        toParticipantId: 'aarav',
        amount: 30,
      }),
    ])
  })

  it('records a settlement as a transfer and recalculates later expenses from it', () => {
    const suggestedTransfer = {
      id: 'settlement-kiran-aarav-5000',
      fromParticipantId: 'kiran',
      toParticipantId: 'aarav',
      amount: 50,
      isSettled: false,
    }
    const recordedSettlement = createSettlementExpense(
      suggestedTransfer,
      'trip-1',
      false,
    )
    const originalExpense = makeExpense('original', 'aarav', 100, [
      { participantId: 'aarav', owedAmount: 50 },
      { participantId: 'kiran', owedAmount: 50 },
    ])
    const subsequentExpense = makeExpense('later', 'kiran', 100, [
      { participantId: 'aarav', owedAmount: 50 },
      { participantId: 'kiran', owedAmount: 50 },
    ])

    expect(recordedSettlement).toMatchObject({
      type: 'transfer',
      description: 'Settlement payment',
      rawMessage: 'Marked settled',
      paidById: 'kiran',
      amount: 50,
      splits: [{ participantId: 'aarav', owedAmount: 50 }],
      syncStatus: 'synced',
    })
    expect(calculateMinSettlements(
      [originalExpense, recordedSettlement],
      participants,
    )).toEqual([])
    expect(calculateMinSettlements(
      [originalExpense, recordedSettlement, subsequentExpense],
      participants,
    )).toEqual([
      expect.objectContaining({
        fromParticipantId: 'aarav',
        toParticipantId: 'kiran',
        amount: 50,
      }),
    ])
  })

  it('records settlements as pending while offline simulation is active', () => {
    const expense = createSettlementExpense({
      id: 'settlement-kiran-aarav-5000',
      fromParticipantId: 'kiran',
      toParticipantId: 'aarav',
      amount: 50,
      isSettled: false,
    }, 'trip-1', true)

    expect(expense.syncStatus).toBe('pending_offline')
  })

  it('conserves all net balances across minimum-cash-flow transfers', () => {
    const expenses = [
      makeExpense('stay', 'aarav', 120, [
        { participantId: 'aarav', owedAmount: 40 },
        { participantId: 'kiran', owedAmount: 40 },
        { participantId: 'priya', owedAmount: 40 },
      ]),
      makeExpense('dinner', 'priya', 45, [
        { participantId: 'aarav', owedAmount: 15 },
        { participantId: 'kiran', owedAmount: 15 },
        { participantId: 'priya', owedAmount: 15 },
      ]),
      makeExpense('advance', 'kiran', 10, [
        { participantId: 'aarav', owedAmount: 10 },
      ], 'transfer'),
    ]
    const balances = calculateMemberBalances(expenses, participants)
    const settlements = calculateMinSettlements(expenses, participants)

    for (const balance of balances) {
      const paidOut = settlements
        .filter((transfer) => transfer.fromParticipantId === balance.participantId)
        .reduce((sum, transfer) => sum + transfer.amount, 0)
      const received = settlements
        .filter((transfer) => transfer.toParticipantId === balance.participantId)
        .reduce((sum, transfer) => sum + transfer.amount, 0)

      expect(balance.netBalance + paidOut - received).toBeCloseTo(0, 2)
    }

    expect(balances.reduce((sum, balance) => sum + balance.netBalance, 0)).toBe(0)
    expect(balances.find((balance) => balance.participantId === 'aarav')).toMatchObject({
      totalPaid: 120,
      fairShare: 55,
      netBalance: 55,
    })
  })
})
