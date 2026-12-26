/**
 * Diagnostic script verifying every configured LLM lane (gemini-lite, groq-20b, groq-120b).
 * Requires --real, persists attempts to PostgreSQL llm_usage when DATABASE_URL is set, and prints delta.
 */
import { buildLanesFromConfig, LaneConfig } from '../src/llm/router';
import { LlmCallError } from '../src/llm/types';
import { UsageStore } from '../src/llm/usageRepo';
import {
  closeScriptDb,
  openScriptUsageStore,
  printUsageDelta,
  requireRealFlag,
  snapshotLaneUsage
} from './scriptHelpers';

async function checkLane(lane: LaneConfig, usageStore: UsageStore): Promise<boolean> {
  const started = Date.now();
  const dayUtc = new Date().toISOString().slice(0, 10);
  try {
    const res = lane.provider.completeWithUsage
      ? await lane.provider.completeWithUsage({
          system: 'Reply with JSON only: {"ok":true}',
          user: 'ping',
          json: true,
          maxTokens: 128,
          timeoutMs: 8000
        })
      : {
          text: await lane.provider.complete({
            system: 'Reply with JSON only: {"ok":true}',
            user: 'ping',
            json: true,
            maxTokens: 128,
            timeoutMs: 8000
          }),
          tokens: 0
        };
    await usageStore.incrementUsage(dayUtc, lane.id, 'diagnostic', res.tokens ?? 0);
    const latencyMs = Date.now() - started;
    console.log(
      `OK    lane=${lane.id} provider=${lane.provider.name} model=${lane.model ?? 'default'} rpm=${lane.rpm} rpd=${lane.rpd} latencyMs=${latencyMs} tokens=${res.tokens ?? 0} response=${JSON.stringify(res.text.slice(0, 100))}`
    );
    return true;
  } catch (err) {
    await usageStore.incrementUsage(dayUtc, lane.id, 'diagnostic', 0);
    const latencyMs = Date.now() - started;
    const status = err instanceof LlmCallError && err.status !== undefined ? err.status : 'N/A';
    const body =
      err instanceof LlmCallError && err.responseBody
        ? err.responseBody.slice(0, 200)
        : err instanceof Error
          ? err.message
          : 'unknown error';
    console.error(
      `FAIL  lane=${lane.id} provider=${lane.provider.name} model=${lane.model ?? 'default'} status=${status} latencyMs=${latencyMs} error=${body}`
    );
    return false;
  }
}

async function main(): Promise<void> {
  const config = requireRealFlag('llmcheck');
  const { dbConnected, usageStore } = await openScriptUsageStore(config);

  try {
    const before = await snapshotLaneUsage(usageStore);
    const lanes = buildLanesFromConfig(config);

    if (!config.GEMINI_API_KEY) {
      console.log(`SKIP  lane=gemini-lite model=${config.GEMINI_MODEL} (GEMINI_API_KEY not set)`);
    }
    if (!config.GROQ_API_KEY) {
      console.log(`SKIP  lane=groq-20b model=${config.GROQ_MODEL} (GROQ_API_KEY not set)`);
      console.log(`SKIP  lane=groq-120b model=${config.GROQ_120B_MODEL} (GROQ_API_KEY not set)`);
    }

    if (lanes.length === 0) {
      console.error('No LLM lanes configured.');
      process.exitCode = 1;
      return;
    }

    let allOk = true;
    for (const lane of lanes) {
      const ok = await checkLane(lane, usageStore);
      if (!ok) allOk = false;
    }

    const after = await snapshotLaneUsage(usageStore);
    printUsageDelta(before, after, dbConnected);

    if (!allOk) {
      process.exitCode = 1;
    }
  } finally {
    await closeScriptDb(dbConnected);
  }
}

main().catch((err) => {
  console.error('llmcheck failed:', err);
  process.exitCode = 1;
});
