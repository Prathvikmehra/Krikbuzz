/**
 * Sequential SQL migration runner protected by a PostgreSQL advisory lock.
 * Ensures two server instances booting at the same time never apply the same migration twice.
 */
import fs from 'fs';
import path from 'path';
import { getPool } from './db';
import { logger } from './logger';

const MIGRATION_LOCK_ID = 727000;

export async function runMigrations(): Promise<void> {
  // Resolve migrations relative to this file so it works identically from both src/ and dist/.
  const migrationsDir = path.join(__dirname, '..', 'migrations');
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const client = await getPool().connect();
  try {
    // Advisory lock is session-scoped, so we hold it on one dedicated client until all migrations finish.
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const appliedRes = await client.query<{ filename: string }>(
      'SELECT filename FROM schema_migrations'
    );
    const applied = new Set(appliedRes.rows.map((r) => r.filename));

    for (const file of files) {
      if (applied.has(file)) {
        continue;
      }
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
        await client.query('COMMIT');
        logger.info({ migration: file }, 'Applied database migration');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]);
    } catch {
      // Ignore unlock errors if connection already dropped.
    }
    client.release();
  }
}
