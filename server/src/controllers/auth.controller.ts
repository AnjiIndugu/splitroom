import type { RequestHandler } from 'express'
import { getValidated } from '../middleware/validate'
import { getHostProfileWithRooms, loginHost, registerHost, type LoginHostInput, type RegisterHostInput } from '../services/auth.service'
import { AppError, sendSuccess } from '../utils/errors'

export const register: RequestHandler = async (_req, res) => {
  const { body } = getValidated<{ body: RegisterHostInput }>(res)
  sendSuccess(res, await registerHost(body), 201)
}

export const login: RequestHandler = async (_req, res) => {
  const { body } = getValidated<{ body: LoginHostInput }>(res)
  sendSuccess(res, await loginHost(body))
}

export const me: RequestHandler = async (req, res) => {
  if (!req.hostAuth) {
    throw new AppError(401, 'HOST_AUTH_REQUIRED', 'Host authentication is required.')
  }
  sendSuccess(res, await getHostProfileWithRooms(req.hostAuth.hostId))
}
