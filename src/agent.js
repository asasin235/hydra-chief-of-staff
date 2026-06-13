/**
 * agent.js — Provider-agnostic base Agent.
 *
 * One class, configured entirely from the registry, that:
 *   1. Loads its persona prompt.
 *   2. Injects relevant long-term memory (semantic search) and recent
 *      conversation history into the context window, with a token-budget guard.
 *   3. Calls the LLM through the cross-provider router (so it works with Claude
 *      or Gemini unchanged) with exponential-backoff retries.
 *   4. Runs a bounded tool-use loop using the router's normalized tool-call shape.
 *   5. Records spend against the budget guard and persists the turn.
 *   6. Emits a fire-and-forget event on the bus for observers (dashboards,
 *      the orchestrator, monitors).
 *
 * Collaborators are injected (router, memory, store, budget, bus) so the class
 * stays testable and free of global state.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_TOOL_ITERATIONS = 15;
const RESERVED_TOKENS = 6500; // headroom for system prompt + user msg + response

export default class Agent {
  /**
   * @param {Object} deps
   * @param {string} deps.name                Agent id (key in the registry).
   * @param {import('./registry.js').AgentConfig} deps.config
   * @param {import('./providers/router.js').ProviderRouter} deps.router
   * @param {object} [deps.memory]   Vector memory ({ search(namespace, query, k) }).
   * @param {object} [deps.store]    Context store (conversation history + state).
   * @param {object} [deps.budget]   Budget guard ({ canSpend, record }).
   * @param {object} [deps.bus]      Event bus ({ publish }).
   * @param {Array}  [deps.tools]    Tool definitions ({ name, description, parameters, execute }).
   * @param {string} [deps.promptDir]
   * @param {(msg:string,meta?:object)=>void} [deps.log]
   */
  constructor({ name, config, router, memory, store, budget, bus, tools = [], promptDir = 'prompts', log = () => {} }) {
    this.name = name;
    this.config = config;
    this.router = router;
    this.memory = memory;
    this.store = store;
    this.budget = budget;
    this.bus = bus;
    this.tools = tools;
    this.promptDir = promptDir;
    this.log = log;
    this.namespace = config.namespace;
    this.temperature = config.temperature ?? 0.4;
    this.maxContextTokens = config.maxContextTokens || 100000;
    this.maxHistoryTurns = config.maxHistoryTurns || 10;
    this.systemPrompt = '';
  }

  async loadPrompt() {
    if (!this.config.promptFile) return '';
    try {
      this.systemPrompt = await fs.readFile(path.join(this.promptDir, this.config.promptFile), 'utf8');
    } catch {
      this.log(`prompt not found for ${this.name}; running without persona`);
      this.systemPrompt = '';
    }
    return this.systemPrompt;
  }

  /**
   * Run one request through the agent.
   * @param {string} userMessage
   * @param {string} [extraContext] Caller-supplied context (e.g. a handoff brief).
   * @returns {Promise<string>}
   */
  async run(userMessage, extraContext = '') {
    if (!this.systemPrompt && this.config.promptFile) await this.loadPrompt();

    // 1. Long-term memory (semantic) — approach only; data is never bundled.
    let memorySnippets = '';
    if (this.memory) {
      try {
        const hits = await this.memory.search(this.namespace, userMessage.slice(0, 200), 6);
        memorySnippets = hits.map((h) => `- ${h.content}`).join('\n');
      } catch (e) {
        this.log('memory search failed (non-fatal)', { error: e.message });
      }
    }

    // 2. Assemble messages with a token-budget guard.
    const budget = this.maxContextTokens - RESERVED_TOKENS;
    let system = this.systemPrompt || `You are ${this.config.role}.`;
    if (memorySnippets) {
      system += `\n\n## Relevant memory\n${truncateToTokens(memorySnippets, Math.min(budget * 0.25, 6000))}`;
    }
    const messages = [{ role: 'system', content: system }];
    if (extraContext) {
      messages.push({ role: 'system', content: `Additional context:\n${truncateToTokens(extraContext, Math.min(budget * 0.4, 14000))}` });
    }
    if (this.store) {
      try {
        for (const turn of await this.store.getRecentConversation(this.name, this.maxHistoryTurns * 2)) {
          messages.push({ role: turn.role, content: turn.content });
        }
      } catch (e) {
        this.log('history load failed (non-fatal)', { error: e.message });
      }
    }
    messages.push({ role: 'user', content: userMessage });

    // 3. Budget / circuit-breaker gate.
    const estimated = estimateTokens(messages);
    if (this.budget && !this.budget.canSpend(this.name, estimated)) {
      this.log(`blocked by budget/circuit-breaker`, { agent: this.name, estimated });
      return `Agent ${this.name} is paused by the budget guard.`;
    }

    // 4. Initial completion (with retry).
    let response = await withRetry(() => this.router.complete({
      model: this.config.model,
      messages,
      tools: this.tools.map(toToolSchema),
      temperature: this.temperature,
    }), this.log);

    const transcript = [...messages];
    let inputTokens = response.usage?.inputTokens || estimated;
    let outputTokens = response.usage?.outputTokens || 0;

    // 5. Bounded tool-use loop (provider-agnostic via normalized toolCalls).
    let iterations = 0;
    while (response.toolCalls?.length && this.tools.length && iterations < MAX_TOOL_ITERATIONS) {
      iterations++;
      transcript.push({ role: 'assistant', content: response.content || '', tool_calls: response.toolCalls });

      for (const call of response.toolCalls) {
        let result;
        try {
          const tool = this.tools.find((t) => t.name === call.name);
          result = tool
            ? await tool.execute(safeParse(call.arguments))
            : `Tool ${call.name} not found`;
        } catch (e) {
          result = `Tool execution error: ${e.message}`;
        }
        transcript.push({
          role: 'tool',
          tool_call_id: call.id,
          name: call.name,
          content: typeof result === 'string' ? result : JSON.stringify(result),
        });
      }

      response = await withRetry(() => this.router.complete({
        model: this.config.model,
        messages: transcript,
        tools: this.tools.map(toToolSchema),
        temperature: this.temperature,
      }), this.log);
      inputTokens += response.usage?.inputTokens || 0;
      outputTokens += response.usage?.outputTokens || 0;
    }

    const finalText = response.content || '';

    // 6. Record spend, persist the turn, emit an event. All non-fatal.
    try { this.budget?.record(this.name, inputTokens, outputTokens, this.config.model); } catch {}
    try {
      await this.store?.addConversationMessage(this.name, 'user', userMessage);
      await this.store?.addConversationMessage(this.name, 'assistant', finalText);
      await this.memory?.add(this.namespace, `User: ${userMessage.slice(0, 150)} | ${this.config.role}: ${finalText.slice(0, 200)}`);
    } catch (e) {
      this.log('persist failed (non-fatal)', { error: e.message });
    }
    this.bus?.publish('agent.run', { agent: this.name, inputTokens, outputTokens, toolIterations: iterations }).catch(() => {});

    return finalText;
  }
}

// ── helpers ───────────────────────────────────────────────────────────────────

function toToolSchema(t) {
  return { name: t.name, description: t.description || '', parameters: t.parameters || { type: 'object', properties: {} } };
}

function safeParse(s) {
  try { return JSON.parse(s || '{}'); } catch { return {}; }
}

function estimateTokens(messages) {
  const chars = messages.reduce((acc, m) => acc + String(m.content || '').length, 0);
  return Math.ceil(chars / 4); // ~4 chars/token heuristic
}

function truncateToTokens(text, maxTokens) {
  const maxChars = maxTokens * 4;
  if (text.length <= maxChars) return text;
  const cut = text.slice(0, maxChars);
  const nl = cut.lastIndexOf('\n');
  return (nl > maxChars * 0.5 ? cut.slice(0, nl) : cut) + '\n…[truncated]';
}

function isRetryable(err) {
  const status = err.status || err.response?.status;
  const msg = err.message || '';
  return status === 429 || status === 502 || status === 503 || status === 504 ||
    msg.includes('ETIMEDOUT') || msg.includes('ECONNRESET') || msg.includes('timeout');
}

async function withRetry(fn, log = () => {}, maxAttempts = 3) {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      attempt++;
      if (attempt >= maxAttempts || !isRetryable(err)) throw err;
      const delay = 2 ** (attempt - 1) * 1000; // 1s, 2s, 4s
      log(`LLM call failed (attempt ${attempt}/${maxAttempts}), retrying in ${delay}ms`, { error: err.message });
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}
