import type { RequestHandler } from 'express'
import {
  addRoomParticipant,
  claimRoomParticipant,
  createRoom,
  getRoomDetails,
  getRoomPreview,
  resetRoomParticipantClaim,
  updateRoomSettings,
  type AddParticipantInput,
  type ClaimParticipantInput,
  type CreateRoomInput,
  type UpdateRoomSettingsInput,
} from '../services/room.service'
import { getRoomSettlement } from '../services/settlement.service'
import { getValidated } from '../middleware/validate'
import { AppError, sendSuccess } from '../utils/errors'

export const create: RequestHandler = async (req, res) => {
  const { body } = getValidated<{ body: CreateRoomInput }>(res)
  const hostAuth = req.hostAuth
    ? { hostId: req.hostAuth.hostId, name: req.hostAuth.name }
    : undefined
  sendSuccess(res, await createRoom(body, hostAuth), 201)
}

export const getByCode: RequestHandler = async (_req, res) => {
  const { params, query } = getValidated<{
    params: { code: string }
    query: { since?: string }
  }>(res)
  sendSuccess(res, await getRoomDetails({ code: params.code, since: query.since }))
}

export const getPreview: RequestHandler = async (_req, res) => {
  const { params } = getValidated<{ params: { code: string } }>(res)
  sendSuccess(res, await getRoomPreview(params.code))
}

export const addParticipant: RequestHandler = async (req, res) => {
  const { params, body } = getValidated<{
    params: { code: string }
    body: Omit<AddParticipantInput, 'code'>
  }>(res)
  sendSuccess(
    res,
    await addRoomParticipant(
      { code: params.code, ...body },
      req.hostAuth ? { hostId: req.hostAuth.hostId, name: req.hostAuth.name } : undefined,
    ),
    201,
  )
}

export const claimParticipant: RequestHandler = async (_req, res) => {
  const { params } = getValidated<{ params: ClaimParticipantInput }>(res)
  sendSuccess(res, await claimRoomParticipant(params))
}

export const resetParticipantClaim: RequestHandler = async (req, res) => {
  const { params } = getValidated<{ params: ClaimParticipantInput }>(res)
  if (!req.hostAuth) {
    throw new AppError(401, 'HOST_AUTH_REQUIRED', 'Host authentication is required.')
  }
  sendSuccess(
    res,
    await resetRoomParticipantClaim(params, {
      hostId: req.hostAuth.hostId,
      name: req.hostAuth.name,
    }),
  )
}

export const updateSettings: RequestHandler = async (req, res) => {
  const { params, body } = getValidated<{
    params: Pick<UpdateRoomSettingsInput, 'code'>
    body: Omit<UpdateRoomSettingsInput, 'code'>
  }>(res)
  if (!req.hostAuth) {
    throw new AppError(401, 'HOST_AUTH_REQUIRED', 'Host authentication is required.')
  }
  sendSuccess(
    res,
    await updateRoomSettings(
      { code: params.code, ...body },
      { hostId: req.hostAuth.hostId, name: req.hostAuth.name },
    ),
  )
}

export const getSettlement: RequestHandler = async (_req, res) => {
  const { params } = getValidated<{ params: { code: string } }>(res)
  sendSuccess(res, await getRoomSettlement(params.code))
}
