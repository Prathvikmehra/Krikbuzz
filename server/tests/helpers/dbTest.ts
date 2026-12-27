/**
 * Shared integration test harness for PostgreSQL-backed Vitest suites.
 * Connects exclusively to TEST_DATABASE_URL, applies migrations once, and truncates between tests.
 */
import path from 'path';
import dotenv from 'dotenv';
import { AppConfig, loadConfig } from '../../src/config';
import { closeDb, initDb, query } from '../../src/db';
import { runMigrations } from '../../src/migrate';
import { seedDatabase } from '../../src/seed';

dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env') });

export function getTestConfig(overrides: Partial<NodeJS.ProcessEnv> = {}): AppConfig {
  const testDbUrl = process.env.TEST_DATABASE_URL;
  if (!testDbUrl) {
    throw new Error('TEST_DATABASE_URL must be set to run integration tests');
  }
  return loadConfig({
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: testDbUrl,
    SIM_AUTOSTART: 'false',
    JWT_SECRET: process.env.JWT_SECRET ?? 'test-jwt-secret-key-at-least-32-chars-long',
    ADMIN_EMAIL: process.env.ADMIN_EMAIL ?? 'admin@krikbuzz.local',
    ADMIN_PASSWORD: process.env.ADMIN_PASSWORD ?? 'AdminPass12345!',
    ...overrides
  });
}

export async function setupTestDb(): Promise<AppConfig> {
  const cfg = getTestConfig();
  initDb(cfg.DATABASE_URL);
  await runMigrations();
  return cfg;
}

export async function resetTestDb(cfg: AppConfig): Promise<void> {
  await query(
    'TRUNCATE TABLE admin_audit, push_subscriptions, commentary_boost, llm_usage, innings_summaries, moderation_log, chat_messages, predictions, balls, users, matches RESTART IDENTITY CASCADE'
  );
  await seedDatabase(cfg);
}

export async function teardownTestDb(): Promise<void> {
  await closeDb();
}
