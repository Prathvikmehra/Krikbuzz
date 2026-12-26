/**
 * Server entry point: loads config, runs migrations, seeds data, starts HTTP, WebSocket hub, and simulator.
 * Handles SIGINT and SIGTERM gracefully by closing sockets, stopping simulator, releasing locks, and closing DB.
 */
import { createApp } from './app';
import { PgBoostStore } from './commentary/boostRepo';
import { CommentaryService } from './commentary/service';
import { WarmMatchTracker } from './commentary/warm';
import { loadConfig } from './config';
import { closeDb, initDb } from './db';
import { createLlmRouterFromConfig, describeLlmConfig } from './llm/router';
import { logger } from './logger';
import { runMigrations } from './migrate';
import { seedDatabase } from './seed';
import { registerOnBallCommitted } from './sim/advance';
import { SimulatorController, startSimulatorLoop } from './sim/loop';
import { SummaryService } from './summary/service';
import { startHub, WsHubController } from './ws/hub';

async function main(): Promise<void> {
  const config = loadConfig();
  initDb(config.DATABASE_URL);
  await runMigrations();
  await seedDatabase(config);

  const llmRouter = createLlmRouterFromConfig(config);
  await llmRouter.initPersistence();
  const warmTracker = new WarmMatchTracker(config.COMMENTARY_WARM_SECONDS);
  const boostStore = new PgBoostStore();
  const commentaryService = new CommentaryService(llmRouter, warmTracker, {
    queueMax: config.COMMENTARY_QUEUE_MAX,
    concurrency: config.COMMENTARY_CONCURRENCY,
    mode: config.COMMENTARY_MODE,
    boostStore
  });
  const summaryService = new SummaryService(llmRouter, warmTracker);

  registerOnBallCommitted((ball, meta) => {
    commentaryService.onBallCommitted(ball);
    summaryService.onBallCommitted(ball, meta);
  });

  const app = createApp(config, { llmRouter, warmTracker, boostStore });
  logger.info(describeLlmConfig(config), 'LLM provider configuration');
  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT, env: config.NODE_ENV }, 'Krikbuzz server listening');
  });

  const hub: WsHubController = await startHub(server, config, { warmTracker });
  const syncUsageTimer = setInterval(() => {
    void llmRouter.syncFromStore();
  }, 60_000);
  const statsTimer = setInterval(() => {
    logger.info({ llm: llmRouter.getPublicStatus(), llmStats: llmRouter.llmStats() }, 'LLM usage summary');
  }, 10 * 60_000);

  let simulator: SimulatorController | null = null;
  if (config.SIM_AUTOSTART) {
    simulator = startSimulatorLoop(config);
  }

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down gracefully');
    clearInterval(syncUsageTimer);
    clearInterval(statsTimer);
    registerOnBallCommitted(null);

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
