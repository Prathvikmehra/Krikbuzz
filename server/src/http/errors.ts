/**
 * Application error type and centralized Express error-handling middleware.
 * Formats all errors as { error: { code, message, details? } } and never leaks stack traces.
 */
import { NextFunction, Request, Response } from 'express';
import { logger } from '../logger';

export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function errorMiddleware(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof AppError) {
    const payload: { error: { code: string; message: string; details?: unknown } } = {
      error: {
        code: err.code,
        message: err.message
      }
    };
    if (err.details !== undefined) {
      payload.error.details = err.details;
    }
    res.status(err.status).json(payload);
    return;
  }

  // Handle malformed JSON bodies rejected by express.json() as 400 rather than 500.
  if (
    err instanceof SyntaxError &&
    'status' in err &&
    (err as { status?: number }).status === 400
  ) {
    res.status(400).json({
      error: {
        code: 'INVALID_JSON',
        message: 'Malformed JSON request body'
      }
    });
    return;
  }

  logger.error({ err }, 'Unhandled request error');
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Internal server error'
    }
  });
}
