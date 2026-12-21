/**
 * Express application factory used by both the HTTP server and supertest integration tests.
 * Intentionally does NOT start the background simulator so tests remain deterministic.
 */
import path from 'path';
import express, { Express } from 'express';
import helmet from 'helmet';
import { createAuthRouter } from './auth/routes';
import { AppConfig } from './config';
import { AppError, errorMiddleware } from './http/errors';
import { createMatchesRouter } from './matches/routes';

export function createApp(config: AppConfig): Express {
  const app = express();

  // Render and reverse proxies set X-Forwarded-For; trust the first hop for accurate req.ip.
  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          scriptSrc: ["'self'", "'unsafe-inline'"]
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

  app.use('/api/auth', createAuthRouter(config));
  app.use('/api/matches', createMatchesRouter(config));

  app.use('/api', (_req, _res, next) => {
    next(new AppError(404, 'NOT_FOUND', 'API route not found'));
  });

  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.use(errorMiddleware);

  return app;
}
