import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockRoomState } from '../data/mockRoom'
import { loadRoomState, saveRoomState } from './storage'

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>()
  private failingKey: string | null = null

  get length(): number {
    return this.values.size
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    if (key === this.failingKey) {
      throw new DOMException('Storage quota exceeded', 'QuotaExceededError')
    }
    this.values.set(key, String(value))
  }

  removeItem(key: string): void {
    this.values.delete(key)
  }

  clear(): void {
    this.values.clear()
  }

  failWritesTo(key: string): void {
    this.failingKey = key
  }
}

let storage: MemoryStorage

function olderShapedState() {
  const state = createMockRoomState()
  return {
    ...state,
    room: {
      ...state.room,
      status: undefined,
      isLocked: false,
      participants: state.room.participants.map((participant) => ({
        ...participant,
        isClaimed: undefined,
      })),
    },
    expenses: state.expenses.map((expense) => ({
      ...expense,
      type: undefined,
      splitMode: undefined,
    })),
    notes: undefined,
    settledTransferIds: undefined,
    lastSyncedAt: undefined,
  }
}

beforeEach(() => {
  storage = new MemoryStorage()
  vi.stubGlobal('localStorage', storage)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('room storage recovery', () => {
  it.each([
    ['legacy key', 'splitroom_GOA26X'],
    ['current key with older shape', 'splitroom_room_GOA26X'],
  ])('migrates %s and repairs split invariants', (_description, key) => {
    const savedState = olderShapedState()
    const serialized = JSON.stringify({
      ...savedState,
      expenses: savedState.expenses.map((expense, index) => ({
        ...expense,
        splits: index === 0 ? [] : expense.splits,
      })),
    })
    storage.setItem(key, serialized)

    const loaded = loadRoomState('GOA26X')

    expect(loaded?.room.status).toBe('ACTIVE')
    expect(loaded?.room.participants.every((participant) => participant.isClaimed)).toBe(true)
    expect(loaded?.expenses[0].type).toBe('expense')
    expect(loaded?.expenses[0].splits.length).toBeGreaterThan(0)
    expect(loaded?.expenses[0].splits.reduce((sum, split) => sum + split.owedAmount, 0))
      .toBe(loaded?.expenses[0].amount)
    expect(storage.getItem('splitroom_room_GOA26X')).not.toBeNull()
  })

  it('quarantines corrupted room JSON and falls back to the demo seed', () => {
    storage.setItem('splitroom_room_GOA26X', '{broken json')

    const loaded = loadRoomState('GOA26X')
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index))

    expect(loaded?.room.title).toBe('Goa Weekend')
    expect(storage.getItem('splitroom_room_GOA26X')).not.toBe('{broken json')
    expect(keys.some((key) => key?.startsWith('splitroom_corrupt_'))).toBe(true)
  })

  it('falls back to a recoverable legacy key after quarantining a corrupt current key', () => {
    storage.setItem('splitroom_room_GOA26X', '{broken json')
    storage.setItem('splitroom_GOA26X', JSON.stringify(olderShapedState()))

    const loaded = loadRoomState('GOA26X')

    expect(loaded?.room.title).toBe('Goa Weekend')
    expect(loaded?.room.participants.every((participant) => participant.isClaimed)).toBe(true)
    expect(storage.getItem('splitroom_room_GOA26X')).not.toBe('{broken json')
  })

  it('does not fail a saved room when updating the recent-room list exceeds quota', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    storage.failWritesTo('splitroom_recent_rooms')

    expect(() => saveRoomState('GOA26X', createMockRoomState())).not.toThrow()
    expect(storage.getItem('splitroom_room_GOA26X')).not.toBeNull()
  })

  it('refuses to persist expenses with empty splits', () => {
    const state = createMockRoomState()
    state.expenses[0].splits = []

    expect(() => saveRoomState('GOA26X', state)).toThrow('persisted data contract')
    expect(storage.getItem('splitroom_room_GOA26X')).toBeNull()
  })

  it('repairs mismatched equal shares before returning the room', () => {
    const state = createMockRoomState()
    const firstExpense = state.expenses[0]
    storage.setItem('splitroom_room_GOA26X', JSON.stringify({
      ...state,
      expenses: [{
        ...firstExpense,
        splits: state.room.participants.map((participant) => ({
          participantId: participant.id,
          owedAmount: 1,
        })),
      }, ...state.expenses.slice(1)],
    }))

    const loaded = loadRoomState('GOA26X')
    const repairedExpense = loaded?.expenses[0]

    expect(repairedExpense?.splits.reduce((sum, split) => sum + split.owedAmount, 0))
      .toBe(repairedExpense?.amount)
    expect(repairedExpense?.splits).toHaveLength(state.room.participants.length)
  })
})
