/**
 * Google Gemini REST generateContent provider using built-in fetch and AbortController.
 * Passes x-goog-api-key header cleanly and extracts total token usage when reported.
 */
import {
  LlmCallError,
  LlmCompletion,
  LlmProvider,
  LlmRequest,
  parseRetryAfterHeader
} from './types';

export class GeminiProvider implements LlmProvider {
  readonly name = 'gemini';

  constructor(
    private readonly apiKey: string,
    private readonly model: string
  ) {}

  async complete(req: LlmRequest): Promise<string> {
    const res = await this.completeWithUsage(req);
    return res.text;
  }

  async completeWithUsage(req: LlmRequest): Promise<LlmCompletion> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), req.timeoutMs);

    try {
      const generationConfig: Record<string, unknown> = {
        maxOutputTokens: req.maxTokens,
        temperature: 0
      };
      if (req.json) {
        generationConfig.responseMimeType = 'application/json';
      }

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        this.model
      )}:generateContent`;

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: req.system }] },
          contents: [{ role: 'user', parts: [{ text: req.user }] }],
          generationConfig
        }),
        signal: controller.signal
      });

      if (!res.ok) {
        const retryAfterMs = parseRetryAfterHeader(res.headers.get('retry-after'));
        const errText = (await res.text().catch(() => '')).slice(0, 200);
        throw new LlmCallError(`Gemini HTTP ${res.status}`, res.status, retryAfterMs, errText);
      }

      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: {
          totalTokenCount?: number;
          promptTokenCount?: number;
          candidatesTokenCount?: number;
        };
      };
      const parts = data.candidates?.[0]?.content?.parts ?? [];
      const text = parts.map((p) => p.text ?? '').join('');
      if (text.length === 0) {
        throw new LlmCallError('Gemini returned empty completion');
      }
      const usage = data.usageMetadata;
      const tokens =
        usage?.totalTokenCount ??
        ((usage?.promptTokenCount ?? 0) + (usage?.candidatesTokenCount ?? 0) || undefined);
      return { text, tokens };
    } catch (err) {
      if (err instanceof LlmCallError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new LlmCallError('Gemini request timed out');
      }
      throw new LlmCallError('Gemini request failed');
    } finally {
      clearTimeout(timer);
    }
  }
}
