import {
  ApiError,
  createExpense,
  createNote,
  deleteExpense,
  editExpense,
  toggleSelfExpense,
  type CreateExpensePayload,
  type EditExpensePayload,
} from './api'

export type OutboxMutation =
  | { type: 'create_expense'; payload: CreateExpensePayload }
  | { type: 'edit_expense'; payload: { expenseId: string } & EditExpensePayload }
  | { type: 'delete_expense'; payload: { expenseId: string } }
  | { type: 'toggle_self'; payload: { expenseId: string; expectedVersion: number } }
  | { type: 'create_note'; payload: { clientUuid: string; text: string } }

interface OutboxMetadata {
  id: string
  clientUuid: string
  createdAt: string
  blockedReason?: string
}

export type OutboxItem = OutboxMetadata & OutboxMutation

export interface FlushOutboxResult {
  flushed: number
  pending: number
  conflict?: string
}

function outboxKey(roomCode: string): string {
  return `splitroom_outbox_${roomCode.toUpperCase()}`
}

function expenseIdMapKey(roomCode: string): string {
  return `splitroom_expense_ids_${roomCode.toUpperCase()}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isOutboxItem(value: unknown): value is OutboxItem {
  if (!isRecord(value)
    || typeof value.id !== 'string'
    || typeof value.clientUuid !== 'string'
    || typeof value.createdAt !== 'string'
    || (value.blockedReason !== undefined && typeof value.blockedReason !== 'string')
    || !isRecord(value.payload)) {
    return false
  }
  const payload = value.payload
  const isSplits = Array.isArray(payload.splits)
    && payload.splits.every((split: unknown) => isRecord(split)
      && typeof split.participantId === 'string'
      && typeof split.owedAmount === 'number')
  switch (value.type) {
    case 'create_expense':
      return typeof payload.clientUuid === 'string'
        && (payload.type === 'expense' || payload.type === 'transfer')
        && (payload.splitMode === 'equal' || payload.splitMode === 'exact')
        && typeof payload.paidById === 'string'
        && typeof payload.amount === 'number'
        && typeof payload.description === 'string'
        && typeof payload.rawMessage === 'string'
        && isSplits
    case 'edit_expense':
      return typeof payload.expenseId === 'string'
        && typeof payload.expectedVersion === 'number'
        && typeof payload.amount === 'number'
        && typeof payload.description === 'string'
        && (payload.splitMode === 'equal' || payload.splitMode === 'exact')
        && isSplits
    case 'delete_expense':
      return typeof payload.expenseId === 'string'
    case 'toggle_self':
      return typeof payload.expenseId === 'string'
        && typeof payload.expectedVersion === 'number'
    case 'create_note':
      return typeof payload.clientUuid === 'string'
        && typeof payload.text === 'string'
    default:
      return false
  }
}

export function getOutbox(roomCode: string): OutboxItem[] {
  const key = outboxKey(roomCode)
  let serialized: string | null
  try {
    serialized = localStorage.getItem(key)
  } catch (error) {
    console.warn(`Could not read the outbox for ${roomCode}.`, error)
    return []
  }
  if (!serialized) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(serialized)
    if (Array.isArray(parsed) && parsed.every(isOutboxItem)) {
      return parsed
    }
  } catch (error) {
    console.warn(`The outbox for ${roomCode} is corrupted.`, error)
  }

  const quarantineKey = `splitroom_corrupt_${Date.now()}_${key}`
  try {
    localStorage.setItem(quarantineKey, serialized)
  } catch (error) {
    console.warn(`Could not preserve the corrupted outbox for ${roomCode}.`, error)
  }
  try {
    localStorage.removeItem(key)
  } catch (error) {
    console.warn(`Could not remove the corrupted outbox for ${roomCode}.`, error)
  }
  return []
}

function writeOutbox(roomCode: string, items: OutboxItem[]): void {
  const key = outboxKey(roomCode)
  if (items.length === 0) {
    localStorage.removeItem(key)
    return
  }
  localStorage.setItem(key, JSON.stringify(items))
}

function rememberExpenseId(roomCode: string, clientUuid: string, expenseId: string): void {
  const key = expenseIdMapKey(roomCode)
  const mappings: Record<string, string> = {}
  try {
    const raw = localStorage.getItem(key)
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      if (isRecord(parsed)
        && Object.values(parsed).every((value) => typeof value === 'string')) {
        for (const [uuid, id] of Object.entries(parsed)) {
          if (typeof id === 'string') {
            mappings[uuid] = id
          }
        }
      }
    }
  } catch (error) {
    console.warn(`Could not read expense identifiers for ${roomCode}.`, error)
  }
  mappings[clientUuid] = expenseId
  localStorage.setItem(key, JSON.stringify(mappings))
}

export function getExpenseIdMappings(roomCode: string): ReadonlyMap<string, string> {
  try {
    const raw = localStorage.getItem(expenseIdMapKey(roomCode))
    if (!raw) {
      return new Map()
    }
    const parsed: unknown = JSON.parse(raw)
    if (isRecord(parsed)) {
      const mappings = new Map<string, string>()
      for (const [uuid, id] of Object.entries(parsed)) {
        if (typeof id !== 'string') {
          return new Map()
        }
        mappings.set(uuid, id)
      }
      return mappings
    }
  } catch (error) {
    console.warn(`Could not load expense identifiers for ${roomCode}.`, error)
  }
  return new Map()
}

export function enqueueMutation(
  roomCode: string,
  mutation: OutboxMutation,
  relatedClientUuid?: string,
): OutboxItem {
  const clientUuid = relatedClientUuid
    ?? (mutation.type === 'create_expense' || mutation.type === 'create_note'
    ? mutation.payload.clientUuid
    : crypto.randomUUID())
  const item: OutboxItem = {
    ...mutation,
    id: crypto.randomUUID(),
    clientUuid,
    createdAt: new Date().toISOString(),
  }
  writeOutbox(roomCode, [...getOutbox(roomCode), item])
  return item
}

async function replay(roomCode: string, item: OutboxItem): Promise<string | void> {
  switch (item.type) {
    case 'create_expense':
      return (await createExpense(roomCode, item.payload)).expense.id
    case 'edit_expense': {
      const { expenseId, ...payload } = item.payload
      await editExpense(roomCode, expenseId, payload)
      return
    }
    case 'delete_expense':
      await deleteExpense(roomCode, item.payload.expenseId)
      return
    case 'toggle_self': {
      const payload = item.payload
      await toggleSelfExpense(roomCode, payload.expenseId, payload.expectedVersion)
      return
    }
    case 'create_note':
      await createNote(roomCode, item.payload)
  }
}

export async function flushOutbox(roomCode: string): Promise<FlushOutboxResult> {
  let items = getOutbox(roomCode)
  let flushed = 0
  while (items.length > 0) {
    const item = items[0]
    if (!item) {
      break
    }
    if (item.blockedReason) {
      return { flushed, pending: items.length, conflict: item.blockedReason }
    }
    try {
      const replayResult = await replay(roomCode, item)
      if (item.type === 'create_expense' && typeof replayResult === 'string') {
        rememberExpenseId(roomCode, item.clientUuid, replayResult)
        items = items.map((entry) => {
          if (entry.clientUuid !== item.clientUuid) {
            return entry
          }
          switch (entry.type) {
            case 'edit_expense':
              return {
                ...entry,
                payload: { ...entry.payload, expenseId: replayResult },
              }
            case 'delete_expense':
              return { ...entry, payload: { expenseId: replayResult } }
            case 'toggle_self':
              return {
                ...entry,
                payload: { ...entry.payload, expenseId: replayResult },
              }
            default:
              return entry
          }
        })
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 0) {
        return { flushed, pending: items.length }
      }
      const message = error instanceof ApiError
        ? error.message
        : error instanceof Error ? error.message : 'The queued change could not be synchronized.'
      if (error instanceof ApiError && (error.status === 403 || error.status === 409)) {
        items = items.map((entry) => entry.id === item.id
          ? { ...entry, blockedReason: message }
          : entry)
        writeOutbox(roomCode, items)
        return { flushed, pending: items.length, conflict: message }
      }
      return { flushed, pending: items.length, conflict: message }
    }

    items = items.filter((entry) => entry.id !== item.id)
    writeOutbox(roomCode, items)
    flushed += 1
  }
  return { flushed, pending: 0 }
}

export function pendingExpenseIds(roomCode: string): Set<string> {
  const ids = new Set<string>()
  for (const item of getOutbox(roomCode)) {
    if (item.type === 'edit_expense'
      || item.type === 'delete_expense'
      || item.type === 'toggle_self') {
      ids.add(item.payload.expenseId)
    }
  }
  return ids
}

export function pendingCreateUuids(roomCode: string): Set<string> {
  return new Set(getOutbox(roomCode)
    .filter((item) => item.type === 'create_expense')
    .map((item) => item.payload.clientUuid))
}
