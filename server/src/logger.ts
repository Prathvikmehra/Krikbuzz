/**
 * Structured Pino logger for the server.
 * Silences verbose logs during tests and redacts sensitive fields so secrets never leak.
 */
import pino from 'pino';

export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
  redact: {
    paths: [
      'password',
      'passwordHash',
      'password_hash',
      'token',
      'ADMIN_PASSWORD',
      'JUDGE_ADMIN_PASSWORD',
      'JWT_SECRET',
      'GROQ_API_KEY',
      'GEMINI_API_KEY',
      'VAPID_PRIVATE_KEY',
      'DATABASE_URL',
      'REDIS_URL',
      'authorization',
      'req.headers.authorization'
    ],
    remove: true
  }
});
