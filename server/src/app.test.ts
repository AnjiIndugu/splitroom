import { randomUUID } from 'node:crypto'
import type { Expense, Participant, Room } from '@shared/types'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from './app'
import { pool } from './db/pool'
import { deleteHostByIdForCleanup } from './repositories/host.repository'
import { deleteRoomByCodeForHost } from './repositories/room.repository'

interface ApiEnvelope<T> {
  success: boolean
  data: T
}

interface HostProfile {
  id: string
  name: string
  email: string
}

interface CreateRoomResult {
  room: Room
  currentParticipant: Participant
  roomToken: string
}

interface MemberTokenResult {
  participant: Participant
  roomToken: string
}

interface VersionedExpense extends Expense {
  version: number
}

interface TestRoom {
  code: string
  hostParticipant: Participant
  hostRoomToken: string
  guestParticipant: Participant
  guestRoomToken: string
}

function responseData<T>(response: { body: unknown }): T {
  const envelope = response.body as ApiEnvelope<T>
  expect(envelope.success).toBe(true)
  return envelope.data
}

function expenseBody(
  room: TestRoom,
  clientUuid: string,
  amount: number,
  splitAmount: number,
): {
  clientUuid: string
  type: 'expense'
  splitMode: 'exact'
  paidById: string
  amount: number
  description: string
  rawMessage: string
  splits: Array<{ participantId: string; owedAmount: number }>
} {
  return {
    clientUuid,
    type: 'expense',
    splitMode: 'exact',
    paidById: room.hostParticipant.id,
    amount,
    description: 'Integration test expense',
    rawMessage: 'Integration test expense',
    splits: [
      { participantId: room.hostParticipant.id, owedAmount: splitAmount },
      { participantId: room.guestParticipant.id, owedAmount: splitAmount },
    ],
  }
}

describe('SplitRoom API integration', () => {
  let hostId = ''
  let hostToken = ''
  let roomA!: TestRoom
  let roomB!: TestRoom
  let roomBExpenseId = ''
  const createdRoomCodes: string[] = []

  async function createTestRoom(title: string): Promise<TestRoom> {
    const createResponse = await request(app)
      .post('/api/rooms')
      .set('Authorization', `Bearer ${hostToken}`)
      .send({ title, initialFriends: [`${title} ghost`] })

    expect(createResponse.status).toBe(201)
    const created = responseData<CreateRoomResult>(createResponse)
    createdRoomCodes.push(created.room.roomCode)
    const ghost = created.room.participants.find((participant) => !participant.isHost)
    if (!ghost) {
      throw new Error('Test room did not include its ghost participant.')
    }

    const claimResponse = await request(app)
      .post(`/api/rooms/${created.room.roomCode}/participants/${ghost.id}/claim`)
    expect(claimResponse.status).toBe(200)
    const claimed = responseData<MemberTokenResult>(claimResponse)
    return {
      code: created.room.roomCode,
      hostParticipant: created.currentParticipant,
      hostRoomToken: created.roomToken,
      guestParticipant: claimed.participant,
      guestRoomToken: claimed.roomToken,
    }
  }

  beforeAll(async () => {
    const registration = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'SplitRoom QA Host',
        email: `qa-${randomUUID()}@example.test`,
        password: `Qa-${randomUUID()}-Password`,
      })
    expect(registration.status).toBe(201)
    const hostData = responseData<{ token: string; host: HostProfile }>(registration)
    hostId = hostData.host.id
    hostToken = hostData.token

    roomA = await createTestRoom(`QA Alpha ${randomUUID().slice(0, 8)}`)
    roomB = await createTestRoom(`QA Beta ${randomUUID().slice(0, 8)}`)

    const roomBExpenseResponse = await request(app)
      .post(`/api/rooms/${roomB.code}/expenses`)
      .set('X-Room-Token', roomB.guestRoomToken)
      .send({
        ...expenseBody(roomB, randomUUID(), 200, 100),
        splits: [
          { participantId: roomB.hostParticipant.id, owedAmount: 100 },
          { participantId: roomB.guestParticipant.id, owedAmount: 100 },
        ],
      })
    expect(roomBExpenseResponse.status).toBe(201)
    const roomBExpense = responseData<{ expense: VersionedExpense }>(roomBExpenseResponse)
    roomBExpenseId = roomBExpense.expense.id
  })

  afterAll(async () => {
    try {
      if (hostId) {
        await Promise.all(createdRoomCodes.map((code) => deleteRoomByCodeForHost(code, hostId)))
        await deleteHostByIdForCleanup(hostId)
      }
    } finally {
      await pool.end()
    }
  })

  it('reports database health', async () => {
    const response = await request(app).get('/api/health')
    expect(response.status).toBe(200)
    expect(responseData<{ status: string; db: string }>(response).db).toBe('connected')
  })

  it('rejects repeated and host ghost claims, and lets the owner reset a guest claim', async () => {
    const unauthorizedReset = await request(app)
      .post(`/api/rooms/${roomA.code}/participants/${roomA.guestParticipant.id}/reset-claim`)
      .set('Authorization', `Bearer ${roomA.guestRoomToken}`)
    expect(unauthorizedReset.status).toBe(401)

    const repeatedClaim = await request(app)
      .post(`/api/rooms/${roomA.code}/participants/${roomA.guestParticipant.id}/claim`)
    expect(repeatedClaim.status).toBe(409)

    const hostClaim = await request(app)
      .post(`/api/rooms/${roomA.code}/participants/${roomA.hostParticipant.id}/claim`)
    expect(hostClaim.status).toBe(409)

    const oldRoomToken = roomA.guestRoomToken
    const reset = await request(app)
      .post(`/api/rooms/${roomA.code}/participants/${roomA.guestParticipant.id}/reset-claim`)
      .set('Authorization', `Bearer ${hostToken}`)
    expect(reset.status).toBe(200)
    expect(responseData<{ participant: Participant }>(reset).participant.isClaimed).toBe(false)

    const oldTokenUse = await request(app)
      .post(`/api/rooms/${roomA.code}/notes`)
      .set('X-Room-Token', oldRoomToken)
      .send({ text: 'Old device must be invalidated' })
    expect(oldTokenUse.status).toBe(403)

    const reclaimed = await request(app)
      .post(`/api/rooms/${roomA.code}/participants/${roomA.guestParticipant.id}/claim`)
    expect(reclaimed.status).toBe(200)
    roomA.guestRoomToken = responseData<MemberTokenResult>(reclaimed).roomToken
  })

  it('rejects a room token at the host-only endpoint', async () => {
    const response = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${roomA.guestRoomToken}`)
    expect(response.status).toBe(401)
  })

  it('requires room membership to read room snapshots and settlement data', async () => {
    const roomResponse = await request(app).get(`/api/rooms/${roomA.code}`)
    expect(roomResponse.status).toBe(401)

    const settlementResponse = await request(app).get(`/api/rooms/${roomA.code}/settlement`)
    expect(settlementResponse.status).toBe(401)

    const authorized = await request(app)
      .get(`/api/rooms/${roomA.code}`)
      .set('X-Room-Token', roomA.guestRoomToken)
    expect(authorized.status).toBe(200)
    expect(responseData<{ room: Room }>(authorized).room.allowNewJoins).toBe(true)
  })

  it('rejects expense creation without a Room Token', async () => {
    const response = await request(app)
      .post(`/api/rooms/${roomA.code}/expenses`)
      .send(expenseBody(roomA, randomUUID(), 500, 250))
    expect(response.status).toBe(401)
  })

  it('blocks cross-room IDOR attempts for both edit and delete', async () => {
    const patchResponse = await request(app)
      .patch(`/api/rooms/${roomB.code}/expenses/${roomBExpenseId}`)
      .set('X-Room-Token', roomA.guestRoomToken)
      .send({
        expectedVersion: 1,
        amount: 200,
        splits: [
          { participantId: roomB.hostParticipant.id, owedAmount: 100 },
          { participantId: roomB.guestParticipant.id, owedAmount: 100 },
        ],
      })
    expect(patchResponse.status).toBe(403)

    const deleteResponse = await request(app)
      .delete(`/api/rooms/${roomB.code}/expenses/${roomBExpenseId}`)
      .set('X-Room-Token', roomA.guestRoomToken)
    expect(deleteResponse.status).toBe(403)
  })

  it('allows a member to delete an expense inside their own room', async () => {
    const response = await request(app)
      .delete(`/api/rooms/${roomB.code}/expenses/${roomBExpenseId}`)
      .set('X-Room-Token', roomB.guestRoomToken)
    expect(response.status).toBe(200)
    expect(responseData<{ deletedId: string }>(response).deletedId).toBe(roomBExpenseId)
  })

  it('forbids a non-host, non-creator, non-payer from deleting another member expense', async () => {
    const createdResponse = await request(app)
      .post(`/api/rooms/${roomA.code}/expenses`)
      .set('X-Room-Token', roomA.hostRoomToken)
      .send(expenseBody(roomA, randomUUID(), 400, 200))
    expect(createdResponse.status).toBe(201)
    const created = responseData<{ expense: VersionedExpense }>(createdResponse).expense
    expect(created.createdByParticipantId).toBe(roomA.hostParticipant.id)

    const forbiddenDelete = await request(app)
      .delete(`/api/rooms/${roomA.code}/expenses/${created.id}`)
      .set('X-Room-Token', roomA.guestRoomToken)
    expect(forbiddenDelete.status).toBe(403)
  })

  it('rejects splits that do not conserve the expense amount', async () => {
    const body = expenseBody(roomA, randomUUID(), 500, 225)
    body.splits[0] = { participantId: roomA.hostParticipant.id, owedAmount: 225 }
    body.splits[1] = { participantId: roomA.guestParticipant.id, owedAmount: 225 }
    const response = await request(app)
      .post(`/api/rooms/${roomA.code}/expenses`)
      .set('X-Room-Token', roomA.guestRoomToken)
      .send(body)
    expect(response.status).toBe(400)
  })

  it('prevents case-insensitive duplicate display names', async () => {
    const response = await request(app)
      .post(`/api/rooms/${roomA.code}/participants`)
      .send({ displayName: roomA.hostParticipant.displayName.toLowerCase() })
    expect(response.status).toBe(409)
  })

  it('records chat notes using the token participant, not a supplied author id', async () => {
    const response = await request(app)
      .post(`/api/rooms/${roomA.code}/notes`)
      .set('X-Room-Token', roomA.guestRoomToken)
      .send({ text: 'QA note', authorId: roomA.hostParticipant.id })
    expect(response.status).toBe(201)
    const note = responseData<{ authorId: string; text: string }>(response)
    expect(note.authorId).toBe(roomA.guestParticipant.id)
    expect(note.text).toBe('QA note')
  })

  it('deduplicates repeated clientUuid requests without storing another row', async () => {
    const clientUuid = randomUUID()
    const body = expenseBody(roomA, clientUuid, 500, 250)
    const responses = await Promise.all([
      request(app)
        .post(`/api/rooms/${roomA.code}/expenses`)
        .set('X-Room-Token', roomA.guestRoomToken)
        .send(body),
      request(app)
        .post(`/api/rooms/${roomA.code}/expenses`)
        .set('X-Room-Token', roomA.guestRoomToken)
        .send(body),
    ])

    expect(responses.map(({ status }) => status).sort()).toEqual([200, 201])
    const createdResponse = responses.find(({ status }) => status === 201)
    const retryResponse = responses.find(({ status }) => status === 200)
    if (!createdResponse || !retryResponse) {
      throw new Error('Concurrent idempotent requests did not produce both creation and replay responses.')
    }
    const firstExpense = responseData<{ expense: VersionedExpense }>(createdResponse).expense
    const retriedExpense = responseData<{ expense: VersionedExpense; deduplicated: boolean }>(retryResponse)
    expect(retriedExpense.deduplicated).toBe(true)
    expect(retriedExpense.expense.id).toBe(firstExpense.id)

    const roomResponse = await request(app)
      .get(`/api/rooms/${roomA.code}`)
      .set('X-Room-Token', roomA.guestRoomToken)
    const roomData = responseData<{ expenses: Expense[] }>(roomResponse)
    expect(roomData.expenses.filter((expense) => expense.clientUuid === clientUuid)).toHaveLength(1)
  })

  it('allows a non-creator to toggle only their equal-split share with versioning', async () => {
    const body = {
      ...expenseBody(roomA, randomUUID(), 500, 250),
      splitMode: 'equal' as const,
    }
    const createdResponse = await request(app)
      .post(`/api/rooms/${roomA.code}/expenses`)
      .set('X-Room-Token', roomA.hostRoomToken)
      .send(body)
    expect(createdResponse.status).toBe(201)
    const created = responseData<{ expense: VersionedExpense }>(createdResponse).expense

    const excludedResponse = await request(app)
      .post(`/api/rooms/${roomA.code}/expenses/${created.id}/toggle-self`)
      .set('X-Room-Token', roomA.guestRoomToken)
      .send({ expectedVersion: created.version })
    expect(excludedResponse.status).toBe(200)
    const excluded = responseData<VersionedExpense>(excludedResponse)
    expect(excluded.version).toBe(created.version + 1)
    expect(excluded.splits).toEqual([
      { participantId: roomA.hostParticipant.id, owedAmount: 500 },
    ])

    const includedResponse = await request(app)
      .post(`/api/rooms/${roomA.code}/expenses/${created.id}/toggle-self`)
      .set('X-Room-Token', roomA.guestRoomToken)
      .send({ expectedVersion: excluded.version })
    expect(includedResponse.status).toBe(200)
    const included = responseData<VersionedExpense>(includedResponse)
    expect(included.version).toBe(excluded.version + 1)
    expect(included.splits.reduce((sum, split) => sum + split.owedAmount, 0)).toBe(500)
    expect(included.splits.map(({ participantId }) => participantId)).toContain(roomA.guestParticipant.id)
  })

  it('returns deleted expense IDs in incremental room sync', async () => {
    const since = new Date(Date.now() - 5000).toISOString()
    const createdResponse = await request(app)
      .post(`/api/rooms/${roomA.code}/expenses`)
      .set('X-Room-Token', roomA.guestRoomToken)
      .send(expenseBody(roomA, randomUUID(), 100, 50))
    expect(createdResponse.status).toBe(201)
    const created = responseData<{ expense: VersionedExpense }>(createdResponse).expense

    const deleted = await request(app)
      .delete(`/api/rooms/${roomA.code}/expenses/${created.id}`)
      .set('X-Room-Token', roomA.guestRoomToken)
    expect(deleted.status).toBe(200)

    const delta = await request(app)
      .get(`/api/rooms/${roomA.code}`)
      .set('X-Room-Token', roomA.guestRoomToken)
      .query({ since })
    expect(delta.status).toBe(200)
    const data = responseData<{ expenses: Expense[]; deletedExpenseIds: string[] }>(delta)
    expect(data.expenses.some(({ id }) => id === created.id)).toBe(false)
    expect(data.deletedExpenseIds).toContain(created.id)
  })

  it('returns a clean 400 response for malformed JSON', async () => {
    const response = await request(app)
      .post('/api/rooms')
      .set('Content-Type', 'application/json')
      .send('{')
    expect(response.status).toBe(400)
    expect(response.body).toEqual({
      success: false,
      code: 'INVALID_JSON',
      error: 'Malformed JSON request body',
    })
  })

  it('increments expense versions and rejects stale edits', async () => {
    const createResponse = await request(app)
      .post(`/api/rooms/${roomA.code}/expenses`)
      .set('X-Room-Token', roomA.guestRoomToken)
      .send(expenseBody(roomA, randomUUID(), 600, 300))
    expect(createResponse.status).toBe(201)
    const created = responseData<{ expense: VersionedExpense }>(createResponse).expense

    const currentEdit = await request(app)
      .patch(`/api/rooms/${roomA.code}/expenses/${created.id}`)
      .set('X-Room-Token', roomA.guestRoomToken)
      .send({
        expectedVersion: created.version,
        amount: 800,
        splits: [
          { participantId: roomA.hostParticipant.id, owedAmount: 400 },
          { participantId: roomA.guestParticipant.id, owedAmount: 400 },
        ],
      })
    expect(currentEdit.status).toBe(200)
    expect(responseData<VersionedExpense>(currentEdit).version).toBe(created.version + 1)

    const staleEdit = await request(app)
      .patch(`/api/rooms/${roomA.code}/expenses/${created.id}`)
      .set('X-Room-Token', roomA.guestRoomToken)
      .send({
        expectedVersion: created.version,
        amount: 1000,
        splits: [
          { participantId: roomA.hostParticipant.id, owedAmount: 500 },
          { participantId: roomA.guestParticipant.id, owedAmount: 500 },
        ],
      })
    expect(staleEdit.status).toBe(409)
  })

  it('rejects non-host room locks, then allows the owner to lock', async () => {
    const guestResponse = await request(app)
      .patch(`/api/rooms/${roomA.code}/settings`)
      .set('Authorization', `Bearer ${roomA.guestRoomToken}`)
      .send({ status: 'LOCKED' })
    expect(guestResponse.status).toBe(401)

    const hostResponse = await request(app)
      .patch(`/api/rooms/${roomA.code}/settings`)
      .set('Authorization', `Bearer ${hostToken}`)
      .send({ status: 'LOCKED' })
    expect(hostResponse.status).toBe(200)
    expect(responseData<Room>(hostResponse).status).toBe('LOCKED')
  })

  it('rejects new expenses and members in locked rooms but allows settlement transfers', async () => {
    const regularExpense = await request(app)
      .post(`/api/rooms/${roomA.code}/expenses`)
      .set('X-Room-Token', roomA.guestRoomToken)
      .send(expenseBody(roomA, randomUUID(), 100, 50))
    expect(regularExpense.status).toBe(403)

    const transfer = await request(app)
      .post(`/api/rooms/${roomA.code}/expenses`)
      .set('X-Room-Token', roomA.guestRoomToken)
      .send({
        clientUuid: randomUUID(),
        type: 'transfer',
        splitMode: 'exact',
        paidById: roomA.hostParticipant.id,
        amount: 50,
        description: 'Settlement payment',
        rawMessage: 'Marked settled',
        splits: [{ participantId: roomA.guestParticipant.id, owedAmount: 50 }],
      })
    expect(transfer.status).toBe(201)
    const savedTransfer = responseData<{ expense: VersionedExpense }>(transfer).expense

    const lockedJoin = await request(app)
      .post(`/api/rooms/${roomA.code}/participants`)
      .send({ displayName: `Late guest ${randomUUID().slice(0, 8)}` })
    expect(lockedJoin.status).toBe(403)

    const undo = await request(app)
      .delete(`/api/rooms/${roomA.code}/expenses/${savedTransfer.id}`)
      .set('X-Room-Token', roomA.guestRoomToken)
    expect(undo.status).toBe(200)
  })
})
