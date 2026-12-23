import { query } from '../db/pool'

export async function checkDatabaseConnection(): Promise<void> {
  await query('SELECT $1::integer AS connected', [1])
}
