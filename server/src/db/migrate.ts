import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pool } from './pool'

async function migrate(): Promise<void> {
  try {
    const schema = await readFile(join(__dirname, 'schema.sql'), 'utf8')
    await pool.query(schema)
    await pool.query(`
      ALTER TABLE participants
        ADD COLUMN IF NOT EXISTS claim_version INTEGER NOT NULL DEFAULT 0;

      ALTER TABLE expenses
        ADD COLUMN IF NOT EXISTS created_by_participant_id UUID REFERENCES participants(id),
        ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
    `)
    console.info('Database schema migration completed.')
  } catch (error) {
    console.error('Database schema migration failed.', error)
    process.exitCode = 1
  } finally {
    try {
      await pool.end()
    } catch (error) {
      console.error('Could not close the database pool after migration.', error)
      process.exitCode = 1
    }
  }
}

void migrate()
