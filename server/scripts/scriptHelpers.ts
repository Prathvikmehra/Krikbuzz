/**
 * Shared helpers for real-provider CLI scripts: --real safety gate, persistent DB usage init, and delta reporting.
 * Ensures diagnostic and bank-generation scripts never burn shared quotas silently or without persistence.
 */
import path from 'path';
import dotenv from 'dotenv';
import { AppConfig, loadConfig } from '../src/config';
import { closeDb, initDb } from '../src/db';
import { LlmRouter } from '../src/llm/router';
import { InMemoryUsageStore, PgUsageStore, UsageStore } from '../src/llm/usageRepo';
import { runMigrations } from '../src/migrate';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

export function requireRealFlag(scriptName: string): AppConfig {
  if (!process.argv.includes('--real')) {
    console.error(
      `Refusing to run ${scriptName} against real LLM providers without --real.\n` +
        `Run with "--real" (or "npm run ${scriptName} -- --real") to force LLM_ENABLED=true for this process.`
    );
    process.exit(1);
  }
  process.env.LLM_ENABLED = 'true';
  return loadConfig();
}

export async function openScriptUsageStore(config: AppConfig): Promise<{
  dbConnected: boolean;
  usageStore: UsageStore;
}> {
  if (process.env.DATABASE_URL && process.env.DATABASE_URL.trim().length > 0) {
    initDb(config.DATABASE_URL);
    await runMigrations();
    return { dbConnected: true, usageStore: new PgUsageStore() };
  }
  return { dbConnected: false, usageStore: new InMemoryUsageStore() };
}

export async function closeScriptDb(dbConnected: boolean): Promise<void> {
  if (dbConnected) {
    await closeDb();
  }
}

export async function snapshotLaneUsage(usageStore: UsageStore): Promise<Map<string, number>> {
  const day = new Date().toISOString().slice(0, 10);
  const rows = await usageStore.loadDayUsage(day);
  const map = new Map<string, number>();
  for (const r of rows) {
    map.set(r.lane, (map.get(r.lane) ?? 0) + r.calls);
  }
  return map;
}

export function snapshotRouterCalls(router: LlmRouter): Map<string, number> {
  const snap = router.llmStats();
  const map = new Map<string, number>();
  for (const [id, lane] of Object.entries(snap.lanes)) {
    map.set(id, lane.usedToday);
  }
  return map;
}

export function printUsageDelta(
  before: Map<string, number>,
  after: Map<string, number>,
  persistedToDb: boolean
): void {
  const laneIds = Array.from(new Set([...before.keys(), ...after.keys()])).sort();
  console.log(`\nUsage delta (calls per lane, persisted=${persistedToDb ? 'postgres' : 'memory'}):`);
  if (laneIds.length === 0) {
    console.log('  (no lanes recorded)');
    return;
  }
  for (const id of laneIds) {
    const prev = before.get(id) ?? 0;
    const curr = after.get(id) ?? 0;
    console.log(`  ${id.padEnd(14)} +${curr - prev} call(s) (today: ${prev} -> ${curr})`);
  }
}
