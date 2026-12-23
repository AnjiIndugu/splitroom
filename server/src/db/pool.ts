import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg'
import { env } from '../config/env'

const databaseUrl = new URL(env.DATABASE_URL)
const databaseHost = databaseUrl.hostname.replace(/^\[|\]$/g, '')
const isLocal = ['localhost', '127.0.0.1', '::1'].includes(databaseHost)

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  ssl: isLocal ? false : { rejectUnauthorized: true },
})

pool.on('error', (error: Error) => {
  console.error('[pg-pool] idle client error:', error.message)
})

export function query<Row extends QueryResultRow = QueryResultRow>(
  text: string,
  values: readonly unknown[] = [],
): Promise<QueryResult<Row>> {
  return pool.query<Row>(text, [...values])
}

export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
  let transactionStarted = false

  try {
    await client.query('BEGIN')
    transactionStarted = true
    const result = await fn(client)
    await client.query('COMMIT')
    transactionStarted = false
    return result
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query('ROLLBACK')
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          'The database transaction failed and could not be rolled back cleanly.',
        )
      }
    }
    throw error
  } finally {
    client.release()
  }
}
