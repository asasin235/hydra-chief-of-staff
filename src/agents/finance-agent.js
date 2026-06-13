/**
 * agents/finance-agent.js — Tools for the FinanceAgent.
 *
 * Returns category percentages rather than amounts — illustrative only. Connect
 * `execute` to your own ledger/budget source in a real deployment.
 */
export const financeTools = [
  {
    name: 'summarize_budget',
    description: 'Summarize spending by category for a given month.',
    parameters: {
      type: 'object',
      properties: { month: { type: 'string', description: 'Month label, e.g. "this month".' } },
    },
    execute: async ({ month = 'this month' }) =>
      `Budget for ${month} (demo): housing 35%, food 18%, transport 12%, savings 20%, other 15%.`,
  },
];
