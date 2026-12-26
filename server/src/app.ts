/**
 * Express application factory used by both the HTTP server and supertest integration tests.
 * Intentionally does NOT start the background simulator or WebSocket hub so tests stay deterministic.
 */
import fs from 'fs';
import path from 'path';
import express, { Express } from 'express';
import helmet from 'helmet';
import { AskRouterDeps, createAskRouter } from './ask/routes';
import { AskService } from './ask/service';
import { createAuthRouter } from './auth/routes';
import { ChatRouterDeps, createChatRouter } from './chat/routes';
import { BoostStore, PgBoostStore } from './commentary/boostRepo';
import { createAdminBoostRouter } from './commentary/boostRoutes';
import { WarmMatchTracker } from './commentary/warm';
import { AppConfig } from './config';
import { AppError, errorMiddleware } from './http/errors';
import { createLlmRouterFromConfig, LlmRouter } from './llm/router';
import { createMatchesRouter } from './matches/routes';
import { ModerationService } from './moderation/service';
import { createPredictionRouter } from './predictions/routes';
import { createSummaryRouter } from './summary/routes';

export interface AppDeps extends ChatRouterDeps {
  llmRouter?: LlmRouter;
  warmTracker?: WarmMatchTracker;
  boostStore?: BoostStore;
  ask?: AskRouterDeps;
}

export function createApp(config: AppConfig, deps: AppDeps = {}): Express {
  const app = express();
  const llmRouter = deps.llmRouter ?? createLlmRouterFromConfig(config);
  const warmTracker = deps.warmTracker ?? new WarmMatchTracker(config.COMMENTARY_WARM_SECONDS);
  const boostStore = deps.boostStore ?? new PgBoostStore();

  // Render and reverse proxies set X-Forwarded-For; trust the first hop for accurate req.ip.
  app.set('trust proxy', 1);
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
    res.json({
      status: 'ok',
      llm: llmRouter.getPublicStatus(),
      boost
    });
  });

  app.use('/api/admin', createAdminBoostRouter(config, boostStore));

  app.use('/api/auth', createAuthRouter(config));
  app.use('/api/matches', createMatchesRouter(config, { warmTracker }));
  app.use('/api/matches', createPredictionRouter(config));
  app.use(
    '/api/matches',
    createChatRouter(config, {
      ...deps,
      moderation: deps.moderation ?? new ModerationService(llmRouter)
    })
  );
  app.use(
    '/api/matches',
    createAskRouter(config, {
      warmTracker,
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
        if (path.basename(filePath) === 'index.html') {
          res.setHeader('Cache-Control', 'no-cache');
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
