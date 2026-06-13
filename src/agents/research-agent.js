/**
 * agents/research-agent.js — Tools for the ResearchAgent.
 *
 * A stubbed web-search tool. Replace `execute` with a real search/RAG backend.
 */
export const researchTools = [
  {
    name: 'web_search',
    description: 'Search the web for a query and return brief, ranked snippets.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'The search query.' } },
      required: ['query'],
    },
    execute: async ({ query }) =>
      `Top results for "${query}" (demo stub): [1] overview, [2] comparison, [3] primary docs.`,
  },
];
