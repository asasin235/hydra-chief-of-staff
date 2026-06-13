/**
 * agents/monitor-agent.js — A no-LLM agent.
 *
 * Not every agent needs a model. The MonitorAgent (model: null in the registry)
 * runs deterministic logic on demand. The orchestrator dispatches no-LLM agents
 * by invoking their `run` tool directly instead of calling the LLM router.
 *
 * Here it reports a one-line health summary derived from the budget guard and
 * the registered agent roster.
 */
export function makeMonitorTools({ budget, agentNames }) {
  return [
    {
      name: 'run',
      description: 'Deterministic health check across the agent mesh.',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        const b = budget?.summary?.() || {};
        const util = b.utilisation != null ? `${(b.utilisation * 100).toFixed(0)}%` : 'n/a';
        return `Monitor: ${agentNames.length} agents registered. Budget ${util} of $${b.budgetUsd ?? '?'}. Circuit breaker ${b.breakerOpen ? 'OPEN' : 'closed'}.`;
      },
    },
  ];
}
