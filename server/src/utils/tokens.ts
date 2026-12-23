import jwt from 'jsonwebtoken'
import { env } from '../config/env'
import { AppError } from './errors'

export interface HostTokenClaims {
  kind: 'host'
  hostId: string
  email: string
  name: string
}

export interface RoomMemberTokenClaims {
  kind: 'room_member'
  roomId: string
  participantId: string
  displayName: string
  role: 'host' | 'guest'
  claimVersion: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function verifyPayload(token: string): Record<string, unknown> {
  try {
    const payload: unknown = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ['HS256'],
    })
    if (!isRecord(payload)) {
      throw new AppError(401, 'INVALID_TOKEN', 'The provided token is invalid.')
    }
    return payload
  } catch (error) {
    if (error instanceof AppError) {
      throw error
    }
    throw new AppError(401, 'INVALID_TOKEN', 'The provided token is invalid.')
  }
}

export function signHostToken(
  claims: Omit<HostTokenClaims, 'kind'>,
): string {
  return jwt.sign(
    { kind: 'host', ...claims },
    env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '7d' },
  )
}

export function verifyHostToken(token: string): HostTokenClaims {
  const payload = verifyPayload(token)
  if (payload.kind !== 'host'
    || typeof payload.hostId !== 'string'
    || typeof payload.email !== 'string'
    || typeof payload.name !== 'string') {
    throw new AppError(401, 'INVALID_TOKEN', 'A host token is required.')
  }

  return {
    kind: 'host',
    hostId: payload.hostId,
    email: payload.email,
    name: payload.name,
  }
}

export function signRoomMemberToken(
  claims: Omit<RoomMemberTokenClaims, 'kind'>,
): string {
  return jwt.sign(
    { kind: 'room_member', ...claims },
    env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '30d' },
  )
}

export function verifyRoomMemberToken(token: string): RoomMemberTokenClaims {
  const payload = verifyPayload(token)
  const claimVersion = payload.claimVersion
  if (payload.kind !== 'room_member'
    || typeof payload.roomId !== 'string'
    || typeof payload.participantId !== 'string'
    || typeof payload.displayName !== 'string'
    || (payload.role !== 'host' && payload.role !== 'guest')
    || (claimVersion !== undefined
      && (typeof claimVersion !== 'number'
        || !Number.isSafeInteger(claimVersion)
        || claimVersion < 0))) {
    throw new AppError(401, 'INVALID_TOKEN', 'A room member token is required.')
  }

  return {
    kind: 'room_member',
    roomId: payload.roomId,
    participantId: payload.participantId,
    displayName: payload.displayName,
    role: payload.role,
    claimVersion: typeof claimVersion === 'number' ? claimVersion : 0,
  }
}
