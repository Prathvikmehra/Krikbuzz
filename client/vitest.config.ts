/**
 * Vitest configuration for pure client unit tests (reducer, backoff, formatting, score parity).
 * Shares the @domain alias so client tests verify parity against server scoring and generator logic.
 */
import path from 'path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@domain': path.resolve(__dirname, '../server/src/domain')
    }
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts']
  }
});
