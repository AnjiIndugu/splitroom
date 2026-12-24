CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS hosts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rooms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  host_id UUID REFERENCES hosts(id) ON DELETE SET NULL,
  room_code VARCHAR(6) UNIQUE NOT NULL,
  title TEXT NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'LOCKED', 'ARCHIVED')),
  allow_new_joins BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS participants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  is_host BOOLEAN NOT NULL DEFAULT FALSE,
  is_claimed BOOLEAN NOT NULL DEFAULT FALSE,
  claim_version INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_uuid UUID NOT NULL,
  room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  type VARCHAR(16) NOT NULL CHECK (type IN ('expense', 'transfer')),
  split_mode VARCHAR(16) NOT NULL CHECK (split_mode IN ('equal', 'exact')),
  paid_by_id UUID NOT NULL REFERENCES participants(id),
  amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  description TEXT NOT NULL,
  raw_message TEXT NOT NULL,
  created_by_participant_id UUID REFERENCES participants(id),
  version INTEGER NOT NULL DEFAULT 1,
  edited_at TIMESTAMPTZ,
  edited_by_name TEXT,
  previous_amount NUMERIC(10,2),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  UNIQUE (room_id, client_uuid)
);

ALTER TABLE participants
  ADD COLUMN IF NOT EXISTS claim_version INTEGER NOT NULL DEFAULT 0;

ALTER TABLE expenses
  ADD COLUMN IF NOT EXISTS created_by_participant_id UUID REFERENCES participants(id),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS expense_splits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_id UUID NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  participant_id UUID NOT NULL REFERENCES participants(id),
  owed_amount NUMERIC(10,2) NOT NULL CHECK (owed_amount > 0),
  UNIQUE (expense_id, participant_id)
);

CREATE TABLE IF NOT EXISTS chat_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  author_id UUID NOT NULL REFERENCES participants(id),
  client_uuid UUID,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE chat_notes
  ADD COLUMN IF NOT EXISTS client_uuid UUID;

CREATE TABLE IF NOT EXISTS room_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  actor_participant_id UUID REFERENCES participants(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL,
  action VARCHAR(32) NOT NULL,
  entity_id UUID,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rooms_code
  ON rooms (room_code);

CREATE INDEX IF NOT EXISTS idx_participants_room
  ON participants (room_id);

CREATE INDEX IF NOT EXISTS idx_expenses_room_created
  ON expenses (room_id, created_at);

CREATE INDEX IF NOT EXISTS idx_expenses_room_updated
  ON expenses (room_id, updated_at);

CREATE INDEX IF NOT EXISTS idx_expenses_room_deleted
  ON expenses (room_id, deleted_at)
  WHERE deleted_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_splits_expense
  ON expense_splits (expense_id);

CREATE INDEX IF NOT EXISTS idx_audit_room_created
  ON room_audit_logs (room_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_notes_room_client_uuid
  ON chat_notes (room_id, client_uuid)
  WHERE client_uuid IS NOT NULL;
