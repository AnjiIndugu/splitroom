import type { ErrorRequestHandler } from 'express'
import { ZodError } from 'zod'
import { env } from '../config/env'
import { AppError } from '../utils/errors'

function getPostgresCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return null
  }
  const code = error.code
  return typeof code === 'string' ? code : null
}

function validationMessage(error: ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.map(String).join('.')
      return path ? `${path}: ${issue.message}` : issue.message
    })
    .join('; ')
}

export const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) {
    return next(error)
  }

  if (error instanceof SyntaxError
    && 'status' in error
    && error.status === 400) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_JSON',
      error: 'Malformed JSON request body',
    })
  }

  if (error instanceof AppError) {
    return res.status(error.statusCode).json({
      success: false,
      error: `${error.code}: ${error.message}`,
    })
  }

  if (error instanceof ZodError) {
    return res.status(400).json({
      success: false,
      error: `INVALID_REQUEST: ${validationMessage(error)}`,
    })
  }

  const postgresCode = getPostgresCode(error)
  if (postgresCode === '23505') {
    return res.status(409).json({
      success: false,
      error: 'CONFLICT: A record with those details already exists.',
    })
  }
  if (postgresCode === '23503') {
    return res.status(400).json({
      success: false,
      error: 'INVALID_REFERENCE: A referenced record does not exist.',
    })
  }
  if (postgresCode === '22P02') {
    return res.status(400).json({
      success: false,
      error: 'INVALID_FORMAT: A supplied value has an invalid format.',
    })
  }

  console.error('Unhandled API error.', error)
  const message = env.NODE_ENV === 'production'
    ? 'INTERNAL_ERROR: An unexpected server error occurred.'
    : error instanceof Error
      ? `INTERNAL_ERROR: ${error.message}`
      : 'INTERNAL_ERROR: An unexpected server error occurred.'
  return res.status(500).json({ success: false, error: message })
}
