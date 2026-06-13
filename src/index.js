/**
 * index.js — Runnable demo of the architecture.
 *
 * Wires the whole mesh together and runs a few example turns. It works with ZERO
 * setup: no API keys (mock provider), no SQLite (in-memory store), no Redis
 * (in-process bus). Set ANTHROPIC_API_KEY / GEMINI_API_KEY in .env to use real
 * models, and install the optional dependencies to use SQLite/Redis.
 *
 *   node src/index.js
 */
import { ProviderRouter } from './providers/router.js';
import { ContextStore } from './context/store.js';
import { VectorMemory } from './context/vector-memory.js';
import { BudgetGuard } from './budget.js';
import { EventBus } from './bus.js';
import { Orchestrator } from './orchestrator.js';
import { AGENT_NAMES } from './registry.js';
import { healthTools } from './agents/health-agent.js';
import { financeTools } from './agents/finance-agent.js';
import { researchTools } from './agents/research-agent.js';
import { makeMonitorTools } from './agents/monitor-agent.js';

const debug = process.env.LOG_LEVEL === 'debug';
const log = (msg, meta) => { if (debug) console.log(`  · ${msg}`, meta ? JSON.stringify(meta) : ''); };

async function main() {
  // Compose the system from independent, injected collaborators.
  const router = new ProviderRouter({ log });
  const store = await new ContextStore({ log }).init();
  const memory = new VectorMemory({ store, log });
  const budget = new BudgetGuard({ log });
  const bus = new EventBus({ log });

  // Observe handoffs to make the shared-context flow visible.
  await bus.subscribe('handoff.requested', (p) => console.log(`     ↪ handoff: ${p.from} → ${p.to}`));

  const toolsByAgent = {
    health: healthTools,
    finance: financeTools,
    research: researchTools,
    monitor: makeMonitorTools({ budget, agentNames: AGENT_NAMES }),
  };

  const orchestrator = new Orchestrator({ router, memory, store, budget, bus, toolsByAgent, log });

  const usingReal = !!(process.env.ANTHROPIC_API_KEY || process.env.GEMINI_API_KEY) && process.env.USE_MOCK_PROVIDER !== 'true';
  console.log('\nHYDRA — Chief of Staff · multi-agent orchestration demo');
  console.log(`provider: ${usingReal ? 'real (Anthropic/Gemini, if keys valid)' : 'mock (no keys set)'}`);
  console.log('note: the bundled mock invokes a tool only when a message names it; real models decide from reasoning.');
  console.log('─'.repeat(72));

  const demos = [
    'How have my workouts and sleep been this week?',                  // → health (plain reply on mock)
    'Run summarize_budget for this month.',                            // → finance (mock fires the tool)
    'Research and compare two vector databases (web_search).',         // → research (mock fires the tool)
    'Plan my week and use handoff to consult the finance agent.',      // → orchestrator → handoff → finance
  ];

  for (const message of demos) {
    console.log(`\n▸ user : ${message}`);
    const { agent, response } = await orchestrator.handle(message);
    console.log(`  route: ${agent}`);
    console.log(`  reply: ${response}`);
  }

  // Directly invoke the no-LLM monitor agent.
  const status = await orchestrator.dispatch('monitor', '');
  console.log(`\n▸ monitor (no-LLM): ${status}`);

  console.log('\n' + '─'.repeat(72));
  console.log('budget:', JSON.stringify(budget.summary()));

  await bus.close();
  store.close();
}

main().catch((err) => { console.error(err); process.exit(1); });
