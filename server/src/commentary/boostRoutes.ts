/**
 * Admin endpoints to temporarily turn on COMMENTARY_MODE='all' for the demo match.
 * Enforces admin RBAC, strict 1..20 integer minutes validation, and multi-instance DB sync.
 */
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth/middleware';
import { AppConfig } from '../config';
import { parseWithSchema } from '../http/validate';
import { BoostStore } from './boostRepo';

const boostBodySchema = z.object({
  minutes: z.number().int().min(1).max(20)
});

export function createAdminBoostRouter(config: AppConfig, boostStore: BoostStore): Router {
  const router = Router();
  const auth = requireAuth(config.JWT_SECRET);
  const adminOnly = requireRole('admin');

  router.post('/commentary-boost', auth, adminOnly, async (req, res, next) => {
    try {
      const { minutes } = parseWithSchema(boostBodySchema, req.body);
      const boost = await boostStore.setBoostMinutes('demo', minutes);
      res.json({ boost });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/commentary-boost', auth, adminOnly, async (_req, res, next) => {
    try {
      const boost = await boostStore.clearBoost('demo');
      res.json({ boost });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
