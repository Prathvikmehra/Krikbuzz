/**
 * Server entry point: loads config, runs migrations, seeds data, starts HTTP, WebSocket hub, and simulator.
 * Handles SIGINT and SIGTERM gracefully by closing sockets, stopping simulator, releasing locks, and closing DB.
 */
import { createApp } from './app';
import { loadConfig } from './config';
import { closeDb, initDb } from './db';
import { describeLlmConfig } from './llm/router';
import { logger } from './logger';
import { runMigrations } from './migrate';
import { seedDatabase } from './seed';
import { SimulatorController, startSimulatorLoop } from './sim/loop';
import { startHub, WsHubController } from './ws/hub';

async function main(): Promise<void> {
  const config = loadConfig();
  initDb(config.DATABASE_URL);
  await runMigrations();
  await seedDatabase(config);

  const app = createApp(config);
  logger.info(describeLlmConfig(config), 'LLM provider configuration');
  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT, env: config.NODE_ENV }, 'Krikbuzz server listening');
  });

  const hub: WsHubController = await startHub(server, config);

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

    await hub.close();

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
