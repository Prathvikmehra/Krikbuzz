/**
 * Zod request validation helper.
 * Turns schema validation errors into consistent 400 VALIDATION_ERROR AppErrors.
 */
import { z } from 'zod';
import { AppError } from './errors';

export function parseWithSchema<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message
    }));
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request data', details);
  }
  return result.data;
}
