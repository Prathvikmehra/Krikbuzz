/**
 * HS256 JWT signing and verification helpers with a 7-day expiry.
 * Keeps token algorithm pinned to HS256 so algorithm-confusion attacks are rejected.
 */
import jwt from 'jsonwebtoken';
import { UserPublic } from '../domain/types';

export interface VerifiedToken {
  sub: string;
}

export function signToken(user: UserPublic, secret: string): string {
  return jwt.sign({ role: user.role }, secret, {
    algorithm: 'HS256',
    expiresIn: '7d',
    subject: user.id
  });
}

export function verifyToken(token: string, secret: string): VerifiedToken | null {
  try {
    const decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });
    if (typeof decoded === 'object' && decoded !== null && typeof decoded.sub === 'string') {
      return { sub: decoded.sub };
    }
    return null;
  } catch {
    return null;
  }
}
