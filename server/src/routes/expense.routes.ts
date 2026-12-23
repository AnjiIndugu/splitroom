import { Router } from 'express'
import { z } from 'zod'
import {
  createExpense,
  editExpense,
  removeExpense,
  toggleSelf,
} from '../controllers/expense.controller'
import { requireRoomMember } from '../middleware/auth'
import { apiMutationLimiter } from '../middleware/rateLimit'
import { validate } from '../middleware/validate'

const router = Router({ mergeParams: true })

const roomParams = z.object({
  code: z.string().trim().transform((code) => code.toUpperCase()).pipe(z.string().regex(/^[A-Z0-9]{6}$/)),
})

const expenseParams = roomParams.extend({
  expenseId: z.string().uuid(),
})

const expenseSplitSchema = z.object({
  participantId: z.string().uuid(),
  owedAmount: z.number().finite().positive(),
})

const createExpenseSchema = z.object({
  clientUuid: z.string().uuid(),
  type: z.enum(['expense', 'transfer']),
  splitMode: z.enum(['equal', 'exact']),
  paidById: z.string().uuid(),
  amount: z.number().finite().positive(),
  description: z.string().trim().min(1).max(200),
  rawMessage: z.string().max(2000),
  splits: z.array(expenseSplitSchema).min(1).max(100),
})

const updateExpenseSchema = z.object({
  expectedVersion: z.number().int().min(1),
  amount: z.number().finite().positive(),
  description: z.string().trim().min(1).max(200).optional(),
  splitMode: z.enum(['equal', 'exact']).optional(),
  splits: z.array(expenseSplitSchema).min(1).max(100),
})

const toggleSelfSchema = z.object({
  expectedVersion: z.number().int().min(1),
})

router.post(
  '/',
  apiMutationLimiter,
  validate({ params: roomParams, body: createExpenseSchema }),
  requireRoomMember,
  createExpense,
)
router.patch(
  '/:expenseId',
  apiMutationLimiter,
  validate({ params: expenseParams, body: updateExpenseSchema }),
  requireRoomMember,
  editExpense,
)
router.post(
  '/:expenseId/toggle-self',
  apiMutationLimiter,
  validate({ params: expenseParams, body: toggleSelfSchema }),
  requireRoomMember,
  toggleSelf,
)
router.delete(
  '/:expenseId',
  apiMutationLimiter,
  validate({ params: expenseParams }),
  requireRoomMember,
  removeExpense,
)

export const expenseRouter = router
