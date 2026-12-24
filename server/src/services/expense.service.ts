import type {
  Expense,
  ExpenseSplit,
  ExpenseType,
  SplitMode,
} from '@shared/types'
import { randomUUID } from 'node:crypto'
import { withTransaction } from '../db/pool'
import {
  deleteExpense as deleteExpenseRecord,
  findExpenseByClientUuid,
  findExpenseById,
  insertChatNote,
  insertExpense,
  insertExpenseSplits,
  replaceExpenseSplits,
  updateExpenseSplitVersion,
  updateExpense as updateExpenseRecord,
} from '../repositories/expense.repository'
import {
  findRoomByCodeForUpdate,
  insertAuditLog,
  type RoomRecord,
} from '../repositories/room.repository'
import { AppError } from '../utils/errors'

export interface CreateExpenseInput {
  clientUuid: string
  type: ExpenseType
  splitMode: SplitMode
  paidById: string
  amount: number
  description: string
  rawMessage: string
  splits: ExpenseSplit[]
}

export interface UpdateExpenseInput {
  expenseId: string
  code: string
  expectedVersion: number
  amount: number
  description?: string
  splitMode?: SplitMode
  splits: ExpenseSplit[]
}

export interface RoomMemberActor {
  role: 'host' | 'guest'
  participantId: string
  displayName: string
  claimVersion: number
}

export function assertValidSplits(
  amount: number,
  splits: ExpenseSplit[],
  validParticipantIds: readonly string[],
): void {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError(400, 'INVALID_EXPENSE_AMOUNT', 'Amount must be greater than zero.')
  }
  if (splits.length === 0) {
    throw new AppError(400, 'EMPTY_EXPENSE_SPLITS', 'At least one member must be included in the split.')
  }

  const validIds = new Set(validParticipantIds)
  const seenIds = new Set<string>()
  for (const split of splits) {
    if (!validIds.has(split.participantId)) {
      throw new AppError(400, 'INVALID_SPLIT_MEMBER', 'Every split member must belong to this room.')
    }
    if (seenIds.has(split.participantId)) {
      throw new AppError(400, 'DUPLICATE_SPLIT_MEMBER', 'A member can appear only once in the split.')
    }
    if (!Number.isFinite(split.owedAmount) || split.owedAmount <= 0) {
      throw new AppError(400, 'INVALID_SPLIT_AMOUNT', 'Each split amount must be greater than zero.')
    }
    seenIds.add(split.participantId)
  }

  const splitTotal = splits.reduce((total, split) => total + split.owedAmount, 0)
  if (Math.abs(Math.round(splitTotal * 100) - Math.round(amount * 100)) !== 0) {
    throw new AppError(400, 'SPLIT_TOTAL_MISMATCH', 'Split amounts must equal the expense amount to the paise.')
  }
}

function assertTransferShape(
  type: ExpenseType,
  splitMode: SplitMode,
  paidById: string,
  splits: ExpenseSplit[],
): void {
  if (type === 'transfer'
    && (splitMode !== 'exact'
      || splits.length !== 1
      || splits[0]?.participantId === paidById)) {
    throw new AppError(400, 'INVALID_TRANSFER_SPLIT', 'A transfer must have one different recipient and an exact split.')
  }
}

function requireRoomMember(
  roomMember: RoomMemberActor | undefined,
): RoomMemberActor {
  if (!roomMember) {
    throw new AppError(401, 'ROOM_AUTH_REQUIRED', 'Room membership is required.')
  }
  return roomMember
}

function assertCurrentRoomMember(room: RoomRecord, actor: RoomMemberActor): void {
  const participant = room.participants.find(({ id }) => id === actor.participantId)
  if (!participant
    || !participant.isClaimed
    || participant.displayName !== actor.displayName
    || participant.isHost !== (actor.role === 'host')
    || participant.claimVersion !== actor.claimVersion) {
    throw new AppError(403, 'ROOM_MEMBER_INVALID', 'This room membership is no longer valid.')
  }
}

function assertExpenseMutationAllowed(
  expense: Expense,
  actor: RoomMemberActor,
): void {
  if (actor.role !== 'host'
    && expense.createdByParticipantId !== actor.participantId
    && expense.paidById !== actor.participantId) {
    throw new AppError(403, 'EXPENSE_MUTATION_FORBIDDEN', 'Only the host, creator, or payer can edit this expense.')
  }
}

function toCents(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100)
}

export async function createRoomExpense(
  code: string,
  input: CreateExpenseInput,
  actor: RoomMemberActor | undefined,
): Promise<{ expense: Expense & { version: number }; deduplicated: boolean }> {
  const roomActor = requireRoomMember(actor)
  return withTransaction(async (client) => {
    const room = await findRoomByCodeForUpdate(client, code)
    if (!room) {
      throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found.')
    }
    assertCurrentRoomMember(room, roomActor)

    const existing = await findExpenseByClientUuid(client, room.id, input.clientUuid)
    if (existing) {
      return { expense: existing, deduplicated: true }
    }
    if (room.status !== 'ACTIVE' && input.type !== 'transfer') {
      throw new AppError(403, 'ROOM_LOCKED', 'Only transfers can be recorded after a room is locked.')
    }

    const validParticipantIds = room.participants.map(({ id }) => id)
    if (!validParticipantIds.includes(input.paidById)) {
      throw new AppError(400, 'INVALID_PAYER', 'The payer must be a member of this room.')
    }
    assertValidSplits(input.amount, input.splits, validParticipantIds)
    assertTransferShape(input.type, input.splitMode, input.paidById, input.splits)

    const expenseId = await insertExpense(client, {
      ...input,
      roomId: room.id,
      createdByParticipantId: roomActor.participantId,
    })
    if (!expenseId) {
      const concurrentDuplicate = await findExpenseByClientUuid(client, room.id, input.clientUuid)
      if (!concurrentDuplicate) {
        throw new AppError(409, 'EXPENSE_IDEMPOTENCY_CONFLICT', 'Expense could not be safely deduplicated.')
      }
      return { expense: concurrentDuplicate, deduplicated: true }
    }

    await insertExpenseSplits(client, expenseId, input.splits)
    const expense = await findExpenseById(client, room.id, expenseId)
    if (!expense) {
      throw new AppError(500, 'EXPENSE_INSERT_FAILED', 'The new expense could not be loaded.')
    }
    await insertAuditLog(client, {
      roomId: room.id,
      actorParticipantId: roomActor.participantId,
      actorName: roomActor.displayName,
      action: input.type === 'transfer' ? 'RECORD_SETTLEMENT' : 'CREATE_EXPENSE',
      entityId: expense.id,
      details: {
        clientUuid: expense.clientUuid,
        type: expense.type,
        amount: expense.amount,
        description: expense.description,
      },
    })
    return { expense, deduplicated: false }
  })
}

export async function editRoomExpense(
  input: UpdateExpenseInput,
  actor: RoomMemberActor | undefined,
): Promise<Expense & { version: number }> {
  const roomActor = requireRoomMember(actor)
  return withTransaction(async (client) => {
    const room = await findRoomByCodeForUpdate(client, input.code)
    if (!room) {
      throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found.')
    }
    assertCurrentRoomMember(room, roomActor)
    if (room.status !== 'ACTIVE') {
      throw new AppError(403, 'ROOM_LOCKED', 'Expenses cannot be edited in a locked room.')
    }

    const currentExpense = await findExpenseById(client, room.id, input.expenseId, true)
    if (!currentExpense) {
      throw new AppError(404, 'EXPENSE_NOT_FOUND', 'Expense not found in this room.')
    }
    assertExpenseMutationAllowed(currentExpense, roomActor)
    assertValidSplits(
      input.amount,
      input.splits,
      room.participants.map(({ id }) => id),
    )
    if (currentExpense.type === 'transfer') {
      assertTransferShape(
        currentExpense.type,
        input.splitMode ?? currentExpense.splitMode,
        currentExpense.paidById,
        input.splits,
      )
    }

    const updated = await updateExpenseRecord(client, {
      expenseId: currentExpense.id,
      roomId: room.id,
      expectedVersion: input.expectedVersion,
      amount: input.amount,
      editedByName: roomActor.displayName,
      description: input.description ?? null,
      splitMode: input.splitMode ?? null,
    })
    if (!updated) {
      throw new AppError(409, 'EXPENSE_VERSION_CONFLICT', 'This expense changed. Reload it before saving again.')
    }

    await replaceExpenseSplits(client, room.id, currentExpense.id, input.splits)
    const updatedExpense = await findExpenseById(client, room.id, currentExpense.id)
    if (!updatedExpense) {
      throw new AppError(500, 'EXPENSE_UPDATE_FAILED', 'The updated expense could not be loaded.')
    }
    await insertAuditLog(client, {
      roomId: room.id,
      actorParticipantId: roomActor.participantId,
      actorName: roomActor.displayName,
      action: 'EDIT_EXPENSE',
      entityId: updatedExpense.id,
      details: {
        expectedVersion: input.expectedVersion,
        version: updatedExpense.version,
        previousAmount: currentExpense.amount,
        amount: updatedExpense.amount,
      },
    })
    return updatedExpense
  })
}

export async function deleteRoomExpense(
  code: string,
  expenseId: string,
  actor: RoomMemberActor | undefined,
): Promise<{ deletedId: string }> {
  const roomActor = requireRoomMember(actor)
  return withTransaction(async (client) => {
    const room = await findRoomByCodeForUpdate(client, code)
    if (!room) {
      throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found.')
    }
    assertCurrentRoomMember(room, roomActor)
    const expense = await findExpenseById(client, room.id, expenseId, true, true)
    if (!expense) {
      throw new AppError(404, 'EXPENSE_NOT_FOUND', 'Expense not found in this room.')
    }
    assertExpenseMutationAllowed(expense, roomActor)
    if (expense.deletedAt) {
      return { deletedId: expense.id }
    }
    if (room.status !== 'ACTIVE' && expense.type !== 'transfer') {
      throw new AppError(403, 'ROOM_LOCKED', 'Only settlement transfers can be removed from a locked room.')
    }

    const deleted = await deleteExpenseRecord(client, room.id, expense.id)
    if (!deleted) {
      throw new AppError(404, 'EXPENSE_NOT_FOUND', 'Expense not found in this room.')
    }
    await insertAuditLog(client, {
      roomId: room.id,
      actorParticipantId: roomActor.participantId,
      actorName: roomActor.displayName,
      action: 'DELETE_EXPENSE',
      entityId: expense.id,
      details: {
        type: expense.type,
        amount: expense.amount,
        description: expense.description,
      },
    })
    return { deletedId: expense.id }
  })
}

export async function toggleRoomExpenseSelf(
  input: { code: string; expenseId: string; expectedVersion: number },
  actor: RoomMemberActor | undefined,
): Promise<Expense & { version: number }> {
  const roomActor = requireRoomMember(actor)
  return withTransaction(async (client) => {
    const room = await findRoomByCodeForUpdate(client, input.code)
    if (!room) {
      throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found.')
    }
    assertCurrentRoomMember(room, roomActor)
    if (room.status !== 'ACTIVE') {
      throw new AppError(403, 'ROOM_LOCKED', 'Expense splits cannot be changed in a locked room.')
    }

    const expense = await findExpenseById(client, room.id, input.expenseId, true)
    if (!expense) {
      throw new AppError(404, 'EXPENSE_NOT_FOUND', 'Expense not found in this room.')
    }
    if (expense.type !== 'expense' || expense.splitMode !== 'equal') {
      throw new AppError(400, 'SELF_TOGGLE_REQUIRES_EQUAL_SPLIT', 'Only equal-split expenses can change your inclusion.')
    }

    const included = expense.splits.some(({ participantId }) => participantId === roomActor.participantId)
    const participantIds = included
      ? expense.splits
        .filter(({ participantId }) => participantId !== roomActor.participantId)
        .map(({ participantId }) => participantId)
      : [...expense.splits.map(({ participantId }) => participantId), roomActor.participantId]
    if (participantIds.length === 0) {
      throw new AppError(400, 'EMPTY_EXPENSE_SPLITS', 'At least one member must remain in the split.')
    }

    const totalCents = toCents(expense.amount)
    if (totalCents < participantIds.length) {
      throw new AppError(400, 'SPLIT_BELOW_ONE_PAISE', 'The amount is too small to split among these members.')
    }
    const baseCents = Math.floor(totalCents / participantIds.length)
    const remainderCents = totalCents % participantIds.length
    const splits: ExpenseSplit[] = participantIds.map((participantId, index) => ({
      participantId,
      owedAmount: (baseCents + (index === 0 ? remainderCents : 0)) / 100,
    }))
    assertValidSplits(expense.amount, splits, room.participants.map(({ id }) => id))

    const updated = await updateExpenseSplitVersion(client, {
      expenseId: expense.id,
      roomId: room.id,
      expectedVersion: input.expectedVersion,
      editedByName: roomActor.displayName,
    })
    if (!updated) {
      throw new AppError(409, 'EXPENSE_VERSION_CONFLICT', 'This expense changed. Reload it before changing your split.')
    }
    await replaceExpenseSplits(client, room.id, expense.id, splits)
    const updatedExpense = await findExpenseById(client, room.id, expense.id)
    if (!updatedExpense) {
      throw new AppError(500, 'EXPENSE_UPDATE_FAILED', 'The updated expense could not be loaded.')
    }
    await insertAuditLog(client, {
      roomId: room.id,
      actorParticipantId: roomActor.participantId,
      actorName: roomActor.displayName,
      action: 'TOGGLE_SELF_SPLIT',
      entityId: updatedExpense.id,
      details: {
        participantId: roomActor.participantId,
        included: !included,
        version: updatedExpense.version,
      },
    })
    return updatedExpense
  })
}

export async function createRoomNote(
  code: string,
  text: string,
  actor: RoomMemberActor | undefined,
  clientUuid: string = randomUUID(),
): Promise<{
  id: string
  roomId: string
  authorId: string
  text: string
  createdAt: string
}> {
  const roomActor = requireRoomMember(actor)
  return withTransaction(async (client) => {
    const room = await findRoomByCodeForUpdate(client, code)
    if (!room) {
      throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found.')
    }
    assertCurrentRoomMember(room, roomActor)
    if (room.status !== 'ACTIVE') {
      throw new AppError(403, 'ROOM_LOCKED', 'Notes cannot be added to a locked room.')
    }
    const participant = room.participants.find(({ id }) => id === roomActor.participantId)
    if (!participant) {
      throw new AppError(403, 'ROOM_MEMBER_INVALID', 'This room membership is no longer valid.')
    }

    const result = await insertChatNote(client, {
      roomId: room.id,
      authorId: participant.id,
      clientUuid,
      text,
    })
    if (!result.inserted
      && (result.note.authorId !== participant.id || result.note.text !== text)) {
      throw new AppError(409, 'CHAT_NOTE_IDEMPOTENCY_CONFLICT', 'This note identifier was already used for a different message.')
    }
    if (result.inserted) {
      await insertAuditLog(client, {
        roomId: room.id,
        actorParticipantId: participant.id,
        actorName: participant.displayName,
        action: 'CREATE_NOTE',
        entityId: result.note.id,
        details: { noteId: result.note.id },
      })
    }
    return result.note
  })
}
