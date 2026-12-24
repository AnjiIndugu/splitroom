import { Router } from 'express'
import { login, me, register } from '../controllers/auth.controller'
import { authLimiter, apiMutationLimiter } from '../middleware/rateLimit'
import { requireHostAuth } from '../middleware/auth'
import { validate } from '../middleware/validate'
import { z } from 'zod'

const router = Router()

const registerSchema = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
  password: z.string()
    .min(8)
    .max(128)
    .regex(/^(?=.*[A-Za-z])(?=.*\d).+$/, 'Password must include at least one letter and one number.'),
})

const loginSchema = z.object({
  email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
  password: z.string().min(1).max(128),
})

router.post(
  '/register',
  authLimiter,
  apiMutationLimiter,
  validate({ body: registerSchema }),
  register,
)
router.post(
  '/login',
  authLimiter,
  validate({ body: loginSchema }),
  login,
)
router.get('/me', requireHostAuth, me)

export const authRouter = router
