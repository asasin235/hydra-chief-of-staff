/**
 * agents/health-agent.js — Tools for the HealthAgent.
 *
 * Tools are plain objects: { name, description, parameters (JSON Schema), execute }.
 * The base Agent exposes them to the model and runs `execute` on tool calls.
 * These return illustrative demo strings — wire `execute` to a real data source
 * in your own deployment.
 */
export const healthTools = [
  {
    name: 'get_activity_summary',
    description: 'Summarize recent wellness metrics (steps, sleep, workouts) for the last N days.',
    parameters: {
      type: 'object',
      properties: { days: { type: 'number', description: 'Look-back window in days.' } },
    },
    execute: async ({ days = 7 }) =>
      `Last ${days} days (demo): ~8,200 steps/day, 7.1h average sleep, 3 workouts logged.`,
  },
];
