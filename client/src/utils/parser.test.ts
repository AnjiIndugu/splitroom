import { describe, expect, it } from 'vitest'
import type { Participant } from '@shared/types'
import { parseExpenseMessage } from './parser'

const participants: Participant[] = [
  { id: 'aarav', roomId: 'trip-1', displayName: 'Aarav', isHost: true, isClaimed: true },
  { id: 'kiran', roomId: 'trip-1', displayName: 'Kiran', isHost: false, isClaimed: true },
  { id: 'priya', roomId: 'trip-1', displayName: 'Priya', isHost: false, isClaimed: true },
  { id: 'rahul', roomId: 'trip-1', displayName: 'Rahul', isHost: false, isClaimed: false },
  { id: 'sai', roomId: 'trip-1', displayName: 'Sai', isHost: false, isClaimed: true },
]

describe('parseExpenseMessage', () => {
  it('detects an explicit payer and removes the payment prefix from the description', () => {
    const result = parseExpenseMessage('Sai paid 800 petrol', 'trip-1', participants, 'aarav')

    expect(result).toMatchObject({
      kind: 'draft',
      draft: {
      paidById: 'sai',
      amount: 800,
      description: 'petrol',
      type: 'expense',
      },
    })
  })

  it('parses a cash advance as an exact transfer from sender to recipient', () => {
    const result = parseExpenseMessage(
      'Kiran gave 2,000 to Aarav',
      'trip-1',
      participants,
      'priya',
    )

    expect(result).toMatchObject({
      kind: 'draft',
      draft: {
        type: 'transfer',
        splitMode: 'exact',
        paidById: 'kiran',
        amount: 2000,
        splits: [{ participantId: 'aarav', owedAmount: 2000 }],
      },
    })
  })

  it.each([
    ['Paid 12.50 for lunch except Rahul', 'except Rahul'],
    ['Paid 12.50 for lunch -Rahul', '-Rahul'],
  ])('excludes a named participant using %s', (message) => {
    const result = parseExpenseMessage(message, 'trip-1', participants, 'aarav')
    const draft = result.kind === 'draft' ? result.draft : null

    expect(draft?.splits.map((split) => split.participantId)).not.toContain('rahul')
    expect(draft?.splits.reduce((sum, split) => sum + split.owedAmount, 0)).toBe(12.5)
  })

  it('preserves the exact total after cent rounding', () => {
    const result = parseExpenseMessage('Paid ₹0.05 for snacks', 'trip-1', participants, 'aarav')
    const draft = result.kind === 'draft' ? result.draft : null
    const splitTotal = draft?.splits.reduce((sum, split) => sum + split.owedAmount, 0)

    expect(splitTotal).toBe(0.05)
    expect(draft?.splits.every((split) => split.owedAmount >= 0)).toBe(true)
  })

  it('assigns the one-cent rounding adjustment to the first included member', () => {
    const result = parseExpenseMessage(
      'Paid 800 for fuel -Kiran -Priya',
      'trip-1',
      participants,
      'aarav',
    )
    const draft = result.kind === 'draft' ? result.draft : null

    expect(draft?.splits).toEqual([
      { participantId: 'aarav', owedAmount: 266.66 },
      { participantId: 'rahul', owedAmount: 266.67 },
      { participantId: 'sai', owedAmount: 266.67 },
    ])
    expect(draft?.splits.reduce((sum, split) => sum + split.owedAmount, 0)).toBe(800)
  })

  it('parses rupee-prefixed decimal amounts', () => {
    const result = parseExpenseMessage(
      'Paid ₹450.50 for lunch',
      'trip-1',
      participants,
      'aarav',
    )
    const draft = result.kind === 'draft' ? result.draft : null

    expect(draft?.amount).toBe(450.5)
    expect(draft?.description).toBe('lunch')
  })

  it('sums plus-separated prices and removes the numbers from the description', () => {
    const result = parseExpenseMessage(
      'chai 40 + samosa 60',
      'trip-1',
      participants,
      'aarav',
    )

    expect(result).toMatchObject({
      kind: 'draft',
      draft: {
        amount: 100,
        description: 'chai samosa',
        confidence: 'high',
      },
    })
  })

  it('recognizes addition signs directly adjacent to price tokens', () => {
    const result = parseExpenseMessage('chai 40+60', 'trip-1', participants, 'aarav')

    expect(result).toMatchObject({
      kind: 'draft',
      draft: {
        amount: 100,
        description: 'chai',
      },
    })
  })

  it('chooses the largest ambiguous amount and asks the user to verify it', () => {
    const result = parseExpenseMessage(
      '2 scooters 2400',
      'trip-1',
      participants,
      'aarav',
    )

    expect(result).toMatchObject({
      kind: 'draft',
      draft: {
        amount: 2400,
        description: 'scooters',
        confidence: 'needs_review',
        reviewNote: 'Multiple numbers detected — please verify amount.',
      },
    })
  })

  it('prefers a rupee-prefixed value in an otherwise ambiguous message', () => {
    const result = parseExpenseMessage(
      '2 scooters ₹2200',
      'trip-1',
      participants,
      'aarav',
    )

    expect(result).toMatchObject({
      kind: 'draft',
      draft: {
        amount: 2200,
        confidence: 'needs_review',
      },
    })
  })

  it('returns a note for plain chat and invalid for zero or negative expense attempts', () => {
    expect(parseExpenseMessage('We should get lunch', 'trip-1', participants, 'aarav'))
      .toEqual({ kind: 'note', text: 'We should get lunch' })
    expect(parseExpenseMessage('0 lunch', 'trip-1', participants, 'aarav'))
      .toMatchObject({ kind: 'invalid' })
    expect(parseExpenseMessage('-200 dinner', 'trip-1', participants, 'aarav'))
      .toMatchObject({ kind: 'invalid' })
  })

  it('returns invalid when every participant is excluded', () => {
    expect(parseExpenseMessage(
      'Paid 50 snacks except Aarav -Kiran -Priya -Rahul -Sai',
      'trip-1',
      participants,
      'aarav',
    )).toMatchObject({ kind: 'invalid' })
  })
})
