/**
 * Server entry point: loads config, connects Postgres/Redis cleanly, starts HTTP, WS hub, and simulator.
 * Boots safely even if Redis is unreachable and closes WS sockets before Redis and DB on SIGTERM.
 */
import http from 'http';
import Redis from 'ioredis';
import { createApp } from './app';
import { ClusterFacade, setCluster } from './cluster/cluster';
import { LocalTransport } from './cluster/localTransport';
import { RedisTransport } from './cluster/redisTransport';
import { PgBoostStore } from './commentary/boostRepo';
import { CommentaryService } from './commentary/service';
import { WarmMatchTracker, WarmTracker } from './commentary/warm';
import { RedisWarmKeyValueStore, SharedWarmMatchTracker } from './commentary/warmShared';
import { loadConfig } from './config';
import { closeDb, initDb } from './db';
import { createLlmRouterFromConfig, describeLlmConfig } from './llm/router';
import { logger } from './logger';
import { runMigrations } from './migrate';
import { PushService } from './push/service';
import { seedDatabase } from './seed';
import { registerOnBallCommitted } from './sim/advance';
import { SimulatorController, startSimulatorLoop } from './sim/loop';
import { SummaryService } from './summary/service';
import { startHub, WsHubController } from './ws/hub';

function createCommandRedisClient(redisUrl: string): Redis {
  const isTls = redisUrl.toLowerCase().startsWith('rediss://');
  const client = new Redis(redisUrl, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    ...(isTls ? { tls: {} } : {}),
    retryStrategy(times: number): number {
      const cap = Math.min(10_000, 200 * 2 ** Math.min(times, 6));
      return Math.max(100, Math.round(Math.random() * cap));
    }
  });
  let lastWarn = 0;
  client.on('error', (err) => {
    const now = Date.now();
    if (now - lastWarn >= 30_000) {
      lastWarn = now;
      logger.warn({ err }, 'Redis command client error');
    }
  });
  return client;
}

async function main(): Promise<void> {
  const config = loadConfig();
  initDb(config.DATABASE_URL);
  await runMigrations();
  await seedDatabase(config);

  let redisCommandClient: Redis | undefined;
  let warmTracker: WarmTracker;
  let cluster: ClusterFacade;

  if (config.REDIS_URL) {
    const transport = new RedisTransport(config.REDIS_URL);
    await transport.connect();
    cluster = new ClusterFacade(config.INSTANCE_ID, transport);
    redisCommandClient = createCommandRedisClient(config.REDIS_URL);
    await Promise.allSettled([redisCommandClient.connect()]);
    warmTracker = new SharedWarmMatchTracker(
      new RedisWarmKeyValueStore(redisCommandClient),
      config.COMMENTARY_WARM_SECONDS
    );
  } else {
    cluster = new ClusterFacade(config.INSTANCE_ID, new LocalTransport());
    warmTracker = new WarmMatchTracker(config.COMMENTARY_WARM_SECONDS);
  }
  setCluster(cluster);

  const llmRouter = createLlmRouterFromConfig(config);
  await llmRouter.initPersistence();
  const boostStore = new PgBoostStore();
  const commentaryService = new CommentaryService(llmRouter, warmTracker, {
    queueMax: config.COMMENTARY_QUEUE_MAX,
    concurrency: config.COMMENTARY_CONCURRENCY,
    mode: config.COMMENTARY_MODE,
    boostStore,
    cluster
  });
  const summaryService = new SummaryService(llmRouter, warmTracker, cluster);
  const pushService = new PushService(config);

  registerOnBallCommitted((ball, meta) => {
    commentaryService.onBallCommitted(ball);
    summaryService.onBallCommitted(ball, meta);
    pushService.onWicketBall(ball);
  });

  let hub: WsHubController | null = null;
  let simulator: SimulatorController | null = null;

  const app = createApp(config, {
    llmRouter,
    warmTracker,
    boostStore,
    cluster,
    redisClient: redisCommandClient,
    push: { pushService },
    isLeader: () => simulator?.isLeader() ?? false,
    getHubStats: () => hub?.getStats() ?? { wsConnections: 0, rooms: {} }
  });
  logger.info(
    { instanceId: config.INSTANCE_ID, redis: Boolean(config.REDIS_URL), ...describeLlmConfig(config) },
    'Krikbuzz instance configuration'
  );

  const server = http.createServer(app);
  hub = await startHub(server, config, { warmTracker, cluster });

  await new Promise<void>((resolve) => {
    server.listen(config.PORT, () => {
      logger.info(
        { port: config.PORT, env: config.NODE_ENV, instanceId: config.INSTANCE_ID },
        'Krikbuzz server listening'
      );
      resolve();
    });
  });
  const syncUsageTimer = setInterval(() => {
    void llmRouter.syncFromStore();
  }, 60_000);
  const statsTimer = setInterval(() => {
    logger.info({ llm: llmRouter.getPublicStatus(), llmStats: llmRouter.llmStats() }, 'LLM usage summary');
  }, 10 * 60_000);

  if (config.SIM_AUTOSTART) {
    simulator = startSimulatorLoop(config);
  }

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal, instanceId: config.INSTANCE_ID }, 'Shutting down gracefully');
    clearInterval(syncUsageTimer);
    clearInterval(statsTimer);
    registerOnBallCommitted(null);

    if (simulator) {
      await simulator.stop();
    }

    if (hub) {
      await hub.close();
    }

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });

    await cluster.close();
    if (redisCommandClient) {
      await redisCommandClient.quit().catch(() => redisCommandClient?.disconnect());
    }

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
