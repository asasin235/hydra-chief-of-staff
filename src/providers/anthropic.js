/**
 * providers/anthropic.js — Claude adapter.
 *
 * Translates the router's normalized request/response shape to and from the
 * Anthropic Messages API. The SDK is imported lazily and listed as an OPTIONAL
 * dependency, so the project installs and runs even when it is absent — the
 * router falls back to the mock provider in that case.
 */

export class AnthropicProvider {
  constructor(client) {
    this.client = client;
  }

  /**
   * @param {object} env
   * @returns {Promise<AnthropicProvider|null>} null if SDK or key is missing.
   */
  static async create(env = process.env) {
    if (!env.ANTHROPIC_API_KEY) return null;
    const mod = await import('@anthropic-ai/sdk'); // throws if not installed → router falls back
    const Anthropic = mod.default || mod.Anthropic;
    return new AnthropicProvider(new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }));
  }

  /**
   * Anthropic keeps the system prompt out of the messages array and uses a
   * `tool_use` / `tool_result` content-block convention. We map our normalized
   * messages/tools onto that and map the response back.
   */
  async complete({ model, messages, tools, temperature = 0.4 }) {
    const system = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');

    const anthropicMessages = messages
      .filter((m) => m.role !== 'system')
      .map((m) => {
        if (m.role === 'tool') {
          return {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content }],
          };
        }
        return { role: m.role, content: m.content };
      });

    const anthropicTools = (tools || []).map((t) => ({
      name: t.name,
      description: t.description || '',
      input_schema: t.parameters || { type: 'object', properties: {} },
    }));

    const res = await this.client.messages.create({
      model,
      max_tokens: 4096,
      temperature,
      ...(system ? { system } : {}),
      messages: anthropicMessages,
      ...(anthropicTools.length ? { tools: anthropicTools } : {}),
    });

    const content = (res.content || [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('');

    const toolCalls = (res.content || [])
      .filter((b) => b.type === 'tool_use')
      .map((b) => ({ id: b.id, name: b.name, arguments: JSON.stringify(b.input || {}) }));

    return {
      content,
      toolCalls,
      usage: {
        inputTokens: res.usage?.input_tokens || 0,
        outputTokens: res.usage?.output_tokens || 0,
      },
    };
  }
}
