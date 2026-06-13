/**
 * providers/mock.js — Deterministic, dependency-free LLM stand-in.
 *
 * Lets the whole system run end-to-end with no API keys and no network: ideal
 * for demos, CI, and reading the code without signing up for anything. It
 * implements the same `complete()` contract as the real adapters, including a
 * single tool-call round-trip so the base Agent's tool loop is exercised.
 *
 * Behavior:
 *   - If the previous turn produced a tool result, return a final text answer.
 *   - Else, if tools are offered and the user references one by name, emit a
 *     tool call for it (drives one loop iteration).
 *   - Else, return a short, deterministic text reply that echoes the persona
 *     and the user's request.
 */
export class MockProvider {
  async complete({ messages, tools = [], temperature = 0.4 }) {
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const lastToolResult = [...messages].reverse().find((m) => m.role === 'tool');
    const persona = (messages.find((m) => m.role === 'system')?.content || '').slice(0, 80);
    const userText = (lastUser?.content || '').trim();

    // Round 2+: we already ran a tool — synthesize a final answer.
    const alreadyToolCalled = messages.some((m) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length);
    if (lastToolResult && alreadyToolCalled) {
      return {
        content: `[mock] Based on the tool result (${truncate(lastToolResult.content, 60)}), here is a concise answer to: "${truncate(userText, 80)}".`,
        toolCalls: [],
        usage: { inputTokens: estimate(messages), outputTokens: 24 },
      };
    }

    // Round 1: maybe call a tool the user referenced by name. (Real models decide
    // from reasoning; the mock keys off an explicit tool-name mention so the demo
    // is deterministic.)
    const named = tools.find((t) => userText.toLowerCase().includes(t.name.toLowerCase()));
    if (named) {
      return {
        content: '',
        toolCalls: [{ id: 'mock_call_1', name: named.name, arguments: mockArgs(named, userText) }],
        usage: { inputTokens: estimate(messages), outputTokens: 8 },
      };
    }

    // Default: plain text completion.
    return {
      content: `[mock reply @${(temperature).toFixed(2)}] ${persona ? persona.split('\n')[0] + ' — ' : ''}responding to: "${truncate(userText, 100)}"`,
      toolCalls: [],
      usage: { inputTokens: estimate(messages), outputTokens: 16 },
    };
  }
}

/** Synthesize plausible arguments from a tool's JSON-Schema parameters. */
function mockArgs(tool, userText) {
  const props = tool.parameters?.properties || {};
  const args = {};
  for (const [key, spec] of Object.entries(props)) {
    if (Array.isArray(spec.enum) && spec.enum.length) {
      args[key] = spec.enum.find((v) => userText.toLowerCase().includes(String(v).toLowerCase())) || spec.enum[0];
    } else if (spec.type === 'number') {
      args[key] = 7;
    } else {
      args[key] = truncate(userText, 80);
    }
  }
  return JSON.stringify(args);
}

function truncate(s, n) {
  s = String(s || '');
  return s.length > n ? s.slice(0, n) + '…' : s;
}

function estimate(messages) {
  const chars = messages.reduce((acc, m) => acc + String(m.content || '').length, 0);
  return Math.ceil(chars / 4);
}
