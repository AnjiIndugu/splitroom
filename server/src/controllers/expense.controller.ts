import type { RequestHandler } from 'express'
import { getValidated } from '../middleware/validate'
import {
  createRoomExpense,
  createRoomNote,
  deleteRoomExpense,
  editRoomExpense,
  toggleRoomExpenseSelf,
  type CreateExpenseInput,
  type UpdateExpenseInput,
} from '../services/expense.service'
import { AppError, sendSuccess } from '../utils/errors'

export const createExpense: RequestHandler = async (req, res) => {
  const { params, body } = getValidated<{
    params: { code: string }
    body: CreateExpenseInput
  }>(res)
  const result = await createRoomExpense(params.code, body, req.roomAuth)
  sendSuccess(res, result, result.deduplicated ? 200 : 201)
}

export const editExpense: RequestHandler = async (req, res) => {
  const { params, body } = getValidated<{
    params: { code: string; expenseId: string }
    body: Omit<UpdateExpenseInput, 'code' | 'expenseId'>
  }>(res)
  const updated = await editRoomExpense(
    {
      ...body,
      code: params.code,
      expenseId: params.expenseId,
    },
    req.roomAuth,
  )
  sendSuccess(res, updated)
}

export const toggleSelf: RequestHandler = async (req, res) => {
  const { params, body } = getValidated<{
    params: { code: string; expenseId: string }
    body: { expectedVersion: number }
  }>(res)
  sendSuccess(
    res,
    await toggleRoomExpenseSelf({
      code: params.code,
      expenseId: params.expenseId,
      expectedVersion: body.expectedVersion,
    }, req.roomAuth),
  )
}

export const removeExpense: RequestHandler = async (req, res) => {
  const { params } = getValidated<{
    params: { code: string; expenseId: string }
  }>(res)
  sendSuccess(res, await deleteRoomExpense(params.code, params.expenseId, req.roomAuth))
}

export const createNote: RequestHandler = async (req, res) => {
  const { params, body } = getValidated<{
    params: { code: string }
    body: { text: string; clientUuid?: string }
  }>(res)
  if (!req.roomAuth) {
    throw new AppError(401, 'ROOM_AUTH_REQUIRED', 'Room membership is required.')
  }
  sendSuccess(
    res,
    await createRoomNote(params.code, body.text, req.roomAuth, body.clientUuid),
    201,
  )
}
