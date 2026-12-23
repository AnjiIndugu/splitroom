import type {
  Expense,
  Participant,
  PersistedRoomState,
  Room,
} from '@shared/types'

const roomId = 'goa-weekend-2026'

function timestampDaysAgo(daysAgo: number, hour: number): string {
  const timestamp = new Date()
  timestamp.setDate(timestamp.getDate() - daysAgo)
  timestamp.setHours(hour, 0, 0, 0)
  return timestamp.toISOString()
}

export const mockParticipants: Participant[] = [
  { id: 'aarav', roomId, displayName: 'Aarav', isHost: true, isClaimed: true },
  { id: 'kiran', roomId, displayName: 'Kiran', isHost: false, isClaimed: true },
  { id: 'priya', roomId, displayName: 'Priya', isHost: false, isClaimed: true },
  { id: 'sai', roomId, displayName: 'Sai', isHost: false, isClaimed: false },
]

export const mockRoom: Room = {
  id: roomId,
  roomCode: 'GOA26X',
  title: 'Goa Weekend',
  status: 'ACTIVE',
  createdAt: timestampDaysAgo(2, 9),
  participants: mockParticipants,
}

export const mockExpenses: Expense[] = [
  {
    id: 'expense-stay',
    clientUuid: 'demo-client-uuid-stay',
    roomId,
    type: 'expense',
    splitMode: 'equal',
    paidById: 'aarav',
    amount: 12000,
    description: 'Beachside guesthouse',
    rawMessage: 'Guesthouse for the weekend ₹12000',
    syncStatus: 'synced',
    createdAt: timestampDaysAgo(1, 10),
    splits: [
      { participantId: 'aarav', owedAmount: 3000 },
      { participantId: 'kiran', owedAmount: 3000 },
      { participantId: 'priya', owedAmount: 3000 },
      { participantId: 'sai', owedAmount: 3000 },
    ],
  },
  {
    id: 'expense-scooters',
    clientUuid: 'demo-client-uuid-scooters',
    roomId,
    type: 'expense',
    splitMode: 'equal',
    paidById: 'kiran',
    amount: 2400,
    description: 'Scooter rentals',
    rawMessage: 'Two scooter rentals ₹2400',
    syncStatus: 'synced',
    createdAt: timestampDaysAgo(1, 13),
    splits: [
      { participantId: 'aarav', owedAmount: 600 },
      { participantId: 'kiran', owedAmount: 600 },
      { participantId: 'priya', owedAmount: 600 },
      { participantId: 'sai', owedAmount: 600 },
    ],
  },
  {
    id: 'expense-dinner',
    clientUuid: 'demo-client-uuid-dinner',
    roomId,
    type: 'expense',
    splitMode: 'equal',
    paidById: 'priya',
    amount: 6800,
    description: 'Seafood dinner',
    rawMessage: 'Dinner at the shack ₹6800',
    syncStatus: 'synced',
    createdAt: timestampDaysAgo(0, 8),
    splits: [
      { participantId: 'aarav', owedAmount: 1700 },
      { participantId: 'kiran', owedAmount: 1700 },
      { participantId: 'priya', owedAmount: 1700 },
      { participantId: 'sai', owedAmount: 1700 },
    ],
    editedAt: timestampDaysAgo(0, 8),
    editedByName: 'Priya',
    previousAmount: 6400,
  },
  {
    id: 'expense-ferry',
    clientUuid: 'demo-client-uuid-ferry',
    roomId,
    type: 'expense',
    splitMode: 'equal',
    paidById: 'sai',
    amount: 3200,
    description: 'Ferry tickets',
    rawMessage: 'Ferry tickets for everyone ₹3200',
    syncStatus: 'pending_offline',
    createdAt: timestampDaysAgo(0, 9),
    splits: [
      { participantId: 'aarav', owedAmount: 800 },
      { participantId: 'kiran', owedAmount: 800 },
      { participantId: 'priya', owedAmount: 800 },
      { participantId: 'sai', owedAmount: 800 },
    ],
  },
  {
    id: 'transfer-cash-advance',
    clientUuid: 'demo-client-uuid-cash-advance',
    roomId,
    type: 'transfer',
    splitMode: 'exact',
    paidById: 'kiran',
    amount: 2000,
    description: 'Transfer to Aarav',
    rawMessage: 'Kiran gave 2000 to Aarav',
    syncStatus: 'synced',
    createdAt: timestampDaysAgo(0, 10),
    splits: [{ participantId: 'aarav', owedAmount: 2000 }],
  },
]

export function createMockRoomState(): PersistedRoomState {
  return {
    room: {
      ...mockRoom,
      participants: mockParticipants.map((participant) => ({ ...participant })),
    },
    expenses: mockExpenses.map((expense) => ({
      ...expense,
      splits: expense.splits.map((split) => ({ ...split })),
    })),
    notes: [],
    settledTransferIds: [],
    lastSyncedAt: null,
  }
}
