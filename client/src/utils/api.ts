import type {
  ChatNote,
  Expense,
  Participant,
  Room,
  RoomStatus,
  SettlementTransfer,
} from '@shared/types'

const API_BASE_URL = (
  import.meta.env.VITE_API_URL || 'http://localhost:4000/api'
).replace(/\/+$/, '')
const HOST_AUTH_KEY = 'splitroom_host_auth'

export interface HostProfile {
  id: string
  email: string
  name: string
}

export interface HostAuth {
  token: string
  host: HostProfile
}

export interface HostRoomSummary {
  id: string
  roomCode: string
  title: string
  status: RoomStatus
  totalSpend: number
  memberCount: number
}

export interface HostMe {
  host: HostProfile
  rooms: HostRoomSummary[]
}

export interface RoomPreview {
  roomCode: string
  title: string
  status: RoomStatus
  allowNewJoins: boolean
  participants: Array<Pick<Participant, 'id' | 'displayName' | 'isHost'> & { isClaimed: boolean }>
}

export interface RoomSnapshot {
  room: Room
  expenses: Expense[]
  deletedExpenseIds: string[]
  notes: ChatNote[]
  auditLogs: Array<Record<string, unknown>>
  serverTime: string
}

export interface RoomCreationResult {
  room: Room
  currentParticipant: Participant
  roomToken: string
}

export interface ParticipantResult {
  participant: Participant
  roomToken?: string
}

export interface SettlementSummary {
  groupSpendToday: number
  totalTripSpend: number
  memberBalances: Array<{
    participantId: string
    totalPaid: number
    fairShare: number
    netBalance: number
  }>
  transfers: SettlementTransfer[]
}

export interface CreateExpensePayload {
  clientUuid: string
  type: Expense['type']
  splitMode: Expense['splitMode']
  paidById: string
  amount: number
  description: string
  rawMessage: string
  splits: Expense['splits']
}

export interface EditExpensePayload {
  expectedVersion: number
  amount: number
  description: string
  splitMode: Expense['splitMode']
  splits: Expense['splits']
}

export interface ApiExpenseResult {
  expense: Expense
  deduplicated?: boolean
}

type AuthMode = 'none' | 'host' | 'optional-host' | 'room' | 'room-settings'

export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(
    status: number,
    code: string,
    message: string,
  ) {
    super(message)
    this.status = status
    this.code = code
    this.name = 'ApiError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function getHostAuth(): HostAuth | null {
  try {
    const raw = localStorage.getItem(HOST_AUTH_KEY)
    if (!raw) {
      return null
    }
    const value: unknown = JSON.parse(raw)
    if (!isRecord(value)
      || typeof value.token !== 'string'
      || !isRecord(value.host)
      || typeof value.host.id !== 'string'
      || typeof value.host.email !== 'string'
      || typeof value.host.name !== 'string') {
      return null
    }
    return {
      token: value.token,
      host: {
        id: value.host.id,
        email: value.host.email,
        name: value.host.name,
      },
    }
  } catch {
    return null
  }
}

export function saveHostAuth(auth: HostAuth): void {
  localStorage.setItem(HOST_AUTH_KEY, JSON.stringify(auth))
}

export function clearHostAuth(): void {
  localStorage.removeItem(HOST_AUTH_KEY)
}

export function roomTokenStorageKey(roomCode: string): string {
  return `splitroom_token_${roomCode.toUpperCase()}`
}

export function getRoomToken(roomCode: string): string | null {
  try {
    return localStorage.getItem(roomTokenStorageKey(roomCode))
  } catch {
    return null
  }
}

export function saveRoomToken(roomCode: string, token: string): void {
  localStorage.setItem(roomTokenStorageKey(roomCode), token)
}

export function clearRoomToken(roomCode: string): void {
  localStorage.removeItem(roomTokenStorageKey(roomCode))
}

function cloudRoomStorageKey(roomCode: string): string {
  return `splitroom_cloud_${roomCode.toUpperCase()}`
}

export function isCloudRoom(roomCode: string): boolean {
  try {
    return getRoomToken(roomCode) !== null
      || localStorage.getItem(cloudRoomStorageKey(roomCode)) === 'true'
  } catch {
    return getRoomToken(roomCode) !== null
  }
}

export function markCloudRoom(roomCode: string): void {
  localStorage.setItem(cloudRoomStorageKey(roomCode), 'true')
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  authMode: AuthMode = 'none',
  roomCode?: string,
): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('Accept', 'application/json')
  if (init.body !== undefined) {
    headers.set('Content-Type', 'application/json')
  }

  const hostAuth = getHostAuth()
  if ((authMode === 'host' || authMode === 'optional-host')
    && hostAuth) {
    headers.set('Authorization', `Bearer ${hostAuth.token}`)
  } else if (authMode === 'host') {
    throw new ApiError(401, 'HOST_AUTH_REQUIRED', 'Sign in as the room host to continue.')
  } else if (authMode === 'room-settings' && roomCode) {
    const roomToken = getRoomToken(roomCode)
    if (roomToken) {
      headers.set('X-Room-Token', roomToken)
    }
    if (hostAuth) {
      headers.set('Authorization', `Bearer ${hostAuth.token}`)
    }
    if (!roomToken && !hostAuth) {
      throw new ApiError(401, 'ROOM_AUTH_REQUIRED', 'Join this room as its host before changing settings.')
    }
  } else if (authMode === 'room' && roomCode) {
    const roomToken = getRoomToken(roomCode)
    if (roomToken) {
      headers.set('X-Room-Token', roomToken)
    } else if (hostAuth) {
      headers.set('Authorization', `Bearer ${hostAuth.token}`)
    } else {
      throw new ApiError(401, 'ROOM_AUTH_REQUIRED', 'Join this room before continuing.')
    }
  }

  let response: Response
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers,
    })
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'The server is unreachable. Your changes can be saved offline.')
  }

  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new ApiError(
      response.status,
      'INVALID_RESPONSE',
      response.ok ? 'The server returned an invalid response.' : 'The server request failed.',
    )
  }

  if (!response.ok || !isRecord(body) || body.success !== true || !('data' in body)) {
    const errorValue = isRecord(body) && typeof body.error === 'string'
      ? body.error
      : 'The server request failed.'
    const codeMatch = /^([A-Z][A-Z0-9_]*):\s*/.exec(errorValue)
    throw new ApiError(
      response.status,
      codeMatch?.[1] ?? 'API_ERROR',
      codeMatch ? errorValue.slice(codeMatch[0].length) : errorValue,
    )
  }

  return body.data as T
}

function jsonBody(value: unknown): string {
  return JSON.stringify(value)
}

function codePath(roomCode: string): string {
  return encodeURIComponent(roomCode.trim().toUpperCase())
}

export async function registerHost(input: {
  name: string
  email: string
  password: string
}): Promise<HostAuth> {
  const auth = await request<HostAuth>('/auth/register', {
    method: 'POST',
    body: jsonBody(input),
  })
  saveHostAuth(auth)
  return auth
}

export async function loginHost(input: {
  email: string
  password: string
}): Promise<HostAuth> {
  const auth = await request<HostAuth>('/auth/login', {
    method: 'POST',
    body: jsonBody(input),
  })
  saveHostAuth(auth)
  return auth
}

export function getHostMe(): Promise<HostMe> {
  return request<HostMe>('/auth/me', {}, 'host')
}

export async function createRoom(input: {
  title: string
  displayName: string
  initialFriends: string[]
}): Promise<RoomCreationResult> {
  const result = await request<RoomCreationResult>('/rooms', {
    method: 'POST',
    body: jsonBody(input),
  }, 'optional-host')
  saveRoomToken(result.room.roomCode, result.roomToken)
  markCloudRoom(result.room.roomCode)
  return result
}

export function getRoomPreview(roomCode: string): Promise<RoomPreview> {
  return request<RoomPreview>(`/rooms/${codePath(roomCode)}/preview`)
}

export function getRoomSnapshot(roomCode: string, since?: string): Promise<RoomSnapshot> {
  const query = since ? `?since=${encodeURIComponent(since)}` : ''
  return request<RoomSnapshot>(`/rooms/${codePath(roomCode)}${query}`, {}, 'room', roomCode)
}

export async function addParticipant(
  roomCode: string,
  displayName: string,
  isGhost = false,
): Promise<ParticipantResult> {
  const result = await request<ParticipantResult>(
    `/rooms/${codePath(roomCode)}/participants`,
    {
      method: 'POST',
      body: jsonBody({ displayName, ...(isGhost ? { isGhost: true } : {}) }),
    },
    isGhost ? 'host' : 'none',
  )
  if (result.roomToken) {
    saveRoomToken(roomCode, result.roomToken)
    markCloudRoom(roomCode)
  }
  return result
}

export async function claimParticipant(
  roomCode: string,
  participantId: string,
): Promise<ParticipantResult> {
  const result = await request<ParticipantResult>(
    `/rooms/${codePath(roomCode)}/participants/${encodeURIComponent(participantId)}/claim`,
    { method: 'POST' },
  )
  if (result.roomToken) {
    saveRoomToken(roomCode, result.roomToken)
    markCloudRoom(roomCode)
  }
  return result
}

export function resetParticipantClaim(
  roomCode: string,
  participantId: string,
): Promise<ParticipantResult> {
  return request<ParticipantResult>(
    `/rooms/${codePath(roomCode)}/participants/${encodeURIComponent(participantId)}/reset-claim`,
    { method: 'POST' },
    'host',
  )
}

export function updateRoomSettings(
  roomCode: string,
  settings: { status?: RoomStatus; allowNewJoins?: boolean },
): Promise<Room> {
  return request<Room>(`/rooms/${codePath(roomCode)}/settings`, {
    method: 'PATCH',
    body: jsonBody(settings),
  }, 'room-settings', roomCode)
}

export function createExpense(
  roomCode: string,
  payload: CreateExpensePayload,
): Promise<ApiExpenseResult> {
  return request<ApiExpenseResult>(`/rooms/${codePath(roomCode)}/expenses`, {
    method: 'POST',
    body: jsonBody(payload),
  }, 'room', roomCode)
}

export function editExpense(
  roomCode: string,
  expenseId: string,
  payload: EditExpensePayload,
): Promise<Expense> {
  return request<Expense>(`/rooms/${codePath(roomCode)}/expenses/${encodeURIComponent(expenseId)}`, {
    method: 'PATCH',
    body: jsonBody(payload),
  }, 'room', roomCode)
}

export function deleteExpense(
  roomCode: string,
  expenseId: string,
): Promise<{ deletedId: string }> {
  return request<{ deletedId: string }>(`/rooms/${codePath(roomCode)}/expenses/${encodeURIComponent(expenseId)}`, {
    method: 'DELETE',
  }, 'room', roomCode)
}

export function toggleSelfExpense(
  roomCode: string,
  expenseId: string,
  expectedVersion: number,
): Promise<Expense> {
  return request<Expense>(
    `/rooms/${codePath(roomCode)}/expenses/${encodeURIComponent(expenseId)}/toggle-self`,
    {
      method: 'POST',
      body: jsonBody({ expectedVersion }),
    },
    'room',
    roomCode,
  )
}

export function createNote(
  roomCode: string,
  payload: { clientUuid: string; text: string },
): Promise<ChatNote> {
  return request<ChatNote>(`/rooms/${codePath(roomCode)}/notes`, {
    method: 'POST',
    body: jsonBody(payload),
  }, 'room', roomCode)
}

export function getSettlement(roomCode: string): Promise<SettlementSummary> {
  return request<SettlementSummary>(`/rooms/${codePath(roomCode)}/settlement`, {}, 'room', roomCode)
}
