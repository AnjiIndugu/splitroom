import type {
  ChatNote,
  Expense,
  ExpenseSplit,
  Participant,
  PersistedRoomState,
  RecentRoomSummary,
  Room,
  RoomStatus,
  SettlementTransfer,
} from '@shared/types'
import type { RoomSnapshot } from './api'
import {
  getExpenseIdMappings,
  getOutbox,
  pendingExpenseIds,
  pendingCreateUuids,
} from './outbox'
export {
  clearRoomToken,
  getRoomToken,
  saveRoomToken,
} from './api'
import { createMockRoomState } from '../data/mockRoom'

const RECENT_ROOMS_KEY = 'splitroom_recent_rooms'
const LEGACY_ROOM_PREFIX = 'splitroom_'
const ROOM_PREFIX = 'splitroom_room_'
const MAX_RECENT_ROOMS = 10

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isRoomStatus(value: unknown): value is RoomStatus {
  return value === 'ACTIVE' || value === 'LOCKED' || value === 'ARCHIVED'
}

function isParticipant(value: unknown): value is Participant {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.roomId === 'string'
    && typeof value.displayName === 'string'
    && typeof value.isHost === 'boolean'
    && typeof value.isClaimed === 'boolean'
}

function isRoom(value: unknown): value is Room {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.roomCode === 'string'
    && typeof value.title === 'string'
    && isRoomStatus(value.status)
    && typeof value.createdAt === 'string'
    && Array.isArray(value.participants)
    && value.participants.every(isParticipant)
}

function isExpenseSplit(value: unknown): value is ExpenseSplit {
  return isRecord(value)
    && typeof value.participantId === 'string'
    && typeof value.owedAmount === 'number'
    && Number.isFinite(value.owedAmount)
    && value.owedAmount >= 0
}

function toCents(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100)
}

function hasValidExpenseSplits(
  expense: Expense,
  participantIds: Set<string>,
): boolean {
  const amountCents = toCents(expense.amount)
  return amountCents > 0
    && expense.splits.length > 0
    && participantIds.has(expense.paidById)
    && expense.splits.every((split) => participantIds.has(split.participantId))
    && new Set(expense.splits.map((split) => split.participantId)).size === expense.splits.length
    && expense.splits.reduce((total, split) => total + toCents(split.owedAmount), 0)
      === amountCents
    && (expense.type !== 'transfer'
      || (expense.splits.length === 1
        && expense.splits[0].participantId !== expense.paidById))
}

function isExpense(value: unknown): value is Expense {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.clientUuid === 'string'
    && typeof value.roomId === 'string'
    && (value.type === 'expense' || value.type === 'transfer')
    && (value.splitMode === 'equal' || value.splitMode === 'exact')
    && typeof value.paidById === 'string'
    && typeof value.amount === 'number'
    && Number.isFinite(value.amount)
    && typeof value.description === 'string'
    && typeof value.rawMessage === 'string'
    && (value.syncStatus === 'synced' || value.syncStatus === 'pending_offline')
    && typeof value.createdAt === 'string'
    && Array.isArray(value.splits)
    && value.splits.every(isExpenseSplit)
    && (value.editedAt === undefined || typeof value.editedAt === 'string')
    && (value.editedByName === undefined || typeof value.editedByName === 'string')
    && (value.previousAmount === undefined
      || (typeof value.previousAmount === 'number' && Number.isFinite(value.previousAmount)))
}

function isChatNote(value: unknown): value is ChatNote {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.roomId === 'string'
    && typeof value.authorId === 'string'
    && typeof value.text === 'string'
    && typeof value.createdAt === 'string'
}

function isSettlementTransfer(value: unknown): value is SettlementTransfer {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.fromParticipantId === 'string'
    && typeof value.toParticipantId === 'string'
    && typeof value.amount === 'number'
    && Number.isFinite(value.amount)
    && typeof value.isSettled === 'boolean'
}

function isPersistedRoomState(value: unknown): value is PersistedRoomState {
  if (!isRecord(value)
    || !isRoom(value.room)
    || !Array.isArray(value.expenses)
    || !value.expenses.every(isExpense)
    || !Array.isArray(value.notes)
    || !value.notes.every(isChatNote)
    || !Array.isArray(value.settledTransferIds)
    || !value.settledTransferIds.every((id: unknown) => typeof id === 'string')
    || !(value.lastSyncedAt === null || typeof value.lastSyncedAt === 'string')) {
    return false
  }

  const participantIds = new Set(value.room.participants.map(({ id }) => id))
  return value.expenses.every((expense) => hasValidExpenseSplits(expense, participantIds))
}

function isRecentRoomSummary(value: unknown): value is RecentRoomSummary {
  return isRecord(value)
    && typeof value.roomCode === 'string'
    && typeof value.title === 'string'
    && typeof value.memberCount === 'number'
    && typeof value.totalSpend === 'number'
    && isRoomStatus(value.status)
    && typeof value.lastOpenedAt === 'string'
}

function roomStorageKey(roomCode: string): string {
  return `${ROOM_PREFIX}${roomCode}`
}

export function getRoomStateStorageKey(roomCode: string): string {
  return roomStorageKey(roomCode)
}

function identityStorageKey(roomCode: string): string {
  return `${roomStorageKey(roomCode)}_identity`
}

function recentRooms(): RecentRoomSummary[] {
  const serializedRooms = localStorage.getItem(RECENT_ROOMS_KEY)
  if (serializedRooms === null) {
    return []
  }

  try {
    const parsedRooms: unknown = JSON.parse(serializedRooms)
    if (Array.isArray(parsedRooms) && parsedRooms.every(isRecentRoomSummary)) {
      return parsedRooms
    }
  } catch (error) {
    console.warn('Saved recent room list was corrupted and has been quarantined.', error)
  }

  quarantineStorageKey(RECENT_ROOMS_KEY, serializedRooms)
  return []
}

function updateRecentRooms(state: PersistedRoomState): void {
  const summary: RecentRoomSummary = {
    roomCode: state.room.roomCode,
    title: state.room.title,
    memberCount: state.room.participants.length,
    totalSpend: state.expenses.reduce(
      (total, expense) => total + (expense.type === 'expense' ? expense.amount : 0),
      0,
    ),
    status: state.room.status,
    lastOpenedAt: new Date().toISOString(),
  }
  const updatedRooms = [
    summary,
    ...recentRooms().filter((room) => room.roomCode !== summary.roomCode),
  ].slice(0, MAX_RECENT_ROOMS)
  localStorage.setItem(RECENT_ROOMS_KEY, JSON.stringify(updatedRooms))
}

function updateRecentRoomsSafely(state: PersistedRoomState): void {
  try {
    updateRecentRooms(state)
  } catch (error) {
    console.warn('Room data was saved, but recent rooms could not be updated.', error)
  }
}

function quarantineStorageKey(key: string, serializedValue: string): void {
  let quarantineKey = `splitroom_corrupt_${Date.now()}_${key}`
  let suffix = 1
  while (localStorage.getItem(quarantineKey) !== null) {
    quarantineKey = `splitroom_corrupt_${Date.now()}_${key}_${suffix}`
    suffix += 1
  }

  try {
    localStorage.setItem(quarantineKey, serializedValue)
  } catch (error) {
    console.warn(`Could not preserve corrupted storage key ${key}; removing it instead.`, error)
  }

  try {
    localStorage.removeItem(key)
  } catch (error) {
    console.warn(`Could not remove corrupted storage key ${key}.`, error)
  }
}

function evenlySplit(amountCents: number, participantIds: string[]): ExpenseSplit[] {
  const baseCents = Math.floor(amountCents / participantIds.length)
  const remainderCents = amountCents - baseCents * participantIds.length
  return participantIds.map((participantId, index) => ({
    participantId,
    owedAmount: (baseCents + (index === 0 ? remainderCents : 0)) / 100,
  }))
}

function repairExpenseSplits(
  expense: Expense,
  participants: Participant[],
): Expense {
  const amountCents = toCents(expense.amount)
  const participantIds = new Set(participants.map(({ id }) => id))
  if (amountCents <= 0 || !participantIds.has(expense.paidById)) {
    throw new Error(`Saved expense ${expense.id} has no valid payer or amount`)
  }

  const splits = [...new Map(
    expense.splits
      .filter((split) => participantIds.has(split.participantId))
      .map((split) => [split.participantId, {
        participantId: split.participantId,
        owedAmount: Math.max(0, toCents(split.owedAmount)) / 100,
      }]),
  ).values()]

  if (expense.type === 'transfer') {
    const recipient = splits.find((split) => split.participantId !== expense.paidById)
    if (!recipient) {
      throw new Error(`Saved transfer ${expense.id} has no valid recipient`)
    }
    return {
      ...expense,
      amount: amountCents / 100,
      splitMode: 'exact',
      splits: [{ participantId: recipient.participantId, owedAmount: amountCents / 100 }],
    }
  }

  const finalSplits = splits.length > 0
    ? splits
    : participants.map((participant) => ({
      participantId: participant.id,
      owedAmount: 0,
    }))
  if (finalSplits.length === 0) {
    throw new Error(`Saved expense ${expense.id} has no room members to split with`)
  }

  const totalCents = finalSplits.reduce((total, split) => total + toCents(split.owedAmount), 0)
  if (totalCents === amountCents) {
    return { ...expense, amount: amountCents / 100, splits: finalSplits }
  }
  if (expense.splitMode === 'equal' || splits.length === 0) {
    return {
      ...expense,
      amount: amountCents / 100,
      splits: evenlySplit(amountCents, finalSplits.map((split) => split.participantId)),
    }
  }

  const adjustedFirstCents = toCents(finalSplits[0].owedAmount) + amountCents - totalCents
  if (adjustedFirstCents >= 0) {
    return {
      ...expense,
      amount: amountCents / 100,
      splits: finalSplits.map((split, index) => (
        index === 0 ? { ...split, owedAmount: adjustedFirstCents / 100 } : split
      )),
    }
  }

  return {
    ...expense,
    amount: amountCents / 100,
    splitMode: 'equal',
    splits: evenlySplit(amountCents, finalSplits.map((split) => split.participantId)),
  }
}

function migrateLegacyRoomState(
  value: unknown,
  roomCode: string,
): PersistedRoomState {
  if (!isRecord(value) || !isRecord(value.room)) {
    throw new Error(`Saved room state for ${roomCode} is invalid`)
  }

  const legacyRoom = value.room
  if (typeof legacyRoom.id !== 'string'
    || typeof legacyRoom.roomCode !== 'string'
    || typeof legacyRoom.title !== 'string'
    || typeof legacyRoom.createdAt !== 'string'
    || (!isRoomStatus(legacyRoom.status) && typeof legacyRoom.isLocked !== 'boolean')
    || !Array.isArray(legacyRoom.participants)
    || !Array.isArray(value.expenses)) {
    throw new Error(`Saved room state for ${roomCode} is invalid`)
  }
  if (legacyRoom.roomCode !== roomCode) {
    throw new Error(`Saved room code does not match ${roomCode}`)
  }

  const legacyParticipants: unknown[] = legacyRoom.participants
  const legacyExpenses: unknown[] = value.expenses
  const room: Room = {
    id: legacyRoom.id,
    roomCode: legacyRoom.roomCode,
    title: legacyRoom.title,
    status: isRoomStatus(legacyRoom.status)
      ? legacyRoom.status
      : legacyRoom.isLocked === true ? 'LOCKED' : 'ACTIVE',
    createdAt: legacyRoom.createdAt,
    participants: legacyParticipants.map((value): Participant => {
      if (!isRecord(value)
        || typeof value.id !== 'string'
        || typeof value.roomId !== 'string'
        || typeof value.displayName !== 'string'
        || typeof value.isHost !== 'boolean') {
        throw new Error(`Saved participant in room ${roomCode} is invalid`)
      }

      return {
        id: value.id,
        roomId: value.roomId,
        displayName: value.displayName,
        isHost: value.isHost,
        isClaimed: typeof value.isClaimed === 'boolean' ? value.isClaimed : true,
      }
    }),
  }

  const participantIds = new Set(room.participants.map(({ id }) => id))
  const expenses: Expense[] = legacyExpenses.map((value): Expense => {
    if (!isRecord(value)
      || typeof value.id !== 'string'
      || typeof value.clientUuid !== 'string'
      || typeof value.roomId !== 'string'
      || typeof value.paidById !== 'string'
      || typeof value.amount !== 'number'
      || !Number.isFinite(value.amount)
      || value.amount <= 0
      || typeof value.description !== 'string'
      || typeof value.rawMessage !== 'string'
      || typeof value.createdAt !== 'string') {
      throw new Error(`Saved expense in room ${roomCode} is invalid`)
    }

    const type = value.type === 'transfer' ? 'transfer' : 'expense'
    const initialSplitMode = value.splitMode === 'exact' ? 'exact' : 'equal'
    const candidate: Expense = {
      id: value.id,
      clientUuid: value.clientUuid,
      roomId: value.roomId,
      type,
      splitMode: type === 'transfer' ? 'exact' : initialSplitMode,
      paidById: value.paidById,
      amount: Math.round((value.amount + Number.EPSILON) * 100) / 100,
      description: value.description,
      rawMessage: value.rawMessage,
      syncStatus: value.syncStatus === 'pending_offline' ? 'pending_offline' : 'synced',
      createdAt: value.createdAt,
      splits: Array.isArray(value.splits)
        ? value.splits.filter(isExpenseSplit)
          .filter((split) => participantIds.has(split.participantId))
          .map((split) => ({
            participantId: split.participantId,
            owedAmount: split.owedAmount,
          }))
        : [],
      ...(typeof value.editedAt === 'string' ? { editedAt: value.editedAt } : {}),
      ...(typeof value.editedByName === 'string' ? { editedByName: value.editedByName } : {}),
      ...(typeof value.previousAmount === 'number' ? { previousAmount: value.previousAmount } : {}),
    }
    return repairExpenseSplits(candidate, room.participants)
  })

  const legacySettlements: unknown[] = Array.isArray(value.settlements)
    ? value.settlements
    : []

  return {
    room,
    expenses,
    notes: Array.isArray(value.notes) && value.notes.every(isChatNote) ? value.notes : [],
    settledTransferIds: Array.isArray(value.settledTransferIds)
      ? value.settledTransferIds.filter((id: unknown): id is string => typeof id === 'string')
      : legacySettlements
        .filter(isSettlementTransfer)
        .filter((transfer) => transfer.isSettled)
        .map((transfer) => transfer.id),
    lastSyncedAt: typeof value.lastSyncedAt === 'string' ? value.lastSyncedAt : null,
  }
}

export function loadRecentRooms(): RecentRoomSummary[] {
  return recentRooms()
    .filter((room) => room.status === 'ACTIVE')
    .sort((left, right) => Date.parse(right.lastOpenedAt) - Date.parse(left.lastOpenedAt))
}

function readRoomStateFromKey(
  key: string,
  roomCode: string,
): { state: PersistedRoomState; migrated: boolean } | null {
  const serializedState = localStorage.getItem(key)
  if (serializedState === null) {
    return null
  }

  try {
    const parsedState: unknown = JSON.parse(serializedState)
    if (isPersistedRoomState(parsedState)
      && parsedState.room.roomCode === roomCode) {
      return { state: parsedState, migrated: false }
    }
    return {
      state: migrateLegacyRoomState(parsedState, roomCode),
      migrated: true,
    }
  } catch (error) {
    console.warn(`Saved room data at ${key} could not be loaded and was quarantined.`, error)
    quarantineStorageKey(key, serializedState)
    return null
  }
}

export function loadRoomState(
  roomCode: string,
  updateRecents = true,
): PersistedRoomState | null {
  const roomKeys = [
    roomStorageKey(roomCode),
    `${LEGACY_ROOM_PREFIX}${roomCode}`,
  ]

  for (const key of roomKeys) {
    const loaded = readRoomStateFromKey(key, roomCode)
    if (!loaded) {
      continue
    }
    if (loaded.migrated) {
      try {
        localStorage.setItem(roomStorageKey(roomCode), JSON.stringify(loaded.state))
      } catch (error) {
        console.warn(`Migrated room ${roomCode} could not be persisted; it will be retried next load.`, error)
      }
    }
    if (updateRecents) {
      updateRecentRoomsSafely(loaded.state)
    }
    return loaded.state
  }

  if (roomCode !== 'GOA26X') {
    return null
  }

  const seededState = createMockRoomState()
  saveRoomState(roomCode, seededState)
  return seededState
}

export function saveRoomState(roomCode: string, state: PersistedRoomState): void {
  if (state.room.roomCode !== roomCode || !isPersistedRoomState(state)) {
    throw new Error(`Room state for ${roomCode} violates the persisted data contract`)
  }
  localStorage.setItem(roomStorageKey(roomCode), JSON.stringify(state))
  updateRecentRoomsSafely(state)
}

export function getUserIdentity(roomCode: string): Participant | null {
  const newIdentityKey = identityStorageKey(roomCode)
  const identityKeys = [
    newIdentityKey,
    `${LEGACY_ROOM_PREFIX}${roomCode}_identity`,
  ]

  for (const key of identityKeys) {
    const serializedIdentity = localStorage.getItem(key)
    if (serializedIdentity === null) {
      continue
    }

    try {
      const parsedIdentity: unknown = JSON.parse(serializedIdentity)
      const identity = isRecord(parsedIdentity) && typeof parsedIdentity.isClaimed !== 'boolean'
        ? { ...parsedIdentity, isClaimed: true }
        : parsedIdentity
      if (!isParticipant(identity)) {
        throw new Error(`Saved identity for ${roomCode} is invalid`)
      }
      if (key !== newIdentityKey) {
        try {
          localStorage.setItem(newIdentityKey, JSON.stringify(identity))
        } catch (error) {
          console.warn(`Migrated identity for ${roomCode} could not be persisted.`, error)
        }
      }
      return identity
    } catch (error) {
      console.warn(`Saved identity at ${key} could not be loaded and was quarantined.`, error)
      quarantineStorageKey(key, serializedIdentity)
    }
  }

  return null
}

export function saveUserIdentity(roomCode: string, participant: Participant): void {
  localStorage.setItem(identityStorageKey(roomCode), JSON.stringify(participant))
}

export function mergeServerSnapshot(
  roomCode: string,
  current: PersistedRoomState | null,
  snapshot: RoomSnapshot,
): PersistedRoomState {
  const compatibleCurrent = current?.room.id === snapshot.room.id ? current : null
  const state: PersistedRoomState = compatibleCurrent ?? {
    room: snapshot.room,
    expenses: [],
    notes: [],
    settledTransferIds: [],
    lastSyncedAt: null,
  }
  const queuedExpenseIds = pendingExpenseIds(roomCode)
  const queuedCreateUuids = pendingCreateUuids(roomCode)
  const queuedDeletes = new Set<string>()
  for (const item of getOutbox(roomCode)) {
    if (item.type === 'delete_expense') {
      queuedDeletes.add(item.payload.expenseId)
    }
  }
  const mergedExpenses = new Map(state.expenses.map((expense) => [expense.id, expense]))
  const expenseIdMappings = getExpenseIdMappings(roomCode)
  for (const [clientUuid, serverId] of expenseIdMappings) {
    const localExpense = [...mergedExpenses.values()].find(
      (expense) => expense.clientUuid === clientUuid,
    )
    if (localExpense && localExpense.id !== serverId) {
      mergedExpenses.delete(localExpense.id)
      mergedExpenses.set(serverId, { ...localExpense, id: serverId })
    }
  }

  for (const expense of snapshot.expenses) {
    const localMatch = [...mergedExpenses.values()].find(
      (localExpense) => localExpense.clientUuid === expense.clientUuid,
    )
    if (localMatch && localMatch.id !== expense.id) {
      mergedExpenses.delete(localMatch.id)
    }
    if (queuedDeletes.has(expense.id)) {
      mergedExpenses.delete(expense.id)
    } else if (!(queuedExpenseIds.has(expense.id)
      && localMatch?.syncStatus === 'pending_offline')) {
      mergedExpenses.set(expense.id, expense)
    }
  }

  for (const deletedId of snapshot.deletedExpenseIds) {
    if (!queuedExpenseIds.has(deletedId)) {
      mergedExpenses.delete(deletedId)
    }
  }
  for (const expense of state.expenses) {
    if (expense.syncStatus === 'pending_offline'
      && queuedCreateUuids.has(expense.clientUuid)
      && ![...mergedExpenses.values()].some(
        (serverExpense) => serverExpense.clientUuid === expense.clientUuid,
      )) {
      mergedExpenses.set(expense.id, expense)
    }
  }

  const mergedNotes = new Map(state.notes.map((note) => [note.id, note]))
  for (const note of snapshot.notes) {
    mergedNotes.set(note.id, note)
  }
  const updatedState: PersistedRoomState = {
    ...state,
    room: snapshot.room,
    expenses: [...mergedExpenses.values()]
      .filter((expense) => !queuedDeletes.has(expense.id))
      .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt)),
    notes: [...mergedNotes.values()]
      .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt)),
    lastSyncedAt: snapshot.serverTime,
  }
  return updatedState
}
