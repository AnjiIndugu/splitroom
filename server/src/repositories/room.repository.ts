import { randomBytes } from 'node:crypto'
import type { Participant, Room, RoomStatus } from '@shared/types'
import type { PoolClient } from 'pg'
import { query, withTransaction } from '../db/pool'
import { AppError } from '../utils/errors'

interface RoomRow {
  id: string
  host_id: string | null
  room_code: string
  title: string
  status: RoomStatus
  allow_new_joins: boolean
  created_at: Date | string
}

interface ParticipantRow {
  id: string
  room_id: string
  display_name: string
  is_host: boolean
  is_claimed: boolean
  claim_version: number
}

interface AuditLogRow {
  id: string
  room_id: string
  actor_participant_id: string | null
  actor_name: string
  action: string
  entity_id: string | null
  details: Record<string, unknown>
  created_at: Date | string
}

export interface RoomRecord extends Room {
  hostId: string | null
  allowNewJoins: boolean
  participants: RoomMemberRecord[]
}

export interface RoomMemberRecord extends Participant {
  claimVersion: number
}

export interface RoomAuditLog {
  id: string
  roomId: string
  actorParticipantId: string | null
  actorName: string
  action: string
  entityId: string | null
  details: Record<string, unknown>
  createdAt: string
}

export interface NewRoomInput {
  hostId: string | null
  roomCode: string
  title: string
}

export interface NewParticipantInput {
  roomId: string
  displayName: string
  isHost: boolean
  isClaimed: boolean
}

export interface NewAuditLogInput {
  roomId: string
  actorParticipantId: string | null
  actorName: string
  action: string
  entityId: string | null
  details: Record<string, string | number | boolean>
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function mapParticipant(row: ParticipantRow): RoomMemberRecord {
  return {
    id: row.id,
    roomId: row.room_id,
    displayName: row.display_name,
    isHost: row.is_host,
    isClaimed: row.is_claimed,
    claimVersion: row.claim_version,
  }
}

function mapRoom(row: RoomRow, participants: RoomMemberRecord[] = []): RoomRecord {
  return {
    id: row.id,
    roomCode: row.room_code,
    title: row.title,
    status: row.status,
    createdAt: toIsoString(row.created_at),
    participants,
    hostId: row.host_id,
    allowNewJoins: row.allow_new_joins,
  }
}

async function listParticipants(
  roomId: string,
  client?: PoolClient,
): Promise<RoomMemberRecord[]> {
  const result = client
    ? await client.query<ParticipantRow>(
      `SELECT id, room_id, display_name, is_host, is_claimed, claim_version
       FROM participants
       WHERE room_id = $1
       ORDER BY created_at ASC`,
      [roomId],
    )
    : await query<ParticipantRow>(
      `SELECT id, room_id, display_name, is_host, is_claimed, claim_version
       FROM participants
       WHERE room_id = $1
       ORDER BY created_at ASC`,
      [roomId],
    )
  return result.rows.map(mapParticipant)
}

function mapAuditLog(row: AuditLogRow): RoomAuditLog {
  return {
    id: row.id,
    roomId: row.room_id,
    actorParticipantId: row.actor_participant_id,
    actorName: row.actor_name,
    action: row.action,
    entityId: row.entity_id,
    details: row.details,
    createdAt: toIsoString(row.created_at),
  }
}

export async function generateUniqueRoomCode(): Promise<string> {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const roomCode = Array.from(randomBytes(6), (byte) => alphabet[byte % alphabet.length]).join('')
    const result = await query<{ found: number }>(
      'SELECT 1 AS found FROM rooms WHERE room_code = $1',
      [roomCode],
    )
    if (result.rows.length === 0) {
      return roomCode
    }
  }
  throw new AppError(503, 'ROOM_CODE_UNAVAILABLE', 'A unique room code could not be generated.')
}

export async function findRoomByCode(roomCode: string): Promise<RoomRecord | null> {
  const result = await query<RoomRow>(
    `SELECT id, host_id, room_code, title, status, allow_new_joins, created_at
     FROM rooms
     WHERE room_code = $1`,
    [roomCode],
  )
  const row = result.rows[0]
  if (!row) {
    return null
  }
  return mapRoom(row, await listParticipants(row.id))
}

export async function findRoomByCodeForUpdate(
  client: PoolClient,
  roomCode: string,
): Promise<RoomRecord | null> {
  const result = await client.query<RoomRow>(
    `SELECT id, host_id, room_code, title, status, allow_new_joins, created_at
     FROM rooms
     WHERE room_code = $1
     FOR UPDATE`,
    [roomCode],
  )
  const row = result.rows[0]
  if (!row) {
    return null
  }
  return mapRoom(row, await listParticipants(row.id, client))
}

export async function insertRoom(
  client: PoolClient,
  input: NewRoomInput,
): Promise<RoomRecord> {
  const result = await client.query<RoomRow>(
    `INSERT INTO rooms (host_id, room_code, title)
     VALUES ($1, $2, $3)
     RETURNING id, host_id, room_code, title, status, allow_new_joins, created_at`,
    [input.hostId, input.roomCode, input.title],
  )
  const row = result.rows[0]
  if (!row) {
    throw new Error('Room insert returned no record.')
  }
  return mapRoom(row)
}

export async function insertParticipant(
  client: PoolClient,
  input: NewParticipantInput,
): Promise<RoomMemberRecord> {
  const result = await client.query<ParticipantRow>(
    `INSERT INTO participants (room_id, display_name, is_host, is_claimed)
     VALUES ($1, $2, $3, $4)
     RETURNING id, room_id, display_name, is_host, is_claimed, claim_version`,
    [input.roomId, input.displayName, input.isHost, input.isClaimed],
  )
  const row = result.rows[0]
  if (!row) {
    throw new Error('Participant insert returned no record.')
  }
  return mapParticipant(row)
}

export async function findParticipantByDisplayName(
  client: PoolClient,
  roomId: string,
  displayName: string,
): Promise<Participant | null> {
  const result = await client.query<ParticipantRow>(
    `SELECT id, room_id, display_name, is_host, is_claimed, claim_version
     FROM participants
     WHERE room_id = $1 AND LOWER(display_name) = LOWER($2)
     LIMIT 1`,
    [roomId, displayName],
  )
  const row = result.rows[0]
  return row ? mapParticipant(row) : null
}

export async function findParticipantById(
  client: PoolClient,
  roomId: string,
  participantId: string,
): Promise<Participant | null> {
  const result = await client.query<ParticipantRow>(
    `SELECT id, room_id, display_name, is_host, is_claimed, claim_version
     FROM participants
     WHERE room_id = $1 AND id = $2`,
    [roomId, participantId],
  )
  const row = result.rows[0]
  return row ? mapParticipant(row) : null
}

export async function claimParticipant(
  client: PoolClient,
  participantId: string,
  roomId: string,
): Promise<RoomMemberRecord | null> {
  const result = await client.query<ParticipantRow>(
    `UPDATE participants
     SET is_claimed = TRUE,
         claim_version = claim_version + 1
     WHERE id = $1 AND room_id = $2 AND is_claimed = FALSE AND is_host = FALSE
     RETURNING id, room_id, display_name, is_host, is_claimed, claim_version`,
    [participantId, roomId],
  )
  const row = result.rows[0]
  return row ? mapParticipant(row) : null
}

export async function resetParticipantClaim(
  client: PoolClient,
  participantId: string,
  roomId: string,
): Promise<RoomMemberRecord | null> {
  const result = await client.query<ParticipantRow>(
    `UPDATE participants
     SET is_claimed = FALSE,
         claim_version = claim_version + 1
     WHERE id = $1 AND room_id = $2 AND is_claimed = TRUE AND is_host = FALSE
     RETURNING id, room_id, display_name, is_host, is_claimed, claim_version`,
    [participantId, roomId],
  )
  const row = result.rows[0]
  return row ? mapParticipant(row) : null
}

export async function findHostParticipant(
  client: PoolClient,
  roomId: string,
): Promise<Participant | null> {
  const result = await client.query<ParticipantRow>(
    `SELECT id, room_id, display_name, is_host, is_claimed, claim_version
     FROM participants
     WHERE room_id = $1 AND is_host = TRUE
     ORDER BY created_at ASC
     LIMIT 1`,
    [roomId],
  )
  const row = result.rows[0]
  return row ? mapParticipant(row) : null
}

export async function insertAuditLog(
  client: PoolClient,
  input: NewAuditLogInput,
): Promise<void> {
  await client.query(
    `INSERT INTO room_audit_logs (
      room_id, actor_participant_id, actor_name, action, entity_id, details
    ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      input.roomId,
      input.actorParticipantId,
      input.actorName,
      input.action,
      input.entityId,
      JSON.stringify(input.details),
    ],
  )
}

export async function updateRoomSettings(
  client: PoolClient,
  roomId: string,
  status: RoomStatus | null,
  allowNewJoins: boolean | null,
): Promise<RoomRecord> {
  const result = await client.query<RoomRow>(
    `UPDATE rooms
     SET status = COALESCE($2, status),
         allow_new_joins = COALESCE($3, allow_new_joins)
     WHERE id = $1
     RETURNING id, host_id, room_code, title, status, allow_new_joins, created_at`,
    [roomId, status, allowNewJoins],
  )
  const row = result.rows[0]
  if (!row) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found.')
  }
  return mapRoom(row, await listParticipants(row.id, client))
}

export async function listRoomAuditLogs(
  roomId: string,
  since?: string,
): Promise<RoomAuditLog[]> {
  const result = await query<AuditLogRow>(
    `SELECT id, room_id, actor_participant_id, actor_name, action, entity_id, details, created_at
     FROM room_audit_logs
     WHERE room_id = $1
       AND ($2::timestamptz IS NULL OR created_at >= $2::timestamptz)
     ORDER BY created_at ASC`,
    [roomId, since ?? null],
  )
  return result.rows.map(mapAuditLog)
}

export async function deleteRoomByCodeForHost(
  roomCode: string,
  hostId: string,
): Promise<boolean> {
  return withTransaction(async (client) => {
    const roomParams = [roomCode, hostId]
    await client.query(
      `DELETE FROM chat_notes
       WHERE room_id = (
         SELECT id FROM rooms WHERE room_code = $1 AND host_id = $2
       )`,
      roomParams,
    )
    await client.query(
      `DELETE FROM expense_splits
       WHERE expense_id IN (
         SELECT id FROM expenses
         WHERE room_id = (
           SELECT id FROM rooms WHERE room_code = $1 AND host_id = $2
         )
       )`,
      roomParams,
    )
    const result = await client.query<{ id: string }>(
      `DELETE FROM rooms
       WHERE room_code = $1 AND host_id = $2
       RETURNING id`,
      roomParams,
    )
    return result.rows.length > 0
  })
}
