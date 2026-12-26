/**
 * Idempotent database seeder run on server startup.
 * Ensures the live demo match, two upcoming matches, and optional admin user always exist.
 */
import { hashPassword, verifyPassword } from './auth/password';
import { AppConfig } from './config';
import { query } from './db';
import { logger } from './logger';

async function syncAdminUser(
  rawEmail: string,
  password: string,
  defaultName: string
): Promise<void> {
  const normalizedEmail = rawEmail.trim().toLowerCase();
  const existing = await query<{ id: string; role: string; password_hash: string }>(
    'SELECT id, role, password_hash FROM users WHERE lower(email) = $1',
    [normalizedEmail]
  );

  if (existing.rows.length === 0) {
    const passwordHash = await hashPassword(password);
    await query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, $2, $3, 'admin')`,
      [normalizedEmail, defaultName, passwordHash]
    );
    logger.info({ email: normalizedEmail }, 'Admin credentials synced');
    return;
  }

  const row = existing.rows[0];
  const passwordMatches = await verifyPassword(password, row.password_hash);
  if (!passwordMatches || row.role !== 'admin') {
    const nextHash = passwordMatches ? row.password_hash : await hashPassword(password);
    await query("UPDATE users SET password_hash = $2, role = 'admin' WHERE id = $1", [
      row.id,
      nextHash
    ]);
    logger.info({ email: normalizedEmail }, 'Admin credentials synced');
  }
}

export async function seedDatabase(config: AppConfig): Promise<void> {
  await query(
    `INSERT INTO matches (id, title, team_a, team_b, status, overs_limit, is_simulated, sim_running)
     VALUES ($1, $2, $3, $4, 'live', $5, true, true)
     ON CONFLICT (id) DO UPDATE SET
       title = EXCLUDED.title,
       team_a = EXCLUDED.team_a,
       team_b = EXCLUDED.team_b,
       status = EXCLUDED.status,
       overs_limit = EXCLUDED.overs_limit,
       is_simulated = EXCLUDED.is_simulated`,
    [
      'demo',
      'Kalol Kings vs Surat Strikers (LIVE demo)',
      'Kalol Kings',
      'Surat Strikers',
      config.SIM_OVERS
    ]
  );

  await query(
    `INSERT INTO matches (id, title, team_a, team_b, status, overs_limit, is_simulated, sim_running, starts_at)
     VALUES
       ('upcoming-1', 'Anand Royals vs Bharuch Blazers', 'Anand Royals', 'Bharuch Blazers', 'upcoming', 20, false, false, now() + interval '1 day'),
       ('upcoming-2', 'Rajkot Titans vs Bhuj Mavericks', 'Rajkot Titans', 'Bhuj Mavericks', 'upcoming', 20, false, false, now() + interval '2 days')
     ON CONFLICT (id) DO UPDATE SET
       title = EXCLUDED.title,
       team_a = EXCLUDED.team_a,
       team_b = EXCLUDED.team_b,
       status = EXCLUDED.status,
       overs_limit = EXCLUDED.overs_limit,
       is_simulated = EXCLUDED.is_simulated,
       starts_at = EXCLUDED.starts_at`
  );

  if (config.ADMIN_EMAIL && config.ADMIN_PASSWORD) {
    if (
      config.JUDGE_ADMIN_EMAIL &&
      config.ADMIN_EMAIL.trim().toLowerCase() === config.JUDGE_ADMIN_EMAIL.trim().toLowerCase()
    ) {
      throw new Error('ADMIN_EMAIL and JUDGE_ADMIN_EMAIL must be different');
    }
    await syncAdminUser(config.ADMIN_EMAIL, config.ADMIN_PASSWORD, 'Admin');
  } else {
    logger.warn('ADMIN_EMAIL or ADMIN_PASSWORD not set; skipping admin user seed');
  }

  if (config.JUDGE_ADMIN_EMAIL && config.JUDGE_ADMIN_PASSWORD) {
    await syncAdminUser(config.JUDGE_ADMIN_EMAIL, config.JUDGE_ADMIN_PASSWORD, 'Judge Admin');
  }
}
