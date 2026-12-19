-- SyncPad database schema (PostgreSQL)

CREATE TABLE IF NOT EXISTS users (
  id          SERIAL PRIMARY KEY,
  username    TEXT UNIQUE NOT NULL,
  password    TEXT NOT NULL,             -- scrypt hash: salt:hash
  color       TEXT NOT NULL,
  created_at  TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS documents (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title       TEXT NOT NULL DEFAULT 'Untitled',
  content     TEXT NOT NULL DEFAULT '',
  revision    INTEGER NOT NULL DEFAULT 0,
  owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  link_access TEXT NOT NULL DEFAULT 'none' CHECK (link_access IN ('none','view','edit')),
  created_at  TIMESTAMPTZ DEFAULT now(),
  updated_at  TIMESTAMPTZ DEFAULT now()
);

-- Who else may open a document, and what they may do
CREATE TABLE IF NOT EXISTS permissions (
  doc_id   UUID    REFERENCES documents(id) ON DELETE CASCADE,
  user_id  INTEGER REFERENCES users(id) ON DELETE CASCADE,
  role     TEXT NOT NULL CHECK (role IN ('editor','viewer')),
  PRIMARY KEY (doc_id, user_id)
);

-- Every accepted edit, in order. Used for reconnect catch-up and auditing.
CREATE TABLE IF NOT EXISTS operations (
  doc_id     UUID    REFERENCES documents(id) ON DELETE CASCADE,
  revision   INTEGER NOT NULL,          -- revision this op produced
  op         JSONB   NOT NULL,
  op_id      TEXT    NOT NULL,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (doc_id, revision)
);

-- Named / automatic snapshots shown in the revision history panel
CREATE TABLE IF NOT EXISTS revisions (
  id         SERIAL PRIMARY KEY,
  doc_id     UUID    REFERENCES documents(id) ON DELETE CASCADE,
  revision   INTEGER NOT NULL,
  content    TEXT    NOT NULL,
  label      TEXT,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  auto       BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS revisions_doc_idx ON revisions (doc_id, created_at DESC);

-- v2: profile avatars (a preset id like "preset:3" or a small data:image URL)
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT;

-- v2: move old bright cursor colours to the lavender-friendly palette
UPDATE users SET color = CASE color
  WHEN '#e6261f' THEN '#f0a6ca' WHEN '#0a5cff' THEN '#7dd3fc' WHEN '#ffb400' THEN '#fcd34d'
  WHEN '#00a05a' THEN '#86efac' WHEN '#9b51e0' THEN '#b8a4ff' WHEN '#ff6b9a' THEN '#fda4af'
  WHEN '#00a3c4' THEN '#5eead4' WHEN '#f2711c' THEN '#fdba74' ELSE color END;

-- v4: rich text. Documents and versions are stored as Quill Deltas (JSON).
ALTER TABLE documents ADD COLUMN IF NOT EXISTS delta JSONB;
ALTER TABLE revisions ADD COLUMN IF NOT EXISTS delta JSONB;
