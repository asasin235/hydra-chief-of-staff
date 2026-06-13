/**
 * registry.js — Single source of truth for agent configuration.
 *
 * Every agent's identity (role, model, budget tier, persona prompt, routing
 * keywords, context window) lives here and nowhere else. The orchestrator, the
 * base Agent class, and the budget guard all read from this map rather than
 * hardcoding metadata, so adding or retuning an agent is a one-line change.
 *
 * `model` strings are provider-prefixed ("<provider>/<model>"). The cross-
 * provider router (src/providers/router.js) uses the prefix to dispatch to the
 * right backend — this is how Claude and Gemini sit behind one interface.
 */

/**
 * @typedef {Object} AgentConfig
 * @property {string}  role            Human-readable role label.
 * @property {string}  namespace       Storage namespace for this agent's state/memory.
 * @property {string|null} model       Provider-prefixed model id, or null for no-LLM agents.
 * @property {1|2|3}   tier            Budget tier (1 = critical, 2 = important, 3 = optional).
 * @property {string|null} promptFile  Persona prompt filename under prompts/, or null.
 * @property {number}  [temperature]   Sampling temperature (default 0.4).
 * @property {number}  [maxContextTokens] Context-window guard (default 100000).
 * @property {number}  [maxHistoryTurns]  Conversation turns to replay (default 10).
 * @property {string[]} [routeKeywords]   Keywords the orchestrator routes on.
 */

/** @type {Object.<string, AgentConfig>} */
export const AGENTS = {
  orchestrator: {
    role: 'Orchestrator',
    namespace: 'orchestrator',
    model: 'google/gemini-2.5-flash',
    tier: 1,
    promptFile: 'orchestrator.md',
    temperature: 0.4,
    maxContextTokens: 200000,
    routeKeywords: ['plan', 'summary', 'status', 'overview', 'route'],
  },
  health: {
    role: 'HealthAgent',
    namespace: 'health',
    model: 'anthropic/claude-haiku-4-5',
    tier: 2,
    promptFile: 'health-agent.md',
    temperature: 0.4,
    maxContextTokens: 120000,
    routeKeywords: ['health', 'fitness', 'sleep', 'exercise', 'wellness', 'diet', 'steps'],
  },
  finance: {
    role: 'FinanceAgent',
    namespace: 'finance',
    model: 'google/gemini-2.5-pro',
    tier: 1,
    promptFile: 'finance-agent.md',
    temperature: 0.15,
    maxContextTokens: 200000,
    routeKeywords: ['budget', 'expense', 'spending', 'savings', 'invoice', 'cashflow', 'money'],
  },
  research: {
    role: 'ResearchAgent',
    namespace: 'research',
    model: 'anthropic/claude-sonnet-4-6',
    tier: 3,
    promptFile: 'research-agent.md',
    temperature: 0.5,
    maxContextTokens: 150000,
    routeKeywords: ['research', 'compare', 'analyze', 'explain', 'investigate', 'find'],
  },
  monitor: {
    // No-LLM agent: a deterministic health/heartbeat checker. Demonstrates that
    // not every agent needs a model — some just run logic on a schedule.
    role: 'MonitorAgent',
    namespace: 'monitor',
    model: null,
    tier: 1,
    promptFile: null,
    temperature: null,
    maxContextTokens: null,
    routeKeywords: ['monitor', 'heartbeat', 'uptime', 'health-check'],
  },
};

/** All agent ids in declaration order. */
export const AGENT_NAMES = Object.keys(AGENTS);

/** Agent ids that run an LLM (have a non-null model). */
export const LLM_AGENT_NAMES = AGENT_NAMES.filter((n) => AGENTS[n].model !== null);

/** Tier 1: critical — allowed to run up to 100% of budget. */
export const TIER1 = AGENT_NAMES.filter((n) => AGENTS[n].tier === 1);
/** Tier 2: important — paused at 80% budget utilisation. */
export const TIER2 = AGENT_NAMES.filter((n) => AGENTS[n].tier === 2);
/** Tier 3: optional — paused at 60% budget utilisation. */
export const TIER3 = AGENT_NAMES.filter((n) => AGENTS[n].tier === 3);

/** Map of agent id → namespace, for state/heartbeat lookups. */
export const AGENT_NAMESPACES = Object.fromEntries(
  AGENT_NAMES.map((n) => [n, AGENTS[n].namespace]),
);

/**
 * Resolve which agent should handle a message, by keyword overlap.
 * Falls back to the orchestrator when nothing matches. This is intentionally
 * simple — a production system might use embeddings or an LLM classifier.
 * @param {string} message
 * @returns {string} agent id
 */
export function routeToAgent(message) {
  const text = (message || '').toLowerCase();
  let best = 'orchestrator';
  let bestScore = 0;
  for (const name of AGENT_NAMES) {
    const keywords = AGENTS[name].routeKeywords || [];
    const score = keywords.reduce((acc, kw) => (text.includes(kw) ? acc + 1 : acc), 0);
    if (score > bestScore) {
      bestScore = score;
      best = name;
    }
  }
  return best;
}
