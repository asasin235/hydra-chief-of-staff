-- ─────────────────────────────────────────────────────────────────────────────
-- Persistent-context schema (structured store).
--
-- This is the SCHEMA AND APPROACH ONLY. No data ships with this repo; the store
-- creates these tables on first run and they start empty. Pair this with the
-- vector-memory layer (src/context/vector-memory.js) for semantic recall — this
-- table holds the durable, queryable facts; the vector store holds embeddings.
--
-- Conventions: WAL mode for concurrent readers, prepared statements only at the
-- call sites, namespaces to isolate per-agent state.
-- ─────────────────────────────────────────────────────────────────────────────

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- Arbitrary per-agent key/value state (counters, last-seen markers, flags).
CREATE TABLE IF NOT EXISTS agent_state (
  agent       TEXT NOT NULL,
  key         TEXT NOT NULL,
  value       TEXT,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (agent, key)
);

-- Rolling conversation history per agent (replayed into the context window).
CREATE TABLE IF NOT EXISTS conversation_history (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  agent       TEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
  content     TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_conv_agent ON conversation_history(agent, created_at);

-- Lightweight per-day activity log (token usage, summaries).
CREATE TABLE IF NOT EXISTS daily_logs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  agent        TEXT NOT NULL,
  day          TEXT NOT NULL,
  summary      TEXT,
  output_tokens INTEGER DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_daily_agent_day ON daily_logs(agent, day);

-- Pointer table linking a stored memory to its vector in the embedding store.
-- The embedding itself lives in the vector store; this row is the queryable
-- metadata (who, when, namespace) used to filter recall.
CREATE TABLE IF NOT EXISTS memory_index (
  id          TEXT PRIMARY KEY,           -- shared id with the vector record
  namespace   TEXT NOT NULL,
  content     TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_memory_ns ON memory_index(namespace, created_at);

-- Generic task/handoff ledger (e.g. an agent delegating work to another).
CREATE TABLE IF NOT EXISTS tasks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  namespace   TEXT NOT NULL,
  title       TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done', 'cancelled')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(namespace, status);

-- Sync cursors for external data pulls (last-processed timestamps, etc.).
CREATE TABLE IF NOT EXISTS sync_state (
  source      TEXT PRIMARY KEY,
  cursor      TEXT,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
