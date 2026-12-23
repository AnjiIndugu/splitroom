import type { Request, RequestHandler } from 'express'
import { findRoomByCode } from '../repositories/room.repository'
import { AppError } from '../utils/errors'
import { verifyHostToken, verifyRoomMemberToken } from '../utils/tokens'

function bearerToken(req: Request): string | null {
  const authorization = req.get('Authorization')
  if (!authorization) {
    return null
  }

  const parts = authorization.trim().split(/\s+/)
  const [scheme, token] = parts
  if (parts.length !== 2 || scheme?.toLowerCase() !== 'bearer' || !token) {
    throw new AppError(401, 'INVALID_AUTHORIZATION', 'A valid Bearer token is required.')
  }
  return token
}

export const requireHostAuth: RequestHandler = (req, _res, next) => {
  try {
    const token = bearerToken(req)
    if (!token) {
      throw new AppError(401, 'HOST_AUTH_REQUIRED', 'Host authentication is required.')
    }
    const claims = verifyHostToken(token)
    req.hostAuth = {
      hostId: claims.hostId,
      email: claims.email,
      name: claims.name,
    }
    next()
  } catch (error) {
    next(error)
  }
}

export const optionalHostAuth: RequestHandler = (req, _res, next) => {
  try {
    const token = bearerToken(req)
    if (token) {
      const claims = verifyHostToken(token)
      req.hostAuth = {
        hostId: claims.hostId,
        email: claims.email,
        name: claims.name,
      }
    }
    next()
  } catch (error) {
    next(error)
  }
}

export const requireRoomMember: RequestHandler = async (req, res, next) => {
  try {
    const token = req.get('X-Room-Token')?.trim() || bearerToken(req)
    if (!token) {
      throw new AppError(401, 'ROOM_AUTH_REQUIRED', 'Room membership is required.')
    }

    const roomCode = req.params.code
    if (typeof roomCode !== 'string') {
      throw new AppError(400, 'ROOM_CODE_REQUIRED', 'A room code is required.')
    }

    const room = await findRoomByCode(roomCode.toUpperCase())
    if (!room) {
      throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found.')
    }

    const claims = verifyRoomMemberToken(token)
    if (claims.roomId !== room.id) {
      throw new AppError(403, 'ROOM_TOKEN_SCOPE_MISMATCH', 'This token cannot access that room.')
    }

    const participant = room.participants.find(({ id }) => id === claims.participantId)
    if (!participant
      || participant.displayName !== claims.displayName
      || participant.isHost !== (claims.role === 'host')
      || !participant.isClaimed
      || participant.claimVersion !== claims.claimVersion) {
      throw new AppError(403, 'ROOM_MEMBER_INVALID', 'This room membership is no longer valid.')
    }

    req.roomAuth = {
      role: claims.role,
      roomId: claims.roomId,
      participantId: claims.participantId,
      displayName: claims.displayName,
      claimVersion: claims.claimVersion,
    }
    res.locals.targetRoom = room
    next()
  } catch (error) {
    next(error)
  }
}
