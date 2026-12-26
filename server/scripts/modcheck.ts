/**
 * CLI tool running the real two-layer chat moderation pipeline against a single input string.
 * Requires --real, persists attempts to llm_usage when DATABASE_URL is set, and prints usage delta.
 */
import { createLlmRouterFromConfig } from '../src/llm/router';
import { normalizeForModeration } from '../src/moderation/normalize';
import { ModerationService } from '../src/moderation/service';
import {
  closeScriptDb,
  openScriptUsageStore,
  printUsageDelta,
  requireRealFlag,
  snapshotRouterCalls
} from './scriptHelpers';

async function main(): Promise<void> {
  const config = requireRealFlag('modcheck');
  const text = process.argv
    .slice(2)
    .filter((arg) => arg !== '--real')
    .join(' ')
    .trim();
  if (!text) {
    console.error('Usage: npm run modcheck -- --real "<text>"');
    process.exit(1);
  }

  const { dbConnected, usageStore } = await openScriptUsageStore(config);
  try {
    const router = createLlmRouterFromConfig(config, usageStore);
    await router.initPersistence();
    const before = snapshotRouterCalls(router);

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
          lane: trace.lane ?? null,
          latencyMs: trace.latencyMs,
          providerErrors: trace.providerErrors
        },
        null,
        2
      )
    );

    const after = snapshotRouterCalls(router);
    printUsageDelta(before, after, dbConnected);
  } finally {
    await closeScriptDb(dbConnected);
  }
}

main().catch((err) => {
  console.error('modcheck failed:', err);
  process.exit(1);
});
