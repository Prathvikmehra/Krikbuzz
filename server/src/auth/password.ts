/**
 * Password hashing and verification helpers using native bcrypt.
 * Native bcrypt offloads hashing to libuv worker threads so it never blocks live ball ticks.
 */
import bcrypt from 'bcrypt';

const SALT_ROUNDS = 10;

// Pre-computed bcrypt hash used to run a constant-cost compare when an email is unknown.
const DUMMY_PASSWORD_HASH =
  '$2b$10$C6UzMDM.H6dfI/f/IKcEeO6q8R9X5nQxY6P7mL5N1xG3R6bG0Y7e2';

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, SALT_ROUNDS);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

export async function verifyDummyPassword(plain: string): Promise<void> {
  await bcrypt.compare(plain, DUMMY_PASSWORD_HASH);
}
