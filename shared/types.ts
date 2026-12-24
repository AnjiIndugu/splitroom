export type RoomStatus = 'ACTIVE' | 'LOCKED' | 'ARCHIVED'
export type SyncStatus = 'synced' | 'pending_offline'
export type ExpenseType = 'expense' | 'transfer'
export type SplitMode = 'equal' | 'exact'

export interface Participant {
  id: string
  roomId: string
  displayName: string
  isHost: boolean
  isClaimed: boolean
}

export interface Room {
  id: string
  hostId?: string | null
  roomCode: string
  title: string
  status: RoomStatus
  allowNewJoins?: boolean
  createdAt: string
  participants: Participant[]
}

export interface ExpenseSplit {
  participantId: string
  owedAmount: number
}

export interface Expense {
  id: string
  clientUuid: string
  roomId: string
  type: ExpenseType
  splitMode: SplitMode
  paidById: string
  amount: number
  description: string
  rawMessage: string
  syncStatus: SyncStatus
  createdAt: string
  splits: ExpenseSplit[]
  editedAt?: string
  editedByName?: string
  previousAmount?: number
  version?: number
  createdByParticipantId?: string
}

export interface DraftExpense {
  clientUuid: string
  roomId: string
  type: ExpenseType
  splitMode: SplitMode
  paidById: string
  amount: number
  description: string
  rawMessage: string
  splits: ExpenseSplit[]
  confidence: 'high' | 'needs_review'
  duplicateWarning?: string
  reviewNote?: string
}

export interface ChatNote {
  id: string
  roomId: string
  authorId: string
  text: string
  createdAt: string
}

export interface SettlementTransfer {
  id: string
  fromParticipantId: string
  toParticipantId: string
  amount: number
  isSettled: boolean
}

export interface PersistedRoomState {
  room: Room
  expenses: Expense[]
  notes: ChatNote[]
  settledTransferIds: string[]
  lastSyncedAt: string | null
}

export interface RecentRoomSummary {
  roomCode: string
  title: string
  memberCount: number
  totalSpend: number
  status: RoomStatus
  lastOpenedAt: string
}

export type AsyncState<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'success'; data: T }
  | { status: 'error'; error: string }
