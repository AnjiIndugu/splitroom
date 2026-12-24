import { rateLimit } from 'express-rate-limit'

function createLimiter(limit: number) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({
        success: false,
        error: 'Too many requests. Please try again later.',
      })
    },
  })
}

export const authLimiter = createLimiter(15)
export const roomLookupLimiter = createLimiter(30)
export const roomReadLimiter = createLimiter(300)
export const apiMutationLimiter = createLimiter(120)
