import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Expense } from '@shared/types'
import { findPotentialDuplicate } from './duplicateGuard'

function makeExpense(overrides: Partial<Expense> = {}): Expense {
  return {
    id: 'existing-expense',
    clientUuid: 'existing-client-uuid',
    roomId: 'trip-1',
    type: 'expense',
    splitMode: 'equal',
    paidById: 'aarav',
    amount: 50,
    description: 'airport toll',
    rawMessage: 'Paid 50 airport toll',
    syncStatus: 'synced',
    createdAt: new Date().toISOString(),
    splits: [{ participantId: 'aarav', owedAmount: 50 }],
    ...overrides,
  }
}

describe('findPotentialDuplicate', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-23T09:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('matches recent same-amount expenses by payer or description words', () => {
    const samePayer = makeExpense({ description: 'airport fee' })
    const sharedDescription = makeExpense({
      id: 'other-payer',
      paidById: 'kiran',
      description: 'airport parking',
    })

    expect(findPotentialDuplicate(50, [samePayer], {
      paidById: 'aarav',
      description: 'evening snack',
    })).toBe(samePayer)
    expect(findPotentialDuplicate(50, [sharedDescription], {
      paidById: 'priya',
      description: 'airport toll',
    })).toBe(sharedDescription)
  })

  it('does not warn on unrelated equal-price purchases by different payers', () => {
    expect(findPotentialDuplicate(50, [makeExpense()], {
      paidById: 'priya',
      description: 'coconut water',
    })).toBeNull()
  })

  it('ignores the expense being edited', () => {
    const expense = makeExpense()

    expect(findPotentialDuplicate(50, [expense], {
      paidById: expense.paidById,
      description: expense.description,
      excludeExpenseId: expense.id,
    })).toBeNull()
  })

  it('ignores matches outside the ten-minute window', () => {
    const oldExpense = makeExpense({
      createdAt: '2026-12-23T08:49:59.999Z',
    })

    expect(findPotentialDuplicate(50, [oldExpense], {
      paidById: 'aarav',
      description: 'airport toll',
    })).toBeNull()
  })
})
