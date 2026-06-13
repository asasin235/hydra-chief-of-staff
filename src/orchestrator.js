/**
 * orchestrator.js — Routing, handoff, and shared context across agents.
 *
 * The orchestrator is the entry point. It:
 *   1. ROUTES an incoming message to the best-fit agent (keyword routing via the
 *      registry; a production system might use an embedding or LLM classifier).
 *   2. Enables HANDOFF: any agent can delegate a sub-question to a specialist by
 *      calling the injected `handoff` tool. The orchestrator runs the specialist
 *      and returns its answer, so the original agent can fold it into its reply.
 *      Depth is capped to prevent loops.
 *   3. Shares CONTEXT: the brief passed on handoff plus fire-and-forget bus
 *      events ("handoff.requested", "agent.run") keep observers in the loop
 *      without tight coupling.
 *
 * Agents are constructed lazily from the registry and reused across turns.
 */
import Agent from './agent.js';
import { AGENTS, routeToAgent } from './registry.js';

// Only the first-hop agent may delegate; specialists do not re-delegate. This
// keeps handoff a single clean hop and structurally prevents delegation loops.
const MAX_HANDOFF_DEPTH = 1;

export class Orchestrator {
  /**
   * @param {Object} deps
   * @param {object} deps.router
   * @param {object} [deps.memory]
   * @param {object} [deps.store]
   * @param {object} [deps.budget]
   * @param {object} [deps.bus]
   * @param {Object.<string, Array>} [deps.toolsByAgent]  Tools keyed by agent id.
   * @param {string} [deps.promptDir]
   * @param {(msg:string,meta?:object)=>void} [deps.log]
   */
  constructor({ router, memory, store, budget, bus, toolsByAgent = {}, promptDir = 'prompts', log = () => {} }) {
    this.router = router;
    this.memory = memory;
    this.store = store;
    this.budget = budget;
    this.bus = bus;
    this.toolsByAgent = toolsByAgent;
    this.promptDir = promptDir;
    this.log = log;
    this._agents = new Map();
  }

  /** Build (and cache) an agent, injecting a depth-aware handoff tool. */
  _agent(name, depth) {
    const cacheKey = `${name}:${depth}`;
    if (this._agents.has(cacheKey)) return this._agents.get(cacheKey);

    const config = AGENTS[name];
    if (!config) throw new Error(`Unknown agent: ${name}`);

    const tools = [...(this.toolsByAgent[name] || [])];
    if (depth < MAX_HANDOFF_DEPTH) tools.push(this._handoffTool(name, depth));

    const agent = new Agent({
      name,
      config,
      router: this.router,
      memory: this.memory,
      store: this.store,
      budget: this.budget,
      bus: this.bus,
      tools,
      promptDir: this.promptDir,
      log: this.log,
    });
    this._agents.set(cacheKey, agent);
    return agent;
  }

  /** A tool that lets `fromAgent` delegate to any other agent. */
  _handoffTool(fromAgent, depth) {
    const targets = Object.keys(AGENTS).filter((n) => n !== fromAgent);
    return {
      name: 'handoff',
      description: 'Delegate a focused sub-question to a specialist agent and get its answer back.',
      parameters: {
        type: 'object',
        properties: {
          agent: { type: 'string', enum: targets, description: 'Specialist to delegate to.' },
          question: { type: 'string', description: 'The self-contained sub-question (shared context).' },
        },
        required: ['agent', 'question'],
      },
      execute: async ({ agent, question }) => {
        if (!AGENTS[agent]) return `No such agent: ${agent}`;
        this.bus?.publish('handoff.requested', { from: fromAgent, to: agent, depth: depth + 1 }).catch(() => {});
        this.log('handoff', { from: fromAgent, to: agent });
        return this.dispatch(agent, question, depth + 1);
      },
    };
  }

  /**
   * Run a specific agent (used directly and by handoff).
   * @param {string} name
   * @param {string} message
   * @param {number} [depth]
   */
  async dispatch(name, message, depth = 0) {
    const config = AGENTS[name];
    if (config && config.model === null) {
      // No-LLM agent: run its deterministic handler if registered as a tool.
      const handler = (this.toolsByAgent[name] || []).find((t) => t.name === 'run');
      return handler ? String(await handler.execute({ message })) : `(${name} has no handler)`;
    }
    return this._agent(name, depth).run(message);
  }

  /**
   * Top-level entry: route a message to the right agent and return its answer.
   * @param {string} message
   * @returns {Promise<{agent:string, response:string}>}
   */
  async handle(message) {
    const agent = routeToAgent(message);
    this.log('route', { agent, message: message.slice(0, 80) });
    const response = await this.dispatch(agent, message, 0);
    return { agent, response };
  }
}
