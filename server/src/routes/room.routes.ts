import { Router } from 'express'
import { z } from 'zod'
import { createNote } from '../controllers/expense.controller'
import {
  addParticipant,
  claimParticipant,
  create,
  getByCode,
  getPreview,
  getSettlement,
  resetParticipantClaim,
  updateSettings,
} from '../controllers/room.controller'
import {
  requireHostAuth,
  optionalHostAuth,
  optionalRoomAuth,
  requireRoomMember,
} from '../middleware/auth'
import { apiMutationLimiter, roomLookupLimiter, roomReadLimiter } from '../middleware/rateLimit'
import { validate } from '../middleware/validate'
import { expenseRouter } from './expense.routes'

const router = Router()

const roomCodeParams = z.object({
  code: z.string().trim().transform((code) => code.toUpperCase()).pipe(z.string().regex(/^[A-Z0-9]{6}$/)),
})

const createRoomSchema = z.object({
  title: z.string().trim().min(1).max(120),
  displayName: z.string().trim().min(1).max(80).optional(),
  initialFriends: z.preprocess(
    (value) => typeof value === 'string'
      ? value.split(',').map((name) => name.trim()).filter(Boolean)
      : value,
    z.array(z.string().trim().min(1).max(80)).max(25),
  ).optional(),
})

const sinceQuery = z.object({
  since: z.string().datetime({ offset: true }).optional(),
})

const joinBody = z.object({
  displayName: z.string().trim().min(1).max(80),
  isGhost: z.boolean().optional(),
})

const noteBody = z.object({
  text: z.string().trim().min(1).max(2000),
  clientUuid: z.string().uuid().optional(),
})

const claimParams = roomCodeParams.extend({
  participantId: z.string().uuid(),
})

const settingsBody = z.object({
  status: z.enum(['ACTIVE', 'LOCKED', 'ARCHIVED']).optional(),
  allowNewJoins: z.boolean().optional(),
}).refine(
  (settings) => settings.status !== undefined || settings.allowNewJoins !== undefined,
  { message: 'At least one room setting must be provided.' },
)

router.post(
  '/',
  apiMutationLimiter,
  optionalHostAuth,
  validate({ body: createRoomSchema }),
  create,
)
router.get(
  '/:code/preview',
  roomLookupLimiter,
  validate({ params: roomCodeParams }),
  getPreview,
)
router.get(
  '/:code',
  validate({ params: roomCodeParams, query: sinceQuery }),
  requireRoomMember,
  roomReadLimiter,
  getByCode,
)
router.get(
  '/:code/settlement',
  validate({ params: roomCodeParams }),
  requireRoomMember,
  roomReadLimiter,
  getSettlement,
)
router.post(
  '/:code/notes',
  apiMutationLimiter,
  validate({ params: roomCodeParams, body: noteBody }),
  requireRoomMember,
  createNote,
)
router.post(
  '/:code/participants',
  roomLookupLimiter,
  apiMutationLimiter,
  validate({ params: roomCodeParams, body: joinBody }),
  optionalHostAuth,
  addParticipant,
)
router.post(
  '/:code/participants/:participantId/claim',
  roomLookupLimiter,
  apiMutationLimiter,
  validate({ params: claimParams }),
  claimParticipant,
)
router.post(
  '/:code/participants/:participantId/reset-claim',
  apiMutationLimiter,
  requireHostAuth,
  validate({ params: claimParams }),
  resetParticipantClaim,
)
router.patch(
  '/:code/settings',
  apiMutationLimiter,
  optionalHostAuth,
  optionalRoomAuth,
  validate({ params: roomCodeParams, body: settingsBody }),
  updateSettings,
)
router.use('/:code/expenses', expenseRouter)

export const roomRouter = router
