/**
 * CLI tool running the real two-layer chat moderation pipeline against a single input string.
 * Prints normalized views, deciding layer, verdict/category, answering provider, latency, and errors.
 */
import { loadConfig } from '../src/config';
import { createLlmRouterFromConfig } from '../src/llm/router';
import { normalizeForModeration } from '../src/moderation/normalize';
import { ModerationService } from '../src/moderation/service';

async function main(): Promise<void> {
  const text = process.argv.slice(2).join(' ').trim();
  if (!text) {
    console.error('Usage: npm run modcheck -- "<text>"');
    process.exit(1);
  }

  const config = loadConfig();
  const router = createLlmRouterFromConfig(config);
  const service = new ModerationService(router, async () => {
    // Do not mutate moderation_log during diagnostic checks.
  });

  const views = normalizeForModeration(text);
  const trace = await service.moderateWithTrace(text);

  const verdict = trace.decision.allowed
    ? `allow (${trace.decision.mode})`
    : trace.decision.layer === 'unavailable'
    ? 'hold (503)'
    : 'block';
  const category = trace.decision.allowed ? null : trace.decision.category;

  console.log(
    JSON.stringify(
      {
        input: text,
        normalizedViews: {
          cleanLower: views.cleanLower,
          tokenSets: views.tokenSets,
          skeletonTokens: views.skeletonTokens,
          devanagariTokenSets: views.devanagariTokenSets,
          gujaratiTokens: views.gujaratiTokens
        },
        layer: trace.layer,
        verdict,
        category,
        provider: trace.provider ?? null,
        latencyMs: trace.latencyMs,
        providerErrors: trace.providerErrors
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('modcheck failed:', err);
  process.exit(1);
});
