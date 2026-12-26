/**
 * CLI wrapper for db:stats and db:clean operating on DATABASE_URL from server/.env.
 * Never prints passwords; defaults to dry-run and requires --confirm + --confirm-host=<host> to delete.
 */
import path from 'path';
import dotenv from 'dotenv';
import { createOpsPool, executeDbClean, readDbStats } from '../src/ops/cleanDb';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

function parseArgs(argv: string[]): {
  statsOnly: boolean;
  confirm: boolean;
  confirmHost?: string;
  keepUsers: boolean;
} {
  let statsOnly = false;
  let confirm = false;
  let confirmHost: string | undefined;
  let keepUsers = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--stats') {
      statsOnly = true;
    } else if (arg === '--confirm') {
      confirm = true;
    } else if (arg === '--keep-users') {
      keepUsers = true;
    } else if (arg.startsWith('--confirm-host=')) {
      confirmHost = arg.slice('--confirm-host='.length);
    } else if (arg === '--confirm-host' && i + 1 < argv.length) {
      confirmHost = argv[++i];
    }
  }

  return { statsOnly, confirm, confirmHost, keepUsers };
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.error('DATABASE_URL is required');
    process.exitCode = 1;
    return;
  }

  const args = parseArgs(process.argv.slice(2));
  const pool = createOpsPool(databaseUrl);

  try {
    if (args.statsOnly) {
      const stats = await readDbStats(pool, databaseUrl);
      console.log(JSON.stringify(stats, null, 2));
      return;
    }

    const result = await executeDbClean(pool, {
      connectionUrl: databaseUrl,
      confirm: args.confirm,
      confirmHost: args.confirmHost,
      keepUsers: args.keepUsers
    });

    if (result.refused) {
      console.error(result.reason);
      console.error(JSON.stringify({ target: result.target }, null, 2));
      process.exitCode = 1;
      return;
    }

    console.log(JSON.stringify(result, null, 2));
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Database tool failed:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
