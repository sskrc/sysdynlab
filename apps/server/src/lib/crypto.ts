import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function hmac(secret: string, purpose: string, data: string): string {
  return createHmac('sha256', `${purpose}:${secret}`).update(data).digest('base64url');
}

/** A value derived from `data` that only the server can compute (HMAC for one purpose). */
export function deriveToken(secret: string, purpose: string, data: string): string {
  return hmac(secret, purpose, data);
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Compact signed token: base64url(JSON payload) + "." + HMAC.
 * `purpose` separates keys for different token kinds (collab, oidc state, ...).
 * The payload must contain `exp` (unix seconds).
 */
export function signToken<T extends { exp: number }>(secret: string, purpose: string, payload: T): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${hmac(secret, purpose, body)}`;
}

export function verifyToken<T extends { exp: number }>(secret: string, purpose: string, token: string | undefined | null): T | null {
  if (!token || typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!safeEqual(sig, hmac(secret, purpose, body))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
    if (typeof payload.exp !== 'number' || payload.exp * 1000 < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}
