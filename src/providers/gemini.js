/**
 * providers/gemini.js — Google Gemini adapter.
 *
 * Mirrors the Anthropic adapter: same normalized request/response shape, but
 * translated to the Google GenAI API (system instruction, `functionDeclarations`
 * for tools, `functionCall` parts in the response). The SDK is an OPTIONAL,
 * lazily-imported dependency; without it (or without a key) the router uses the
 * mock provider. Because both adapters speak the same contract, the base Agent's
 * tool loop is identical across providers.
 */

export class GeminiProvider {
  constructor(client) {
    this.client = client;
  }

  /**
   * @param {object} env
   * @returns {Promise<GeminiProvider|null>} null if SDK or key is missing.
   */
  static async create(env = process.env) {
    if (!env.GEMINI_API_KEY) return null;
    const mod = await import('@google/genai'); // throws if not installed → router falls back
    const GoogleGenAI = mod.GoogleGenAI || mod.default;
    return new GeminiProvider(new GoogleGenAI({ apiKey: env.GEMINI_API_KEY }));
  }

  async complete({ model, messages, tools, temperature = 0.4 }) {
    const systemInstruction = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');

    // Gemini uses role "model" for assistant turns and a `parts` array.
    const contents = messages
      .filter((m) => m.role !== 'system')
      .map((m) => {
        if (m.role === 'tool') {
          return {
            role: 'user',
            parts: [{
              functionResponse: {
                name: m.name,
                response: { result: m.content },
              },
            }],
          };
        }
        return {
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }],
        };
      });

    const functionDeclarations = (tools || []).map((t) => ({
      name: t.name,
      description: t.description || '',
      parameters: t.parameters || { type: 'object', properties: {} },
    }));

    const res = await this.client.models.generateContent({
      model,
      contents,
      config: {
        temperature,
        ...(systemInstruction ? { systemInstruction } : {}),
        ...(functionDeclarations.length ? { tools: [{ functionDeclarations }] } : {}),
      },
    });

    const parts = res.candidates?.[0]?.content?.parts || [];
    const content = parts.filter((p) => p.text).map((p) => p.text).join('');
    const toolCalls = parts
      .filter((p) => p.functionCall)
      .map((p, i) => ({
        id: `call_${i}`,
        name: p.functionCall.name,
        arguments: JSON.stringify(p.functionCall.args || {}),
      }));

    return {
      content,
      toolCalls,
      usage: {
        inputTokens: res.usageMetadata?.promptTokenCount || 0,
        outputTokens: res.usageMetadata?.candidatesTokenCount || 0,
      },
    };
  }
}
