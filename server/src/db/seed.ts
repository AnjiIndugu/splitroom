import bcrypt from 'bcryptjs'
import type { PoolClient } from 'pg'
import { env } from '../config/env'
import { pool, withTransaction } from './pool'

const demoIds = {
  aarav: 'a0000000-0000-4000-8000-000000000001',
  kiran: 'a0000000-0000-4000-8000-000000000002',
  priya: 'a0000000-0000-4000-8000-000000000003',
  sai: 'a0000000-0000-4000-8000-000000000004',
} as const

interface ParticipantSeed {
  id: string
  auditId: string
  displayName: string
  isHost: boolean
  isClaimed: boolean
}

interface SplitSeed {
  participantId: string
  owedAmount: number
}

interface ExpenseSeed {
  clientUuid: string
  auditId: string
  type: 'expense' | 'transfer'
  splitMode: 'equal' | 'exact'
  paidById: string
  amount: number
  description: string
  rawMessage: string
  createdAt: Date
  splits: readonly SplitSeed[]
  editedByName: string | null
  previousAmount: number | null
}

interface AuditSeed {
  id: string
  actorParticipantId: string
  actorName: string
  action: string
  entityId: string
  details: Record<string, string | number | boolean>
}

function dateAtUtc(daysAgo: number, hour: number): Date {
  const date = new Date()
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCDate(date.getUTCDate() - daysAgo)
  date.setUTCHours(hour)
  return date
}

const participants: readonly ParticipantSeed[] = [
  {
    id: demoIds.aarav,
    auditId: 'b0000000-0000-4000-8000-000000000001',
    displayName: 'Aarav',
    isHost: true,
    isClaimed: true,
  },
  {
    id: demoIds.kiran,
    auditId: 'b0000000-0000-4000-8000-000000000002',
    displayName: 'Kiran',
    isHost: false,
    isClaimed: true,
  },
  {
    id: demoIds.priya,
    auditId: 'b0000000-0000-4000-8000-000000000003',
    displayName: 'Priya',
    isHost: false,
    isClaimed: true,
  },
  {
    id: demoIds.sai,
    auditId: 'b0000000-0000-4000-8000-000000000004',
    displayName: 'Sai',
    isHost: false,
    isClaimed: false,
  },
]

const expenses: readonly ExpenseSeed[] = [
  {
    clientUuid: 'c0000000-0000-4000-8000-000000000001',
    auditId: 'd0000000-0000-4000-8000-000000000001',
    type: 'expense',
    splitMode: 'equal',
    paidById: demoIds.aarav,
    amount: 12000,
    description: 'Beachside guesthouse',
    rawMessage: 'Guesthouse for the weekend ₹12000',
    createdAt: dateAtUtc(1, 10),
    splits: participants.map(({ id }) => ({ participantId: id, owedAmount: 3000 })),
    editedByName: null,
    previousAmount: null,
  },
  {
    clientUuid: 'c0000000-0000-4000-8000-000000000002',
    auditId: 'd0000000-0000-4000-8000-000000000002',
    type: 'expense',
    splitMode: 'equal',
    paidById: demoIds.kiran,
    amount: 2400,
    description: 'Scooter rentals',
    rawMessage: 'Two scooter rentals ₹2400',
    createdAt: dateAtUtc(1, 13),
    splits: participants.map(({ id }) => ({ participantId: id, owedAmount: 600 })),
    editedByName: null,
    previousAmount: null,
  },
  {
    clientUuid: 'c0000000-0000-4000-8000-000000000003',
    auditId: 'd0000000-0000-4000-8000-000000000003',
    type: 'expense',
    splitMode: 'equal',
    paidById: demoIds.priya,
    amount: 6800,
    description: 'Seafood dinner',
    rawMessage: 'Dinner at the shack ₹6800',
    createdAt: dateAtUtc(0, 8),
    splits: participants.map(({ id }) => ({ participantId: id, owedAmount: 1700 })),
    editedByName: 'Priya',
    previousAmount: 6400,
  },
  {
    clientUuid: 'c0000000-0000-4000-8000-000000000004',
    auditId: 'd0000000-0000-4000-8000-000000000004',
    type: 'expense',
    splitMode: 'equal',
    paidById: demoIds.sai,
    amount: 3200,
    description: 'Ferry tickets',
    rawMessage: 'Ferry tickets for everyone ₹3200',
    createdAt: dateAtUtc(0, 9),
    splits: participants.map(({ id }) => ({ participantId: id, owedAmount: 800 })),
    editedByName: null,
    previousAmount: null,
  },
  {
    clientUuid: 'c0000000-0000-4000-8000-000000000005',
    auditId: 'd0000000-0000-4000-8000-000000000005',
    type: 'transfer',
    splitMode: 'exact',
    paidById: demoIds.kiran,
    amount: 2000,
    description: 'Transfer to Aarav',
    rawMessage: 'Kiran gave 2000 to Aarav',
    createdAt: dateAtUtc(0, 10),
    splits: [{ participantId: demoIds.aarav, owedAmount: 2000 }],
    editedByName: null,
    previousAmount: null,
  },
]

async function insertExpense(
  client: PoolClient,
  roomId: string,
  expense: ExpenseSeed,
): Promise<string> {
  const insertResult = await client.query<{ id: string }>(
    `INSERT INTO expenses (
      client_uuid, room_id, type, split_mode, paid_by_id, amount,
      description, raw_message, edited_at, edited_by_name, previous_amount, created_at,
      updated_at
    ) VALUES (
      $1, $2, $3, $4, $5, $6, $7, $8,
      CASE WHEN $9::text IS NULL THEN NULL ELSE $10::timestamptz END,
      $11, $12, $13, $14
    )
    ON CONFLICT (room_id, client_uuid) DO NOTHING
    RETURNING id`,
    [
      expense.clientUuid,
      roomId,
      expense.type,
      expense.splitMode,
      expense.paidById,
      expense.amount,
      expense.description,
      expense.rawMessage,
      expense.editedByName,
      expense.editedByName ? expense.createdAt : null,
      expense.editedByName,
      expense.previousAmount,
      expense.createdAt,
      expense.createdAt,
    ],
  )

  const expenseId = insertResult.rows[0]?.id
    ?? (await client.query<{ id: string }>(
      'SELECT id FROM expenses WHERE room_id = $1 AND client_uuid = $2',
      [roomId, expense.clientUuid],
    )).rows[0]?.id

  if (!expenseId) {
    throw new Error(`Could not load seeded expense ${expense.description}.`)
  }

  for (const split of expense.splits) {
    await client.query(
      `INSERT INTO expense_splits (expense_id, participant_id, owed_amount)
       VALUES ($1, $2, $3)
       ON CONFLICT (expense_id, participant_id) DO NOTHING`,
      [expenseId, split.participantId, split.owedAmount],
    )
  }

  return expenseId
}

async function seed(): Promise<void> {
  try {
    await withTransaction(async (client) => {
      const passwordHash = await bcrypt.hash('DemoPass123!', 12)
      await client.query(
        `INSERT INTO hosts (name, email, password_hash)
         VALUES ($1, $2, $3)
         ON CONFLICT (email) DO NOTHING`,
        ['Aarav', 'aarav@splitroom.dev', passwordHash],
      )

      const hostResult = await client.query<{ id: string }>(
        'SELECT id FROM hosts WHERE email = $1',
        ['aarav@splitroom.dev'],
      )
      const hostId = hostResult.rows[0]?.id
      if (!hostId) {
        throw new Error('Demo host could not be loaded after insertion.')
      }

      await client.query(
        `INSERT INTO rooms (host_id, room_code, title, status, allow_new_joins)
         VALUES ($1, 'GOA26X', 'Goa Weekend', 'ACTIVE', TRUE)
         ON CONFLICT (room_code) DO NOTHING`,
        [hostId],
      )
      const roomResult = await client.query<{ id: string }>(
        'SELECT id FROM rooms WHERE room_code = $1',
        ['GOA26X'],
      )
      const roomId = roomResult.rows[0]?.id
      if (!roomId) {
        throw new Error('Demo room could not be loaded after insertion.')
      }

      for (const participant of participants) {
        await client.query(
          `INSERT INTO participants (id, room_id, display_name, is_host, is_claimed)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (id) DO NOTHING`,
          [
            participant.id,
            roomId,
            participant.displayName,
            participant.isHost,
            participant.isClaimed,
          ],
        )
      }

      const expenseIds = new Map<string, string>()
      for (const expense of expenses) {
        const expenseId = await insertExpense(client, roomId, expense)
        expenseIds.set(expense.clientUuid, expenseId)
      }

      const auditSeeds: AuditSeed[] = [
        {
          id: 'e0000000-0000-4000-8000-000000000001',
          actorParticipantId: demoIds.aarav,
          actorName: 'Aarav',
          action: 'ROOM_CREATED',
          entityId: roomId,
          details: { roomCode: 'GOA26X', title: 'Goa Weekend' },
        },
        ...participants.map((participant) => ({
          id: participant.auditId,
          actorParticipantId: demoIds.aarav,
          actorName: 'Aarav',
          action: 'PARTICIPANT_ADDED',
          entityId: participant.id,
          details: { displayName: participant.displayName },
        })),
        ...expenses.map((expense) => {
          const expenseId = expenseIds.get(expense.clientUuid)
          if (!expenseId) {
            throw new Error(`Audit entry is missing expense ${expense.description}.`)
          }
          return {
            id: expense.auditId,
            actorParticipantId: expense.paidById,
            actorName: participants.find(({ id }) => id === expense.paidById)?.displayName
              ?? 'Aarav',
            action: 'EXPENSE_CREATED',
            entityId: expenseId,
            details: { type: expense.type, amount: expense.amount },
          }
        }),
      ]

      for (const audit of auditSeeds) {
        await client.query(
          `INSERT INTO room_audit_logs (
            id, room_id, actor_participant_id, actor_name, action, entity_id, details
          ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
          ON CONFLICT (id) DO NOTHING`,
          [
            audit.id,
            roomId,
            audit.actorParticipantId,
            audit.actorName,
            audit.action,
            audit.entityId,
            JSON.stringify(audit.details),
          ],
        )
      }
    })
    console.info('Demo host and GOA26X room seed completed.')
  } catch (error) {
    console.error('Demo seed failed.', error)
    process.exitCode = 1
  } finally {
    try {
      await pool.end()
    } catch (error) {
      console.error('Could not close the database pool after seeding.', error)
      process.exitCode = 1
    }
  }
}

void seed()
