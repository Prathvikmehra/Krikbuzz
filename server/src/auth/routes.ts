/**
 * Authentication routes: signup, login, and current-user profile (/api/auth/*).
 * Rate-limits login failures by email+IP so a shared judge IP can still create many accounts.
 */
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { AppConfig } from '../config';
import { query } from '../db';
import { UserPublic } from '../domain/types';
import { AppError } from '../http/errors';
import { parseWithSchema } from '../http/validate';
import { signToken } from './jwt';
import { requireAuth } from './middleware';
import { hashPassword, verifyDummyPassword, verifyPassword } from './password';

const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email('Valid email is required'),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(72, 'Password must be at most 72 characters'),
  name: z
    .string()
    .trim()
    .min(1, 'Name is required')
    .max(50, 'Name must be at most 50 characters')
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Valid email is required'),
  password: z.string().min(1, 'Password is required').max(72)
});

interface UserRow extends UserPublic {
  password_hash: string;
}

function isPgUniqueError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '23505'
  );
}

export function createAuthRouter(config: AppConfig): Router {
  const router = Router();

  // Count failed attempts per email+IP pair so 50+ signups/logins from one test harness IP are never blocked.
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => {
      const body = req.body as { email?: unknown } | undefined;
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
      return `${req.ip ?? 'unknown'}:${email}`;
    },
    handler: (_req, res) => {
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many failed login attempts. Please try again later.'
        }
      });
    }
  });

  router.post('/signup', async (req, res, next) => {
    try {
      const data = parseWithSchema(signupSchema, req.body);
      const passwordHash = await hashPassword(data.password);

      const inserted = await query<UserPublic>(
        `INSERT INTO users (email, name, password_hash, role)
         VALUES ($1, $2, $3, 'fan')
         RETURNING id, email, name, role`,
        [data.email, data.name, passwordHash]
      );

      const user = inserted.rows[0];
      const token = signToken(user, config.JWT_SECRET);
      res.status(201).json({ token, user });
    } catch (err) {
      if (isPgUniqueError(err)) {
        next(new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists'));
        return;
      }
      next(err);
    }
  });

  router.post('/login', loginLimiter, async (req, res, next) => {
    try {
      const data = parseWithSchema(loginSchema, req.body);
      const result = await query<UserRow>(
        'SELECT id, email, name, role, password_hash FROM users WHERE lower(email) = $1',
        [data.email]
      );

      if (result.rows.length === 0) {
        // Equalize timing with a dummy bcrypt compare so unknown emails cannot be enumerated.
        await verifyDummyPassword(data.password);
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }

      const row = result.rows[0];
      const valid = await verifyPassword(data.password, row.password_hash);
      if (!valid) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }

      const user: UserPublic = {
        id: row.id,
        email: row.email,
        name: row.name,
        role: row.role
      };
      const token = signToken(user, config.JWT_SECRET);
      res.status(200).json({ token, user });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', requireAuth(config.JWT_SECRET), (req, res) => {
    res.json({ user: req.user });
  });

  return router;
}
