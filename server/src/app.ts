import cors from 'cors'
import express, { type NextFunction, type Request, type Response } from 'express'
import helmet from 'helmet'
import { env } from './config/env'
import { errorHandler } from './middleware/errorHandler'
import { authRouter } from './routes/auth.routes'
import { roomRouter } from './routes/room.routes'
import { checkDatabaseConnection } from './repositories/health.repository'
import { sendSuccess } from './utils/errors'

const app = express()
app.set('trust proxy', 1)

function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const startedAt = performance.now()
  res.once('finish', () => {
    console.info(JSON.stringify({
      method: req.method,
      path: req.path,
      status: res.statusCode,
      durationMs: Math.round(performance.now() - startedAt),
    }))
  })
  next()
}

app.use(helmet())
app.use(cors({ origin: env.CLIENT_ORIGIN, credentials: true }))
app.use(express.json({ limit: '64kb' }))
app.use(requestLogger)

app.get('/api/health', async (_req, res) => {
  await checkDatabaseConnection()
  sendSuccess(res, { status: 'ok', db: 'connected' })
})

app.use('/api/auth', authRouter)
app.use('/api/rooms', roomRouter)

app.use((_req, res) => res.status(404).json({
  success: false,
  error: 'Route not found',
}))
app.use(errorHandler)

export { app }
export default app