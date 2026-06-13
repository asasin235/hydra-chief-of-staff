/**
 * providers/router.js — One interface in front of many LLM providers.
 *
 * Agents never import a provider SDK directly. They call `router.complete(req)`
 * with a single, normalized request shape and get back a single, normalized
 * response shape — regardless of whether the model is a Claude or a Gemini.
 *
 * How dispatch works:
 *   - Each agent's `model` is provider-prefixed: "anthropic/claude-..." or
 *     "google/gemini-...". The router reads the prefix and hands the request to
 *     the matching adapter (src/providers/anthropic.js, gemini.js).
 *   - Adapters translate the normalized request → the provider's native API and
 *     translate the native response (text + tool calls + usage) back. So the
 *     base Agent's tool loop is written once and works across providers.
 *   - If a provider's SDK or API key is missing, the router transparently falls
 *     back to a deterministic mock so the project runs with zero setup.
 *
 * Normalized request:
 *   { model, messages, tools?, temperature? }
 *     messages: [{ role: 'system'|'user'|'assistant'|'tool', content, ...}]
 *     tools:    [{ name, description, parameters /* JSON Schema *\/ }]
 *
 * Normalized response:
 *   { content: string, toolCalls: [{ id, name, arguments }], usage: { inputTokens, outputTokens } }
 */
import { MockProvider } from './mock.js';

/**
 * Tiered model map. `selectModel()` uses this to trade cost for capability
 * within the SAME provider family based on a complexity hint — the generic
 * version of "use the cheap model for easy turns, escalate for hard ones".
 */
export const MODEL_TIERS = {
  anthropic: {
    cheap: 'anthropic/claude-haiku-4-5',
    default: 'anthropic/claude-haiku-4-5',
    upgrade: 'anthropic/claude-sonnet-4-6',
  },
  google: {
    cheap: 'google/gemini-2.5-flash',
    default: 'google/gemini-2.5-flash',
    upgrade: 'google/gemini-2.5-pro',
  },
};

/** Parse "provider/model" → { provider, model }. */
export function parseModel(modelString) {
  const [provider, ...rest] = String(modelString || '').split('/');
  return { provider, model: rest.join('/') };
}

export class ProviderRouter {
  /**
   * @param {Object} [opts]
   * @param {boolean} [opts.forceMock] Always use the mock provider.
   * @param {object}  [opts.env]       Environment (defaults to process.env).
   * @param {(msg:string,meta?:object)=>void} [opts.log]
   */
  constructor({ forceMock = false, env = process.env, log = () => {} } = {}) {
    this.env = env;
    this.log = log;
    this.forceMock = forceMock || env.USE_MOCK_PROVIDER === 'true';
    this._adapters = new Map(); // provider name → adapter instance (lazy)
    this._mock = new MockProvider();
  }

  /**
   * Pick a cheaper or stronger model within the same provider family.
   * @param {string} baseModel  provider-prefixed model id
   * @param {'low'|'normal'|'high'} complexity
   * @returns {string} provider-prefixed model id
   */
  selectModel(baseModel, complexity = 'normal') {
    const { provider } = parseModel(baseModel);
    const tiers = MODEL_TIERS[provider];
    if (!tiers) return baseModel;
    if (complexity === 'low') return tiers.cheap;
    if (complexity === 'high') return tiers.upgrade;
    return baseModel; // honor the agent's configured default for normal turns
  }

  /**
   * Resolve (and cache) the adapter for a provider, falling back to mock when
   * the real adapter is unavailable (no SDK installed or no API key).
   * @param {string} provider
   * @returns {Promise<{complete:Function}>}
   */
  async _adapterFor(provider) {
    if (this.forceMock) return this._mock;
    if (this._adapters.has(provider)) return this._adapters.get(provider);

    let adapter = null;
    try {
      if (provider === 'anthropic') {
        const { AnthropicProvider } = await import('./anthropic.js');
        adapter = await AnthropicProvider.create(this.env);
      } else if (provider === 'google') {
        const { GeminiProvider } = await import('./gemini.js');
        adapter = await GeminiProvider.create(this.env);
      }
    } catch (err) {
      this.log(`provider "${provider}" unavailable, using mock`, { error: err.message });
      adapter = null;
    }
    if (!adapter) {
      this.log(`provider "${provider}" not configured, using mock`);
      adapter = this._mock;
    }
    this._adapters.set(provider, adapter);
    return adapter;
  }

  /**
   * Complete a chat turn through whichever provider the model targets.
   * @param {{model:string, messages:Array, tools?:Array, temperature?:number}} request
   * @returns {Promise<{content:string, toolCalls:Array, usage:object}>}
   */
  async complete(request) {
    const { provider, model } = parseModel(request.model);
    const adapter = await this._adapterFor(provider);
    return adapter.complete({ ...request, model });
  }
}
