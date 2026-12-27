/**
 * Express application factory used by both the HTTP server and supertest integration tests.
 * Intentionally does NOT start the background simulator or WebSocket hub so tests stay deterministic.
 */
import fs from 'fs';
import path from 'path';
import Redis from 'ioredis';
import express, { Express } from 'express';
import helmet from 'helmet';
import { createAdminConsoleRouter } from './admin/routes';
import { AskRouterDeps, createAskRouter } from './ask/routes';
import { AskService } from './ask/service';
import { createAuthRouter } from './auth/routes';
import { ChatLatencyTracker } from './chat/latency';
import { ChatRouterDeps, createChatRouter } from './chat/routes';
import { ClusterFacade, getCluster } from './cluster/cluster';
import { BoostStore, PgBoostStore } from './commentary/boostRepo';
import { createAdminBoostRouter } from './commentary/boostRoutes';
import { WarmMatchTracker, WarmTracker } from './commentary/warm';
import { AppConfig } from './config';
import { AppError, errorMiddleware } from './http/errors';
import { createLlmRouterFromConfig, LlmRouter } from './llm/router';
import { createMatchesRouter } from './matches/routes';
import { ModerationService } from './moderation/service';
import { createPredictionRouter } from './predictions/routes';
import { createPushRouter, PushRouterDeps } from './push/routes';
import { createSummaryRouter } from './summary/routes';
import { WsHubStats } from './ws/hub';

export interface AppDeps extends ChatRouterDeps {
  llmRouter?: LlmRouter;
  warmTracker?: WarmTracker;
  boostStore?: BoostStore;
  cluster?: ClusterFacade;
  redisClient?: Redis;
  isLeader?: () => boolean;
  getHubStats?: () => WsHubStats;
  ask?: AskRouterDeps;
  push?: PushRouterDeps;
}

const SERVER_STARTED_AT = new Date().toISOString();

export function createApp(config: AppConfig, deps: AppDeps = {}): Express {
  const app = express();
  const llmRouter = deps.llmRouter ?? createLlmRouterFromConfig(config);
  const warmTracker = deps.warmTracker ?? new WarmMatchTracker(config.COMMENTARY_WARM_SECONDS);
  const boostStore = deps.boostStore ?? new PgBoostStore();
  const cluster = deps.cluster ?? getCluster();
  const chatLatency = deps.chatLatency ?? new ChatLatencyTracker();
  const instanceId = deps.cluster?.instanceId ?? config.INSTANCE_ID;

  // Render and reverse proxies set X-Forwarded-For; trust the first hop for accurate req.ip.
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('X-Instance-Id', instanceId);
    res.setHeader('Permissions-Policy', 'microphone=(self), notifications=(self)');
    next();
  });
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          // Explicit ws:/wss: is needed because older Safari does not cover WebSockets under 'self'.
          connectSrc: ["'self'", 'ws:', 'wss:'],
          workerSrc: ["'self'"],
          manifestSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          frameAncestors: ["'none'"]
        }
      }
    })
  );
  app.use(express.json({ limit: '10kb' }));

  // Live match and auth responses must never be cached by browsers or proxies.
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/api/status', async (_req, res) => {
    let boost = { active: false, until: null as string | null };
    try {
      boost = await boostStore.getBoostStatus('demo');
    } catch {
      // Fall back cleanly if called without DB initialized.
    }

    const transportStatus = cluster.status();
    const redisState = transportStatus === 'local' ? 'disabled' : transportStatus;
    const hubStats = deps.getHubStats?.() ?? { wsConnections: 0, rooms: {} };

    res.json({
      status: 'ok',
      build: {
        commit: config.RENDER_GIT_COMMIT ?? 'dev',
        startedAt: SERVER_STARTED_AT
      },
      instanceId,
      instanceCount: config.INSTANCE_COUNT,
      uptimeSeconds: Math.floor(process.uptime()),
      redis: redisState,
      leader: deps.isLeader?.() ?? false,
      wsConnections: hubStats.wsConnections,
      rooms: hubStats.rooms,
      llm: llmRouter.getPublicStatus(),
      chat: {
        sendLatency: chatLatency.summary()
      },
      boost
    });
  });

  app.use(
    '/api/admin',
    createAdminBoostRouter(config, boostStore, { redisClient: deps.redisClient })
  );
  app.use(
    '/api/admin',
    createAdminConsoleRouter(config, {
      boostStore,
      llmRouter,
      cluster,
      startedAt: SERVER_STARTED_AT,
      redisClient: deps.redisClient,
      isLeader: deps.isLeader,
      getHubStats: deps.getHubStats
    })
  );
  app.use('/api/auth', createAuthRouter(config));
  app.use('/api/push', createPushRouter(config, { ...deps.push, redisClient: deps.redisClient }));
  app.use(
    '/api/matches',
    createMatchesRouter(config, { warmTracker, cluster, redisClient: deps.redisClient })
  );
  app.use('/api/matches', createPredictionRouter(config));
  app.use(
    '/api/matches',
    createChatRouter(config, {
      ...deps,
      cluster,
      chatLatency,
      moderation: deps.moderation ?? new ModerationService(llmRouter)
    })
  );
  app.use(
    '/api/matches',
    createAskRouter(config, {
      warmTracker,
      redisClient: deps.redisClient,
      askService: deps.ask?.askService ?? new AskService(llmRouter),
      askLimiter: deps.ask?.askLimiter
    })
  );
  app.use('/api/matches', createSummaryRouter({ warmTracker }));

  app.use('/api', (_req, _res, next) => {
    next(new AppError(404, 'NOT_FOUND', 'API route not found'));
  });

  const publicDir = path.join(__dirname, '..', 'public');
  const indexHtmlPath = path.join(publicDir, 'index.html');

  app.use(
    '/assets',
    express.static(path.join(publicDir, 'assets'), {
      setHeaders: (res) => {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    })
  );

  app.use(
    express.static(publicDir, {
      setHeaders: (res, filePath) => {
        const base = path.basename(filePath);
        if (base === 'index.html' || base === 'sw.js') {
          res.setHeader('Cache-Control', 'no-cache');
        }
        if (base === 'sw.js') {
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        } else if (base === 'manifest.webmanifest') {
          res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
        }
      }
    })
  );

  // Plain middleware SPA fallback (avoids Express 5 wildcard syntax differences).
  app.use((req, res, next) => {
    if (
      req.method === 'GET' &&
      !req.path.startsWith('/api') &&
      !req.path.startsWith('/ws') &&
      req.accepts('html') === 'html' &&
      fs.existsSync(indexHtmlPath)
    ) {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexHtmlPath);
      return;
    }
    next();
  });

  app.use(errorMiddleware);

  return app;
}
