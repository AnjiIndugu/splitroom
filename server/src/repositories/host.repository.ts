import type { RoomStatus } from '@shared/types'
import { query } from '../db/pool'

interface HostRow {
  id: string
  name: string
  email: string
  password_hash: string
  created_at: Date | string
}

interface OwnedRoomRow {
  id: string
  room_code: string
  title: string
  status: RoomStatus
  created_at: Date | string
  total_spend: string | number
  member_count: string | number
}

export interface HostRecord {
  id: string
  name: string
  email: string
  passwordHash: string
  createdAt: string
}

export interface OwnedRoomSummary {
  id: string
  roomCode: string
  title: string
  status: RoomStatus
  createdAt: string
  totalSpend: number
  memberCount: number
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function mapHost(row: HostRow): HostRecord {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    passwordHash: row.password_hash,
    createdAt: toIsoString(row.created_at),
  }
}

export async function findHostByEmail(email: string): Promise<HostRecord | null> {
  const result = await query<HostRow>(
    `SELECT id, name, email, password_hash, created_at
     FROM hosts
     WHERE email = $1`,
    [email],
  )
  const row = result.rows[0]
  return row ? mapHost(row) : null
}

export async function findHostById(hostId: string): Promise<HostRecord | null> {
  const result = await query<HostRow>(
    `SELECT id, name, email, password_hash, created_at
     FROM hosts
     WHERE id = $1`,
    [hostId],
  )
  const row = result.rows[0]
  return row ? mapHost(row) : null
}

export async function createHost(input: {
  name: string
  email: string
  passwordHash: string
}): Promise<HostRecord> {
  const result = await query<HostRow>(
    `INSERT INTO hosts (name, email, password_hash)
     VALUES ($1, $2, $3)
     RETURNING id, name, email, password_hash, created_at`,
    [input.name, input.email, input.passwordHash],
  )
  const row = result.rows[0]
  if (!row) {
    throw new Error('Host insert returned no record.')
  }
  return mapHost(row)
}

export async function listOwnedRoomsWithStats(
  hostId: string,
): Promise<OwnedRoomSummary[]> {
  const result = await query<OwnedRoomRow>(
    `SELECT
       r.id,
       r.room_code,
       r.title,
       r.status,
       r.created_at,
       (
         SELECT COALESCE(SUM(e.amount), 0)
         FROM expenses e
         WHERE e.room_id = r.id
           AND e.type = 'expense'
           AND e.deleted_at IS NULL
       ) AS total_spend,
       (
         SELECT COUNT(*)
         FROM participants p
         WHERE p.room_id = r.id
       ) AS member_count
     FROM rooms r
     WHERE r.host_id = $1
     ORDER BY r.created_at DESC`,
    [hostId],
  )

  return result.rows.map((row) => ({
    id: row.id,
    roomCode: row.room_code,
    title: row.title,
    status: row.status,
    createdAt: toIsoString(row.created_at),
    totalSpend: Number(row.total_spend),
    memberCount: Number(row.member_count),
  }))
}

export async function deleteHostByIdForCleanup(hostId: string): Promise<void> {
  await query(
    'DELETE FROM hosts WHERE id = $1',
    [hostId],
  )
}
