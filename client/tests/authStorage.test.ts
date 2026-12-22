/**
 * Unit tests for auth token localStorage helpers including fault tolerance on storage errors.
 */
import { describe, expect, it } from 'vitest';
import {
  clearStoredToken,
  readStoredToken,
  StorageLike,
  TOKEN_STORAGE_KEY,
  writeStoredToken
} from '../src/auth/storage';

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    }
  };
}

describe('auth/storage', () => {
  it('writes, reads, and clears the auth token', () => {
    const store = makeMemoryStorage();
    expect(readStoredToken(store)).toBeNull();

    writeStoredToken(store, 'jwt-abc-123');
    expect(store.getItem(TOKEN_STORAGE_KEY)).toBe('jwt-abc-123');
    expect(readStoredToken(store)).toBe('jwt-abc-123');

    clearStoredToken(store);
    expect(readStoredToken(store)).toBeNull();
  });

  it('handles null or throwing storage gracefully', () => {
    const throwing: StorageLike = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      }
    };

    expect(readStoredToken(null)).toBeNull();
    expect(readStoredToken(throwing)).toBeNull();
    expect(() => writeStoredToken(throwing, 'tok')).not.toThrow();
    expect(() => clearStoredToken(throwing)).not.toThrow();
  });
});
