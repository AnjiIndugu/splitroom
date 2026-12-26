import 'dotenv/config'
import { z } from 'zod'

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']),
  PORT: z.preprocess(
    (value) => (value === undefined || value === '' ? 3001 : value),
    z.coerce.number().int().min(1).max(65535),
  ),
  DATABASE_URL: z.string().trim().min(1).url(),
  JWT_SECRET: z.string().min(32),
  CLIENT_ORIGIN: z.preprocess(
    (value) => typeof value === 'string'
      ? value.split(',').map((origin) => origin.trim()).filter(Boolean)
      : value,
    z.array(z.string().url()).min(1),
  ),
})

const environmentResult = environmentSchema.safeParse(process.env)

if (!environmentResult.success) {
  const details = environmentResult.error.issues
    .map((issue) => `${issue.path.join('.') || 'environment'}: ${issue.message}`)
    .join('\n')
  throw new Error(`Invalid server environment configuration:\n${details}`)
}

export const env = environmentResult.data