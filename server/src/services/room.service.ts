import type { Participant, Room, RoomStatus } from '@shared/types'
import { withTransaction } from '../db/pool'
import { AppError } from '../utils/errors'
import { signRoomMemberToken } from '../utils/tokens'
import {
  listDeletedRoomExpenseIds,
  listRoomExpenses,
  listRoomNotes,
} from '../repositories/expense.repository'
import {
  claimParticipant,
  findParticipantByDisplayName,
  findParticipantById,
  findRoomByCode,
  findRoomByCodeForUpdate,
  findHostParticipant,
  generateUniqueRoomCode,
  insertAuditLog,
  insertParticipant,
  insertRoom,
  listRoomAuditLogs,
  resetParticipantClaim,
  updateRoomSettings as persistRoomSettings,
  type RoomMemberRecord,
  type RoomRecord,
} from '../repositories/room.repository'

export interface CreateRoomInput {
  title: string
  displayName?: string
  initialFriends?: string[]
}

export interface AddParticipantInput {
  code: string
  displayName: string
  isGhost?: boolean
}

export interface ClaimParticipantInput {
  code: string
  participantId: string
}

export interface UpdateRoomSettingsInput {
  code: string
  status?: RoomStatus
  allowNewJoins?: boolean
}

interface RoomSettingsAuthorization {
  hostAuth?: { hostId: string; name: string }
  roomAuth?: {
    role: 'host' | 'guest'
    roomId: string
    participantId: string
    displayName: string
    claimVersion: number
  }
}

function publicParticipant(participant: RoomMemberRecord): Participant {
  const { claimVersion: _claimVersion, ...publicRecord } = participant
  return publicRecord
}

function publicRoom(room: RoomRecord): Room {
  return {
    id: room.id,
    hostId: room.hostId,
    roomCode: room.roomCode,
    title: room.title,
    status: room.status,
    allowNewJoins: room.allowNewJoins,
    createdAt: room.createdAt,
    participants: room.participants.map(publicParticipant),
  }
}

function uniqueNames(names: string[], hostName: string): string[] {
  const seen = new Set([hostName.trim().toLocaleLowerCase()])
  return names
    .map((name) => name.trim())
    .filter((name) => {
      const normalizedName = name.toLocaleLowerCase()
      if (!name || seen.has(normalizedName)) {
        return false
      }
      seen.add(normalizedName)
      return true
    })
}

export async function createRoom(
  input: CreateRoomInput,
  hostAuth?: { hostId: string; name: string },
): Promise<{ room: Room; currentParticipant: Participant; roomToken: string }> {
  const displayName = (hostAuth?.name ?? input.displayName)?.trim()
  if (!displayName) {
    throw new AppError(400, 'DISPLAY_NAME_REQUIRED', 'A display name is required to create a room.')
  }
  const roomCode = await generateUniqueRoomCode()
  const friends = uniqueNames(input.initialFriends ?? [], displayName)

  const created = await withTransaction(async (client) => {
    const roomRecord = await insertRoom(client, {
      hostId: hostAuth?.hostId ?? null,
      roomCode,
      title: input.title.trim(),
    })
    const currentParticipant = await insertParticipant(client, {
      roomId: roomRecord.id,
      displayName,
      isHost: true,
      isClaimed: true,
    })
    const participants = [currentParticipant]

    await insertAuditLog(client, {
      roomId: roomRecord.id,
      actorParticipantId: currentParticipant.id,
      actorName: currentParticipant.displayName,
      action: 'ROOM_CREATED',
      entityId: roomRecord.id,
      details: { roomCode, title: roomRecord.title },
    })

    for (const friendName of friends) {
      const participant = await insertParticipant(client, {
        roomId: roomRecord.id,
        displayName: friendName,
        isHost: false,
        isClaimed: false,
      })
      participants.push(participant)
      await insertAuditLog(client, {
        roomId: roomRecord.id,
        actorParticipantId: currentParticipant.id,
        actorName: currentParticipant.displayName,
        action: 'PARTICIPANT_ADDED',
        entityId: participant.id,
        details: { displayName: participant.displayName, isClaimed: false },
      })
    }

    return {
      room: publicRoom({ ...roomRecord, participants }),
      currentParticipant,
    }
  })

  return {
    room: created.room,
    currentParticipant: publicParticipant(created.currentParticipant),
    roomToken: signRoomMemberToken({
      roomId: created.room.id,
      participantId: created.currentParticipant.id,
      displayName: created.currentParticipant.displayName,
      role: 'host',
      claimVersion: created.currentParticipant.claimVersion,
    }),
  }
}

export async function getRoomDetails(input: {
  code: string
  since?: string
}): Promise<{
  room: Room
  expenses: Awaited<ReturnType<typeof listRoomExpenses>>
  deletedExpenseIds: string[]
  notes: Awaited<ReturnType<typeof listRoomNotes>>
  auditLogs: Awaited<ReturnType<typeof listRoomAuditLogs>>
  serverTime: string
}> {
  const room = await findRoomByCode(input.code)
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found.')
  }

  const serverTime = new Date().toISOString()
  const [expenses, deletedExpenseIds, notes, auditLogs] = await Promise.all([
    listRoomExpenses(room.id, input.since),
    listDeletedRoomExpenseIds(room.id, input.since),
    listRoomNotes(room.id, input.since),
    listRoomAuditLogs(room.id, input.since),
  ])
  return {
    room: publicRoom(room),
    expenses,
    deletedExpenseIds,
    notes,
    auditLogs,
    serverTime,
  }
}

export async function getRoomPreview(code: string): Promise<{
  roomCode: string
  title: string
  status: RoomStatus
  allowNewJoins: boolean
  participants: Array<Pick<Participant, 'id' | 'displayName' | 'isHost' | 'isClaimed'>>
}> {
  const room = await findRoomByCode(code)
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found.')
  }
  return {
    roomCode: room.roomCode,
    title: room.title,
    status: room.status,
    allowNewJoins: room.allowNewJoins,
    participants: room.participants.map(({ id, displayName, isHost, isClaimed }) => ({
      id,
      displayName,
      isHost,
      isClaimed,
    })),
  }
}

export async function addRoomParticipant(
  input: AddParticipantInput,
  hostAuth?: { hostId: string; name: string },
): Promise<{ participant: Participant; roomToken?: string }> {
  const displayName = input.displayName.trim()
  const participant = await withTransaction(async (client) => {
    const room = await findRoomByCodeForUpdate(client, input.code)
    if (!room) {
      throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found.')
    }
    if (room.status !== 'ACTIVE' || !room.allowNewJoins) {
      throw new AppError(403, 'ROOM_JOINING_DISABLED', 'This room is not accepting new members.')
    }
    if (input.isGhost && (!hostAuth || room.hostId !== hostAuth.hostId)) {
      throw new AppError(403, 'GHOST_MEMBER_FORBIDDEN', 'Only this room host can add an unclaimed member.')
    }
    if (await findParticipantByDisplayName(client, room.id, displayName)) {
      throw new AppError(409, 'DISPLAY_NAME_TAKEN', 'That display name is already in this room.')
    }

    const newParticipant = await insertParticipant(client, {
      roomId: room.id,
      displayName,
      isHost: false,
      isClaimed: !input.isGhost,
    })
    await insertAuditLog(client, {
      roomId: room.id,
      actorParticipantId: input.isGhost ? null : newParticipant.id,
      actorName: input.isGhost ? hostAuth?.name ?? newParticipant.displayName : newParticipant.displayName,
      action: input.isGhost ? 'PARTICIPANT_ADDED' : 'PARTICIPANT_JOINED',
      entityId: newParticipant.id,
      details: { displayName: newParticipant.displayName, isClaimed: !input.isGhost },
    })
    return { roomId: room.id, participant: newParticipant, isGhost: input.isGhost === true }
  })

  return {
    participant: publicParticipant(participant.participant),
    ...(!participant.isGhost ? {
      roomToken: signRoomMemberToken({
        roomId: participant.roomId,
        participantId: participant.participant.id,
        displayName: participant.participant.displayName,
        role: 'guest',
        claimVersion: participant.participant.claimVersion,
      }),
    } : {}),
  }
}

export async function claimRoomParticipant(
  input: ClaimParticipantInput,
): Promise<{ participant: Participant; roomToken: string }> {
  const claimed = await withTransaction(async (client) => {
    const room = await findRoomByCodeForUpdate(client, input.code)
    if (!room) {
      throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found.')
    }
    if (room.status !== 'ACTIVE' || !room.allowNewJoins) {
      throw new AppError(403, 'ROOM_JOINING_DISABLED', 'This room is not accepting new members.')
    }

    const participant = await claimParticipant(client, input.participantId, room.id)
    if (!participant) {
      const existing = await findParticipantById(client, room.id, input.participantId)
      if (!existing) {
        throw new AppError(404, 'PARTICIPANT_NOT_FOUND', 'Room member not found.')
      }
      throw new AppError(409, 'PARTICIPANT_ALREADY_CLAIMED', 'That member profile has already been claimed.')
    }

    await insertAuditLog(client, {
      roomId: room.id,
      actorParticipantId: participant.id,
      actorName: participant.displayName,
      action: 'PARTICIPANT_CLAIMED',
      entityId: participant.id,
      details: { displayName: participant.displayName },
    })
    return { roomId: room.id, participant }
  })

  return {
    participant: publicParticipant(claimed.participant),
    roomToken: signRoomMemberToken({
      roomId: claimed.roomId,
      participantId: claimed.participant.id,
      displayName: claimed.participant.displayName,
      role: 'guest',
      claimVersion: claimed.participant.claimVersion,
    }),
  }
}

export async function resetRoomParticipantClaim(
  input: ClaimParticipantInput,
  hostAuth: { hostId: string; name: string },
): Promise<{ participant: Participant }> {
  return withTransaction(async (client) => {
    const room = await findRoomByCodeForUpdate(client, input.code)
    if (!room) {
      throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found.')
    }
    if (room.hostId !== hostAuth.hostId) {
      throw new AppError(403, 'ROOM_CLAIM_RESET_FORBIDDEN', 'Only the room owner can reset a member claim.')
    }

    const existing = await findParticipantById(client, room.id, input.participantId)
    if (!existing) {
      throw new AppError(404, 'PARTICIPANT_NOT_FOUND', 'Room member not found.')
    }
    if (existing.isHost) {
      throw new AppError(403, 'HOST_CLAIM_RESET_FORBIDDEN', 'The host profile cannot be reset.')
    }

    const participant = await resetParticipantClaim(client, input.participantId, room.id)
    if (!participant) {
      throw new AppError(409, 'PARTICIPANT_NOT_CLAIMED', 'This member profile is already available.')
    }

    const hostParticipant = await findHostParticipant(client, room.id)
    await insertAuditLog(client, {
      roomId: room.id,
      actorParticipantId: hostParticipant?.id ?? null,
      actorName: hostAuth.name,
      action: 'PARTICIPANT_CLAIM_RESET',
      entityId: participant.id,
      details: { displayName: participant.displayName },
    })
    return { participant: publicParticipant(participant) }
  })
}

export async function updateRoomSettings(
  input: UpdateRoomSettingsInput,
  authorization: RoomSettingsAuthorization,
): Promise<Room> {
  if (!authorization.hostAuth && !authorization.roomAuth) {
    throw new AppError(401, 'HOST_AUTH_REQUIRED', 'Host authentication is required.')
  }

  return withTransaction(async (client) => {
    const room = await findRoomByCodeForUpdate(client, input.code)
    if (!room) {
      throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found.')
    }
   const hostParticipant = room.participants.find(({ isHost }) => isHost) ?? null
    const isAccountHost = Boolean(
      authorization.hostAuth?.hostId
      && room.hostId
      && authorization.hostAuth.hostId === room.hostId,
    )
    const isRoomTokenHost = authorization.roomAuth?.role === 'host'
      && authorization.roomAuth.roomId === room.id
      && hostParticipant !== null
      && hostParticipant.roomId === room.id
      && hostParticipant.id === authorization.roomAuth.participantId
      && hostParticipant.isHost
      && hostParticipant.isClaimed
      && hostParticipant.claimVersion === authorization.roomAuth.claimVersion
      && hostParticipant.displayName === authorization.roomAuth.displayName
    if (!isAccountHost && !isRoomTokenHost) {
      throw new AppError(403, 'ROOM_SETTINGS_FORBIDDEN', 'Only the room owner can change these settings.')
    }

    const updatedRoom = await persistRoomSettings(
      client,
      room.id,
      input.status ?? null,
      input.allowNewJoins ?? null,
    )
    const details: Record<string, string | boolean> = {}
    if (input.status !== undefined) {
      details.status = input.status
    }
    if (input.allowNewJoins !== undefined) {
      details.allowNewJoins = input.allowNewJoins
    }
    await insertAuditLog(client, {
      roomId: room.id,
      actorParticipantId: hostParticipant?.id ?? null,
      actorName: isAccountHost
        ? authorization.hostAuth?.name ?? hostParticipant?.displayName ?? 'Host'
        : hostParticipant?.displayName ?? 'Host',
      action: 'ROOM_SETTINGS_UPDATED',
      entityId: room.id,
      details,
    })
    return publicRoom(updatedRoom)
  })
}
