import { app } from './app'
import { env } from './config/env'
import { pool } from './db/pool'

if (!process.env.VERCEL) {
  const server = app.listen(env.PORT, () => {
    console.info(`SplitRoom API listening on port ${env.PORT}.`)
  })

  let isShuttingDown = false

  function shutdown(): void {
    if (isShuttingDown) {
      return
    }
    isShuttingDown = true
    console.info('Shutting down SplitRoom API.')

    server.close((error) => {
      if (error) {
        console.error('HTTP server shutdown failed.', error)
        process.exitCode = 1
      }

      void pool.end().then(() => {
        console.info('Database pool closed.')
      }).catch((poolError: unknown) => {
        console.error('Database pool shutdown failed.', poolError)
        process.exitCode = 1
      })
    })
  }

  server.on('error', (error: Error) => {
    console.error('HTTP server failed.', error)
    process.exitCode = 1
  })

  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

export default app