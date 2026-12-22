/**
 * Groq OpenAI-compatible chat completions provider using built-in fetch and AbortController.
 * Sends Bearer GROQ_API_KEY and requests json_object output when req.json is true.
 */
import { LlmCallError, LlmProvider, LlmRequest, parseRetryAfterHeader } from './types';

export class GroqProvider implements LlmProvider {
  readonly name = 'groq';

  constructor(
    private readonly apiKey: string,
    private readonly model: string
  ) {}

  async complete(req: LlmRequest): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), req.timeoutMs);

    try {
      const isGptOss = this.model.includes('gpt-oss');
      const body: Record<string, unknown> = {
        model: this.model,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.user }
        ],
        // gpt-oss models consume max_tokens for internal reasoning before emitting content.
        max_tokens: isGptOss ? Math.max(req.maxTokens, 256) : req.maxTokens,
        temperature: 0
      };
      if (isGptOss) {
        body.reasoning_effort = 'low';
      }
      if (req.json) {
        body.response_format = { type: 'json_object' };
      }

      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });

      if (!res.ok) {
        const retryAfterMs = parseRetryAfterHeader(res.headers.get('retry-after'));
        const errText = (await res.text().catch(() => '')).slice(0, 200);
        throw new LlmCallError(`Groq HTTP ${res.status}`, res.status, retryAfterMs, errText);
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      const content = data.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || content.length === 0) {
        throw new LlmCallError('Groq returned empty completion');
      }
      return content;
    } catch (err) {
      if (err instanceof LlmCallError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new LlmCallError('Groq request timed out');
      }
      throw new LlmCallError('Groq request failed');
    } finally {
      clearTimeout(timer);
    }
  }
}
