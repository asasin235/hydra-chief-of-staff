/**
 * bus.js — Fire-and-forget event bus for inter-agent signalling.
 *
 * Agents and the orchestrator are decoupled: instead of calling each other, they
 * publish events ("agent.run", "agent.error", "handoff.requested") that any
 * number of subscribers (dashboards, monitors, the orchestrator) can react to.
 *
 * Transport is pluggable:
 *   - If REDIS_URL is set, it uses Redis pub/sub (multi-process) via the OPTIONAL
 *     `ioredis` dependency.
 *   - Otherwise it uses an in-process EventEmitter, so the demo runs standalone.
 *
 * Publishing never throws — bus failures must not take down an agent.
 */
import { EventEmitter } from 'node:events';

const CHANNEL_PREFIX = 'mesh:';

export class EventBus {
  /**
   * @param {Object} [opts]
   * @param {string} [opts.redisUrl]  Enables Redis transport when set.
   * @param {(msg:string,meta?:object)=>void} [opts.log]
   */
  constructor({ redisUrl = process.env.REDIS_URL, log = () => {} } = {}) {
    this.redisUrl = redisUrl;
    this.log = log;
    this.emitter = new EventEmitter();
    this.emitter.setMaxListeners(100);
    this._pub = null;
    this._sub = null;
    this._redisReady = false;
  }

  async _ensureRedis() {
    if (!this.redisUrl || this._redisReady) return this._redisReady;
    try {
      const { default: Redis } = await import('ioredis'); // optional dep
      this._pub = new Redis(this.redisUrl, { lazyConnect: true });
      this._sub = new Redis(this.redisUrl, { lazyConnect: true });
      await this._pub.connect();
      await this._sub.connect();
      this._sub.on('message', (channel, payload) => {
        const event = channel.slice(CHANNEL_PREFIX.length);
        try { this.emitter.emit(event, JSON.parse(payload)); } catch {}
      });
      this._redisReady = true;
    } catch (e) {
      this.log('Redis unavailable, using in-process bus', { error: e.message });
      this.redisUrl = null;
    }
    return this._redisReady;
  }

  /**
   * Publish an event. Never throws.
   * @param {string} event
   * @param {object} payload
   */
  async publish(event, payload = {}) {
    try {
      if (await this._ensureRedis()) {
        await this._pub.publish(CHANNEL_PREFIX + event, JSON.stringify(payload));
      } else {
        this.emitter.emit(event, payload);
      }
    } catch (e) {
      this.log('publish failed (non-fatal)', { event, error: e.message });
    }
  }

  /**
   * Subscribe to an event.
   * @param {string} event
   * @param {(payload:object)=>void} handler
   */
  async subscribe(event, handler) {
    if (await this._ensureRedis()) {
      await this._sub.subscribe(CHANNEL_PREFIX + event);
    }
    this.emitter.on(event, handler);
  }

  async close() {
    try { await this._pub?.quit(); } catch {}
    try { await this._sub?.quit(); } catch {}
    this.emitter.removeAllListeners();
  }
}
