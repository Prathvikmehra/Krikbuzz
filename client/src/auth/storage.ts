/**
 * Safe localStorage token persistence helpers for client authentication.
 * Isolated from DOM globals via a StorageLike interface so unit tests run cleanly in Node.
 */
export const TOKEN_STORAGE_KEY = 'krikbuzz_auth_token';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function readStoredToken(storage: StorageLike | null | undefined): string | null {
  if (!storage) return null;
  try {
    const val = storage.getItem(TOKEN_STORAGE_KEY);
    return val && val.trim().length > 0 ? val : null;
  } catch {
    return null;
  }
}

export function writeStoredToken(storage: StorageLike | null | undefined, token: string): void {
  if (!storage) return;
  try {
    storage.setItem(TOKEN_STORAGE_KEY, token);
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

export function clearStoredToken(storage: StorageLike | null | undefined): void {
  if (!storage) return;
  try {
    storage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}
