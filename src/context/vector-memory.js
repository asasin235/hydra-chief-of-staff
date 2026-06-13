/**
 * context/vector-memory.js — Semantic long-term memory (the "approach").
 *
 * Agents recall relevant past context by embedding the incoming message and
 * fetching the nearest stored memories by cosine similarity. This file shows the
 * PATTERN, not a production vector database:
 *
 *   - `embed()` here is a deterministic, dependency-free hashing embedder so the
 *     demo works offline. In production you swap in a real embedding model
 *     (e.g. text-embedding-3-small) behind the same call.
 *   - Records are kept in memory. In production this is a vector DB such as
 *     LanceDB. The optional dual-write hook below follows a common
 *     "write to primary + shadow store, read from primary" migration approach.
 *
 * No embeddings or memories ship with this repo; the store starts empty.
 */
import crypto from 'node:crypto';

const DIM = 256;

export class VectorMemory {
  /**
   * @param {Object} [opts]
   * @param {object} [opts.store]        ContextStore, to mirror metadata into memory_index.
   * @param {object} [opts.shadowStore]  Optional secondary store for dual-write migrations.
   * @param {(text:string)=>Promise<number[]>} [opts.embedder]  Override the embedder.
   * @param {(msg:string,meta?:object)=>void} [opts.log]
   */
  constructor({ store = null, shadowStore = null, embedder = null, log = () => {} } = {}) {
    this.store = store;
    this.shadowStore = shadowStore;
    this.embedder = embedder || localEmbed;
    this.log = log;
    this.records = []; // { id, namespace, content, vector }
  }

  /**
   * Add a memory: embed, store, and (optionally) dual-write to a shadow store.
   * @param {string} namespace
   * @param {string} content
   */
  async add(namespace, content) {
    const id = crypto.randomUUID();
    const vector = await this.embedder(content);
    const record = { id, namespace, content, vector };
    this.records.push(record);

    // Mirror the queryable metadata into the structured store.
    try { await this.store?.indexMemory(id, namespace, content); } catch {}
    // Dual-write hook: production migrations write to a shadow store in parallel.
    try { await this.shadowStore?.add?.(namespace, content); } catch {}

    return id;
  }

  /**
   * Return the top-k most similar memories within a namespace.
   * @param {string} namespace
   * @param {string} query
   * @param {number} [k]
   * @returns {Promise<Array<{content:string, score:number}>>}
   */
  async search(namespace, query, k = 6) {
    const q = await this.embedder(query);
    return this.records
      .filter((r) => r.namespace === namespace)
      .map((r) => ({ content: r.content, score: cosine(q, r.vector) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }
}

// ── helpers ───────────────────────────────────────────────────────────────────

/**
 * Deterministic, offline bag-of-words hashing embedder. Good enough to make
 * keyword-overlapping memories rank together for the demo. NOT semantic — swap
 * for a real embedding model in production.
 */
async function localEmbed(text) {
  const vec = new Array(DIM).fill(0);
  for (const token of String(text).toLowerCase().split(/\W+/).filter(Boolean)) {
    const h = crypto.createHash('md5').update(token).digest();
    const idx = h.readUInt16BE(0) % DIM;
    vec[idx] += 1;
  }
  return normalize(vec);
}

function normalize(v) {
  const mag = Math.sqrt(v.reduce((acc, x) => acc + x * x, 0)) || 1;
  return v.map((x) => x / mag);
}

function cosine(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot; // inputs are unit-normalized
}
