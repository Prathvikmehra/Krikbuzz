/**
 * Diagnostic script verifying each configured LLM provider with a tiny live completion request.
 * Prints OK/FAIL, model id, latency, HTTP status, and truncated error body without ever exposing API keys.
 */
import { loadConfig } from '../src/config';
import { GeminiProvider } from '../src/llm/gemini';
import { GroqProvider } from '../src/llm/groq';
import { LlmCallError, LlmProvider } from '../src/llm/types';

async function checkProvider(provider: LlmProvider, model: string): Promise<boolean> {
  const started = Date.now();
  try {
    const text = await provider.complete({
      system: 'Reply with JSON only: {"ok":true}',
      user: 'ping',
      json: true,
      maxTokens: 32,
      timeoutMs: 5000
    });
    const latencyMs = Date.now() - started;
    console.log(
      `OK    provider=${provider.name} model=${model} latencyMs=${latencyMs} response=${JSON.stringify(text.slice(0, 100))}`
    );
    return true;
  } catch (err) {
    const latencyMs = Date.now() - started;
    const status = err instanceof LlmCallError && err.status !== undefined ? err.status : 'N/A';
    const body =
      err instanceof LlmCallError && err.responseBody
        ? err.responseBody.slice(0, 200)
        : err instanceof Error
        ? err.message
        : 'unknown error';
    console.error(
      `FAIL  provider=${provider.name} model=${model} status=${status} latencyMs=${latencyMs} error=${body}`
    );
    return false;
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  const checks: Array<{ provider: LlmProvider; model: string }> = [];

  if (config.GEMINI_API_KEY) {
    checks.push({
      provider: new GeminiProvider(config.GEMINI_API_KEY, config.GEMINI_MODEL),
      model: config.GEMINI_MODEL
    });
  } else {
    console.log(`SKIP  provider=gemini model=${config.GEMINI_MODEL} (GEMINI_API_KEY not set)`);
  }

  if (config.GROQ_API_KEY) {
    checks.push({
      provider: new GroqProvider(config.GROQ_API_KEY, config.GROQ_MODEL),
      model: config.GROQ_MODEL
    });
  } else {
    console.log(`SKIP  provider=groq model=${config.GROQ_MODEL} (GROQ_API_KEY not set)`);
  }

  if (checks.length === 0) {
    console.error('No LLM providers configured.');
    process.exit(1);
  }

  let allOk = true;
  for (const item of checks) {
    const ok = await checkProvider(item.provider, item.model);
    if (!ok) allOk = false;
  }

  process.exit(allOk ? 0 : 1);
}

main().catch((err) => {
  console.error('llmcheck failed:', err);
  process.exit(1);
});
