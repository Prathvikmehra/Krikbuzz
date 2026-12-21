/**
 * Idempotent database seeder run on server startup.
 * Ensures the live demo match, two upcoming matches, and optional admin user always exist.
 */
import { hashPassword } from './auth/password';
import { AppConfig } from './config';
import { query } from './db';
import { logger } from './logger';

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

  if (!config.ADMIN_EMAIL || !config.ADMIN_PASSWORD) {
    logger.warn('ADMIN_EMAIL or ADMIN_PASSWORD not set; skipping admin user seed');
    return;
  }

  const normalizedEmail = config.ADMIN_EMAIL.trim().toLowerCase();
  const existing = await query<{ id: string; role: string }>(
    'SELECT id, role FROM users WHERE lower(email) = $1',
    [normalizedEmail]
  );

  if (existing.rows.length === 0) {
    const passwordHash = await hashPassword(config.ADMIN_PASSWORD);
    await query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, $2, $3, 'admin')`,
      [normalizedEmail, 'Admin', passwordHash]
    );
    logger.info({ email: normalizedEmail }, 'Seeded admin user');
  } else if (existing.rows[0].role !== 'admin') {
    await query("UPDATE users SET role = 'admin' WHERE id = $1", [existing.rows[0].id]);
    logger.info({ email: normalizedEmail }, 'Promoted existing user to admin');
  }
}
