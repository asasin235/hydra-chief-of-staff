/**
 * context/store.js — Structured persistent context (SQLite).
 *
 * Loads schema.sql and exposes a small, prepared-statement-only API for the
 * durable facts an agent needs across runs: conversation history, per-agent
 * state, daily logs, and the memory index that the vector layer points at.
 *
 * The native `better-sqlite3` driver is an OPTIONAL dependency. If it is not
 * installed, the store transparently falls back to an in-memory implementation
 * with the same API, so the demo runs anywhere. Either way, NO data is bundled —
 * tables are created empty on first use.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

export class ContextStore {
  constructor({ dataDir = process.env.DATA_DIR || './data', log = () => {} } = {}) {
    this.dataDir = dataDir;
    this.log = log;
    this.db = null;
    this._mem = null; // in-memory fallback
  }

  /** Initialise the backing store (SQLite if available, else in-memory). */
  async init() {
    try {
      const { default: Database } = await import('better-sqlite3'); // optional dep
      fs.mkdirSync(this.dataDir, { recursive: true });
      this.db = new Database(path.join(this.dataDir, 'context.db'));
      this.db.exec(fs.readFileSync(SCHEMA_PATH, 'utf8'));
      this.log('context store: using SQLite', { dir: this.dataDir });
    } catch (e) {
      this.log('better-sqlite3 unavailable, using in-memory context store', { error: e.message });
      this._mem = { conversation: [], state: new Map(), logs: [], memoryIndex: [] };
    }
    return this;
  }

  // ── conversation history ─────────────────────────────────────────────────
  async addConversationMessage(agent, role, content) {
    if (this.db) {
      this.db.prepare(
        'INSERT INTO conversation_history (agent, role, content) VALUES (?, ?, ?)',
      ).run(agent, role, content);
      // keep history bounded
      this.db.prepare(`
        DELETE FROM conversation_history WHERE agent = ? AND id NOT IN (
          SELECT id FROM conversation_history WHERE agent = ? ORDER BY id DESC LIMIT 40
        )`).run(agent, agent);
      return;
    }
    this._mem.conversation.push({ agent, role, content, id: this._mem.conversation.length + 1 });
  }

  async getRecentConversation(agent, limit = 20) {
    if (this.db) {
      const rows = this.db.prepare(
        'SELECT role, content FROM conversation_history WHERE agent = ? ORDER BY id DESC LIMIT ?',
      ).all(agent, limit);
      return rows.reverse();
    }
    return this._mem.conversation.filter((m) => m.agent === agent).slice(-limit).map(({ role, content }) => ({ role, content }));
  }

  // ── per-agent state ──────────────────────────────────────────────────────
  async setState(agent, key, value) {
    const v = typeof value === 'string' ? value : JSON.stringify(value);
    if (this.db) {
      this.db.prepare(`
        INSERT INTO agent_state (agent, key, value, updated_at) VALUES (?, ?, ?, datetime('now'))
        ON CONFLICT(agent, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).run(agent, key, v);
      return;
    }
    this._mem.state.set(`${agent}:${key}`, v);
  }

  async getState(agent, key) {
    if (this.db) {
      return this.db.prepare('SELECT value FROM agent_state WHERE agent = ? AND key = ?').get(agent, key)?.value ?? null;
    }
    return this._mem.state.get(`${agent}:${key}`) ?? null;
  }

  // ── memory index (paired with the vector store) ──────────────────────────
  async indexMemory(id, namespace, content) {
    if (this.db) {
      this.db.prepare('INSERT OR REPLACE INTO memory_index (id, namespace, content) VALUES (?, ?, ?)').run(id, namespace, content);
      return;
    }
    this._mem.memoryIndex.push({ id, namespace, content });
  }

  close() {
    try { this.db?.close(); } catch {}
  }
}
