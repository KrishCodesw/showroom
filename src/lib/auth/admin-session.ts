/**
 * Worker-managed admin sessions (password mode).
 *
 * Used when Cloudflare Access is not configured. The session cookie is a
 * stateless HMAC-signed token whose key is derived from the admin password, so
 * rotating the password invalidates every existing session. The password
 * itself is never stored in the cookie or anywhere in the app.
 */

export const ADMIN_SESSION_COOKIE = 'bath_admin_session';
export const ADMIN_SESSION_TTL_SECONDS = 24 * 60 * 60;
export const ADMIN_PASSWORD_MIN_LENGTH = 16;
export const ADMIN_LOGIN_RATE_LIMIT_MAX = 10;
export const ADMIN_LOGIN_RATE_LIMIT_WINDOW_SECONDS = 10 * 60;

const SESSION_VERSION = 'v1';
const COOKIE_ATTRIBUTES = 'Path=/; HttpOnly; Secure; SameSite=Strict';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface AdminSessionPayload {
  iat: number;
  exp: number;
}

export type AdminSessionFailureReason =
  | 'missing_session'
  | 'invalid_session'
  | 'session_expired';

export type AdminSessionResult =
  | { ok: true; payload: AdminSessionPayload }
  | { ok: false; reason: AdminSessionFailureReason };

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** A usable password is at least 16 non-padding characters long. */
export function isAdminPasswordUsable(password: unknown): password is string {
  return typeof password === 'string' && password.trim().length >= ADMIN_PASSWORD_MIN_LENGTH;
}

async function sessionKey(password: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(`bath-admin-session:${SESSION_VERSION}:${password}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function createAdminSessionToken(
  password: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<string> {
  const payload: AdminSessionPayload = {
    iat: nowSeconds,
    exp: nowSeconds + ADMIN_SESSION_TTL_SECONDS,
  };
  const encodedPayload = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const signingInput = `${SESSION_VERSION}.${encodedPayload}`;
  const key = await sessionKey(password);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(signingInput));
  return `${signingInput}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

export async function verifyAdminSession(
  token: string | null | undefined,
  password: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<AdminSessionResult> {
  if (!token) return { ok: false, reason: 'missing_session' };

  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== SESSION_VERSION) {
    return { ok: false, reason: 'invalid_session' };
  }
  const encodedPayload = parts[1] ?? '';
  const encodedSignature = parts[2] ?? '';
  if (!encodedPayload || !encodedSignature) {
    return { ok: false, reason: 'invalid_session' };
  }

  let signature: Uint8Array<ArrayBuffer>;
  try {
    signature = base64UrlToBytes(encodedSignature);
  } catch {
    return { ok: false, reason: 'invalid_session' };
  }

  let valid: boolean;
  try {
    const key = await sessionKey(password);
    valid = await crypto.subtle.verify(
      'HMAC',
      key,
      signature,
      encoder.encode(`${SESSION_VERSION}.${encodedPayload}`),
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: 'invalid_session' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(base64UrlToBytes(encodedPayload))) as unknown;
  } catch {
    return { ok: false, reason: 'invalid_session' };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, reason: 'invalid_session' };
  }

  const { iat, exp } = parsed as { iat?: unknown; exp?: unknown };
  if (
    typeof iat !== 'number' ||
    typeof exp !== 'number' ||
    !Number.isFinite(iat) ||
    !Number.isFinite(exp) ||
    exp <= iat
  ) {
    return { ok: false, reason: 'invalid_session' };
  }
  if (exp <= nowSeconds) return { ok: false, reason: 'session_expired' };

  return { ok: true, payload: { iat, exp } };
}

/** Reads the admin session token from the request Cookie header. */
export function getAdminSessionToken(headers: Headers): string | null {
  const cookieHeader = headers.get('cookie');
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() !== ADMIN_SESSION_COOKIE) continue;
    const value = part.slice(separator + 1).trim();
    if (value === '') return null;
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return null;
}

export function serializeAdminSessionCookie(token: string): string {
  return `${ADMIN_SESSION_COOKIE}=${token}; ${COOKIE_ATTRIBUTES}; Max-Age=${ADMIN_SESSION_TTL_SECONDS}`;
}

export function serializeClearAdminSessionCookie(): string {
  return `${ADMIN_SESSION_COOKIE}=; ${COOKIE_ATTRIBUTES}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

/**
 * Constant-time password comparison. Both inputs are hashed first so the
 * comparison loop always runs over the same length.
 */
export async function verifyAdminPassword(candidate: string, expected: string): Promise<boolean> {
  const [candidateDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(candidate)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  const a = new Uint8Array(candidateDigest);
  const b = new Uint8Array(expectedDigest);
  let difference = a.length ^ b.length;
  for (let index = 0; index < a.length; index += 1) {
    difference |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return difference === 0;
}
