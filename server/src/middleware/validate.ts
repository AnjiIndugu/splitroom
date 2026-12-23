import type { RequestHandler, Response } from 'express'
import { z } from 'zod'
import { AppError } from '../utils/errors'

type RequestSchemas = {
  body?: z.ZodType
  params?: z.ZodType
  query?: z.ZodType
}

export function validate(schemas: RequestSchemas): RequestHandler {
  return (req, res, next) => {
    try {
      const validated: Record<string, unknown> = {}
      if (schemas.body) {
        validated.body = schemas.body.parse(req.body)
      }
      if (schemas.params) {
        validated.params = schemas.params.parse(req.params)
      }
      if (schemas.query) {
        validated.query = schemas.query.parse(req.query)
      }
      res.locals.validated = validated
      next()
    } catch (error) {
      next(error)
    }
  }
}

export function getValidated<T>(res: Response): T {
  const validated: unknown = res.locals.validated
  if (typeof validated !== 'object' || validated === null) {
    throw new AppError(500, 'VALIDATION_STATE_MISSING', 'Validated request data is unavailable.')
  }
  return validated as T
}
