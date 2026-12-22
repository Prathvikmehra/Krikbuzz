/**
 * Express authentication and role-authorization middlewares.
 * Reloads the user from PostgreSQL on every request so role changes and deletions take effect immediately.
 */
import { NextFunction, Request, Response } from 'express';
import { query } from '../db';
import { UserPublic, UserRole } from '../domain/types';
import { AppError } from '../http/errors';
import { verifyToken } from './jwt';

declare global {
  namespace Express {
    interface Request {
      user?: UserPublic;
    }
  }
}

export function requireAuth(jwtSecret: string) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const header = req.headers.authorization;
      if (!header || !header.startsWith('Bearer ')) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
      }
      const token = header.slice('Bearer '.length).trim();
      if (!token) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
      }

      const payload = verifyToken(token, jwtSecret);
      if (!payload) {
        throw new AppError(401, 'UNAUTHORIZED', 'Invalid or expired token');
      }

      const userRes = await query<UserPublic>(
        'SELECT id, email, name, role FROM users WHERE id = $1',
        [payload.sub]
      );
      if (userRes.rows.length === 0) {
        throw new AppError(401, 'UNAUTHORIZED', 'User no longer exists');
      }

      req.user = userRes.rows[0];
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function optionalAuth(jwtSecret: string) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const header = req.headers.authorization;
      if (!header || !header.startsWith('Bearer ')) {
        next();
        return;
      }
      const token = header.slice('Bearer '.length).trim();
      if (!token) {
        next();
        return;
      }

      const payload = verifyToken(token, jwtSecret);
      if (!payload) {
        next();
        return;
      }

      const userRes = await query<UserPublic>(
        'SELECT id, email, name, role FROM users WHERE id = $1',
        [payload.sub]
      );
      if (userRes.rows.length > 0) {
        req.user = userRes.rows[0];
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireRole(role: UserRole) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
      return;
    }
    if (req.user.role !== role) {
      next(new AppError(403, 'FORBIDDEN', 'Insufficient permissions'));
      return;
    }
    next();
  };
}
