import type {
  ChatNote,
  Expense,
  ExpenseSplit,
  ExpenseType,
  SplitMode,
} from '@shared/types'
import type { PoolClient } from 'pg'
import { query } from '../db/pool'
import { AppError } from '../utils/errors'

interface ExpenseRow {
  id: string
  client_uuid: string
  room_id: string
  type: ExpenseType
  split_mode: SplitMode
  paid_by_id: string
  created_by_participant_id: string | null
  amount: string | number
  description: string
  raw_message: string
  version: number
  edited_at: Date | string | null
  edited_by_name: string | null
  previous_amount: string | number | null
  created_at: Date | string
  updated_at: Date | string
  deleted_at: Date | string | null
  splits: unknown
}

export interface NewExpenseInput {
  clientUuid: string
  roomId: string
  type: ExpenseType
  splitMode: SplitMode
  paidById: string
  createdByParticipantId: string
  amount: number
  description: string
  rawMessage: string
}

export interface ExpenseVersion {
  version: number
}

export type VersionedExpense = Expense & ExpenseVersion & { deletedAt?: string }

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function mapSplits(value: unknown): ExpenseSplit[] {
  if (!Array.isArray(value)) {
    throw new AppError(500, 'INVALID_EXPENSE_SPLITS', 'Saved expense split data is invalid.')
  }
  return value.map((split: unknown) => {
    if (typeof split !== 'object'
      || split === null
      || !('participantId' in split)
      || !('owedAmount' in split)
      || typeof split.participantId !== 'string') {
      throw new AppError(500, 'INVALID_EXPENSE_SPLITS', 'Saved expense split data is invalid.')
    }
    const owedAmount = Number(split.owedAmount)
    if (!Number.isFinite(owedAmount)) {
      throw new AppError(500, 'INVALID_EXPENSE_SPLITS', 'Saved expense split amount is invalid.')
    }
    return { participantId: split.participantId, owedAmount }
  })
}

function mapExpense(row: ExpenseRow): VersionedExpense {
  return {
    id: row.id,
    clientUuid: row.client_uuid,
    roomId: row.room_id,
    type: row.type,
    splitMode: row.split_mode,
    paidById: row.paid_by_id,
    ...(row.created_by_participant_id
      ? { createdByParticipantId: row.created_by_participant_id }
      : {}),
    amount: Number(row.amount),
    description: row.description,
    rawMessage: row.raw_message,
    syncStatus: 'synced',
    createdAt: toIsoString(row.created_at),
    splits: mapSplits(row.splits),
    ...(row.edited_at ? { editedAt: toIsoString(row.edited_at) } : {}),
    ...(row.edited_by_name ? { editedByName: row.edited_by_name } : {}),
    ...(row.previous_amount !== null
      ? { previousAmount: Number(row.previous_amount) }
      : {}),
    version: row.version,
    ...(row.deleted_at ? { deletedAt: toIsoString(row.deleted_at) } : {}),
  }
}

const expenseSelection = `SELECT
  e.id, e.client_uuid, e.room_id, e.type, e.split_mode, e.paid_by_id,
  e.created_by_participant_id,
  e.amount, e.description, e.raw_message, e.version, e.edited_at,
  e.edited_by_name, e.previous_amount, e.created_at, e.updated_at, e.deleted_at,
  COALESCE((
    SELECT json_agg(json_build_object(
      'participantId', s.participant_id,
      'owedAmount', s.owed_amount
    ) ORDER BY s.participant_id)
    FROM expense_splits s
    WHERE s.expense_id = e.id
  ), '[]'::json) AS splits
  FROM expenses e`

export async function findExpenseByClientUuid(
  client: PoolClient,
  roomId: string,
  clientUuid: string,
): Promise<VersionedExpense | null> {
  const result = await client.query<ExpenseRow>(
    `${expenseSelection}
     WHERE e.room_id = $1 AND e.client_uuid = $2 AND e.deleted_at IS NULL`,
    [roomId, clientUuid],
  )
  const row = result.rows[0]
  return row ? mapExpense(row) : null
}

export async function findExpenseById(
  client: PoolClient,
  roomId: string,
  expenseId: string,
  forUpdate = false,
  includeDeleted = false,
): Promise<VersionedExpense | null> {
  const deletedFilter = includeDeleted ? '' : 'AND e.deleted_at IS NULL'
  const result = forUpdate
    ? await client.query<ExpenseRow>(
      `${expenseSelection}
       WHERE e.id = $1 AND e.room_id = $2 ${deletedFilter}
       FOR UPDATE OF e`,
      [expenseId, roomId],
    )
    : await client.query<ExpenseRow>(
      `${expenseSelection}
       WHERE e.id = $1 AND e.room_id = $2 ${deletedFilter}`,
      [expenseId, roomId],
    )
  const row = result.rows[0]
  return row ? mapExpense(row) : null
}

export async function insertExpense(
  client: PoolClient,
  input: NewExpenseInput,
): Promise<string | null> {
  const result = await client.query<{ id: string }>(
    `INSERT INTO expenses (
      client_uuid, room_id, type, split_mode, paid_by_id, created_by_participant_id, amount,
      description, raw_message
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    ON CONFLICT (room_id, client_uuid) DO NOTHING
    RETURNING id`,
    [
      input.clientUuid,
      input.roomId,
      input.type,
      input.splitMode,
      input.paidById,
      input.createdByParticipantId,
      input.amount,
      input.description,
      input.rawMessage,
    ],
  )
  return result.rows[0]?.id ?? null
}

export async function insertExpenseSplits(
  client: PoolClient,
  expenseId: string,
  splits: ExpenseSplit[],
): Promise<void> {
  for (const split of splits) {
    await client.query(
      `INSERT INTO expense_splits (expense_id, participant_id, owed_amount)
       VALUES ($1, $2, $3)`,
      [expenseId, split.participantId, split.owedAmount],
    )
  }
}

export async function updateExpense(
  client: PoolClient,
  input: {
    expenseId: string
    roomId: string
    expectedVersion: number
    amount: number
    editedByName: string
    description: string | null
    splitMode: SplitMode | null
  },
): Promise<{ id: string } | null> {
  const result = await client.query<{ id: string }>(
    `UPDATE expenses
     SET amount = $4,
         previous_amount = amount,
         edited_at = NOW(),
         updated_at = NOW(),
         edited_by_name = $5,
         description = COALESCE($6, description),
         split_mode = COALESCE($7, split_mode),
         version = version + 1
     WHERE id = $1 AND room_id = $2 AND version = $3 AND deleted_at IS NULL
     RETURNING id`,
    [
      input.expenseId,
      input.roomId,
      input.expectedVersion,
      input.amount,
      input.editedByName,
      input.description,
      input.splitMode,
    ],
  )
  return result.rows[0] ?? null
}

export async function updateExpenseSplitVersion(
  client: PoolClient,
  input: {
    expenseId: string
    roomId: string
    expectedVersion: number
    editedByName: string
  },
): Promise<{ id: string } | null> {
  const result = await client.query<{ id: string }>(
    `UPDATE expenses
     SET updated_at = NOW(),
         edited_at = NOW(),
         edited_by_name = $4,
         version = version + 1
     WHERE id = $1 AND room_id = $2 AND version = $3 AND deleted_at IS NULL
     RETURNING id`,
    [
      input.expenseId,
      input.roomId,
      input.expectedVersion,
      input.editedByName,
    ],
  )
  return result.rows[0] ?? null
}

export async function replaceExpenseSplits(
  client: PoolClient,
  roomId: string,
  expenseId: string,
  splits: ExpenseSplit[],
): Promise<void> {
  await client.query(
    `DELETE FROM expense_splits AS s
     USING expenses AS e
     WHERE s.expense_id = $1
       AND e.id = $1
       AND e.room_id = $2`,
    [expenseId, roomId],
  )
  await insertExpenseSplits(client, expenseId, splits)
}

export async function deleteExpense(
  client: PoolClient,
  roomId: string,
  expenseId: string,
): Promise<boolean> {
  const result = await client.query<{ id: string }>(
    `UPDATE expenses
     SET deleted_at = NOW(),
         updated_at = NOW(),
         version = version + 1
     WHERE id = $1 AND room_id = $2 AND deleted_at IS NULL
     RETURNING id`,
    [expenseId, roomId],
  )
  return result.rows.length > 0
}

export async function listDeletedRoomExpenseIds(
  roomId: string,
  since?: string,
): Promise<string[]> {
  const result = await query<{ id: string }>(
    `SELECT id
     FROM expenses
     WHERE room_id = $1
       AND deleted_at IS NOT NULL
       AND ($2::timestamptz IS NULL OR deleted_at > $2::timestamptz)
     ORDER BY deleted_at ASC`,
    [roomId, since ?? null],
  )
  return result.rows.map(({ id }) => id)
}

export async function insertChatNote(
  client: PoolClient,
  input: { roomId: string; authorId: string; clientUuid: string; text: string },
): Promise<{
  note: {
    id: string
    roomId: string
    authorId: string
    text: string
    createdAt: string
  }
  inserted: boolean
}> {
  type NoteRow = {
    id: string
    room_id: string
    author_id: string
    text: string
    created_at: Date | string
  }
  const result = await client.query<NoteRow>(
    `INSERT INTO chat_notes (room_id, author_id, client_uuid, text)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (room_id, client_uuid) WHERE client_uuid IS NOT NULL DO NOTHING
     RETURNING id, room_id, author_id, text, created_at`,
    [input.roomId, input.authorId, input.clientUuid, input.text],
  )
  const inserted = result.rows[0]
  const row = inserted ?? (await client.query<NoteRow>(
    `SELECT id, room_id, author_id, text, created_at
     FROM chat_notes
     WHERE room_id = $1 AND client_uuid = $2`,
    [input.roomId, input.clientUuid],
  )).rows[0]
  if (!row) {
    throw new AppError(500, 'CHAT_NOTE_INSERT_FAILED', 'The chat note could not be saved.')
  }
  return {
    note: {
      id: row.id,
      roomId: row.room_id,
      authorId: row.author_id,
      text: row.text,
      createdAt: toIsoString(row.created_at),
    },
    inserted: inserted !== undefined,
  }
}

export async function listRoomExpenses(
  roomId: string,
  since?: string,
): Promise<VersionedExpense[]> {
  const result = await query<ExpenseRow>(
    `${expenseSelection}
     WHERE e.room_id = $1
       AND e.deleted_at IS NULL
       AND (
         $2::timestamptz IS NULL
         OR e.updated_at > $2::timestamptz
       )
     ORDER BY e.created_at ASC`,
    [roomId, since ?? null],
  )
  return result.rows.map(mapExpense)
}

export async function listRoomNotes(roomId: string, since?: string): Promise<ChatNote[]> {
  const result = await query<{
    id: string
    room_id: string
    author_id: string
    text: string
    created_at: Date | string
  }>(
    `SELECT id, room_id, author_id, text, created_at
     FROM chat_notes
     WHERE room_id = $1
       AND ($2::timestamptz IS NULL OR created_at >= $2::timestamptz)
     ORDER BY created_at ASC`,
    [roomId, since ?? null],
  )
  return result.rows.map((row) => ({
    id: row.id,
    roomId: row.room_id,
    authorId: row.author_id,
    text: row.text,
    createdAt: toIsoString(row.created_at),
  }))
}
