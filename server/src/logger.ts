/**
 * Structured Pino logger for the server.
 * Silences verbose logs during tests and redacts sensitive fields so secrets never leak.
 */
import pino from 'pino';

export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
  redact: {
    paths: ['password', 'ADMIN_PASSWORD', 'authorization', 'req.headers.authorization'],
    remove: true
  }
});
