/**
 * Server entry point: loads config, runs migrations, seeds data, starts HTTP and simulator loop.
 * Handles SIGINT and SIGTERM gracefully by stopping the loop, releasing the lock, and closing DB pool.
 */
import { createApp } from './app';
import { loadConfig } from './config';
import { closeDb, initDb } from './db';
import { logger } from './logger';
import { runMigrations } from './migrate';
import { seedDatabase } from './seed';
import { SimulatorController, startSimulatorLoop } from './sim/loop';

async function main(): Promise<void> {
  const config = loadConfig();
  initDb(config.DATABASE_URL);
  await runMigrations();
  await seedDatabase(config);

  const app = createApp(config);
  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT, env: config.NODE_ENV }, 'Krikbuzz server listening');
  });

  let simulator: SimulatorController | null = null;
  if (config.SIM_AUTOSTART) {
    simulator = startSimulatorLoop(config);
  }

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down gracefully');

    if (simulator) {
      await simulator.stop();
    }

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });

    await closeDb();
    process.exit(0);
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
}

main().catch((err) => {
  logger.error({ err }, 'Fatal error during server startup');
  process.exit(1);
});
