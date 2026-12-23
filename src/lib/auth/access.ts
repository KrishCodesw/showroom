/**
 * Cloudflare Access JWT verification for admin routes.
 *
 * Access adds a signed RS256 JWT in the `Cf-Access-Jwt-Assertion` header (and
 * a `CF_Authorization` cookie). Every admin page and API route checks it in
 * the Worker; if the team domain or audience is not configured, admin is
 * closed rather than open.
 */

export interface AccessConfig {
  teamDomain: string;
  aud: string;
}

export type AccessFailureReason =
  | 'not_configured'
  | 'missing_token'
  | 'malformed'
  | 'unsupported_alg'
  | 'unknown_key'
  | 'bad_signature'
  | 'expired'
  | 'not_yet_valid'
  | 'wrong_audience'
  | 'wrong_issuer'
  | 'jwks_unavailable';

export type AccessResult =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; reason: AccessFailureReason };

export interface AccessJwtPayload {
  aud?: string | string[];
  iss?: string;
  exp?: number;
  nbf?: number;
  iat?: number;
  sub?: string;
  email?: string;
  [key: string]: unknown;
}

interface JwtParts {
  header: { alg?: string; kid?: string; typ?: string };
  payload: AccessJwtPayload;
  signingInput: string;
  signature: Uint8Array<ArrayBuffer>;
}

export interface VerifyOptions {
  now?: number;
  /** Test seam: supply keys directly instead of fetching the Access certs URL. */
  loadKeys?: (certsUrl: string) => Promise<JsonWebKey[]>;
}

const KEY_TTL_MS = 5 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 60;

const keyCache = new Map<string, { keys: JsonWebKey[]; fetchedAt: number }>();

export function clearAccessKeyCache(): void {
  keyCache.clear();
}

export function normalizeTeamDomain(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
}

export function getAccessConfig(env: {
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
}): AccessConfig {
  return {
    teamDomain: normalizeTeamDomain(env.ACCESS_TEAM_DOMAIN ?? ''),
    aud: (env.ACCESS_AUD ?? '').trim(),
  };
}

/** Reads the Access JWT from the assertion header first, then the cookie. */
export function getAccessToken(headers: Headers): string | null {
  const assertion = headers.get('cf-access-jwt-assertion');
  if (assertion && assertion.trim() !== '') return assertion.trim();

  const cookieHeader = headers.get('cookie');
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    const name = part.slice(0, separator).trim();
    if (name !== 'CF_Authorization') continue;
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

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function decodeSegment(segment: string): unknown {
  const bytes = base64UrlToBytes(segment);
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

function decodeJwt(token: string): JwtParts | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  if (!encodedHeader || !encodedPayload || !encodedSignature) return null;
  try {
    const header = decodeSegment(encodedHeader) as JwtParts['header'];
    const payload = decodeSegment(encodedPayload) as AccessJwtPayload;
    if (!header || typeof header !== 'object') return null;
    if (!payload || typeof payload !== 'object') return null;
    return {
      header,
      payload,
      signingInput: `${encodedHeader}.${encodedPayload}`,
      signature: base64UrlToBytes(encodedSignature),
    };
  } catch {
    return null;
  }
}

async function fetchAccessKeys(certsUrl: string): Promise<JsonWebKey[]> {
  const cached = keyCache.get(certsUrl);
  if (cached && Date.now() - cached.fetchedAt < KEY_TTL_MS) return cached.keys;

  const response = await fetch(certsUrl, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`Access certs request failed with ${response.status}`);
  const body = (await response.json()) as { keys?: unknown };
  if (!Array.isArray(body.keys)) throw new Error('Access certs response has no keys');
  const keys = body.keys.filter(
    (key): key is JsonWebKey =>
      Boolean(key) && typeof key === 'object' && (key as JsonWebKey).kty === 'RSA',
  );
  if (keys.length === 0) throw new Error('Access certs response has no RSA keys');
  keyCache.set(certsUrl, { keys, fetchedAt: Date.now() });
  return keys;
}

function audienceMatches(aud: AccessJwtPayload['aud'], expected: string): boolean {
  if (typeof aud === 'string') return aud === expected;
  if (Array.isArray(aud)) return aud.some((value) => value === expected);
  return false;
}

export async function verifyAccessJwt(
  token: string | null | undefined,
  config: AccessConfig,
  options: VerifyOptions = {},
): Promise<AccessResult> {
  if (!config.teamDomain || !config.aud) return { ok: false, reason: 'not_configured' };
  if (!token || token.trim() === '') return { ok: false, reason: 'missing_token' };

  const parts = decodeJwt(token.trim());
  if (!parts) return { ok: false, reason: 'malformed' };

  if (parts.header.alg !== 'RS256') return { ok: false, reason: 'unsupported_alg' };
  const kid = parts.header.kid;
  if (typeof kid !== 'string' || kid === '') return { ok: false, reason: 'unknown_key' };

  const domain = config.teamDomain;
  const certsUrl = `https://${domain}/cdn-cgi/access/certs`;
  let keys: JsonWebKey[];
  try {
    keys = options.loadKeys ? await options.loadKeys(certsUrl) : await fetchAccessKeys(certsUrl);
  } catch {
    return { ok: false, reason: 'jwks_unavailable' };
  }

  const jwk = keys.find((key) => (key as JsonWebKey & { kid?: string }).kid === kid);
  if (!jwk) return { ok: false, reason: 'unknown_key' };

  let valid: boolean;
  try {
    const key = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const signingInput = new TextEncoder().encode(parts.signingInput);
    valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      parts.signature,
      signingInput,
    );
  } catch {
    return { ok: false, reason: 'bad_signature' };
  }
  if (!valid) return { ok: false, reason: 'bad_signature' };

  const payload = parts.payload;
  const now = options.now ?? Math.floor(Date.now() / 1000);

  if (payload.iss !== `https://${domain}`) return { ok: false, reason: 'wrong_issuer' };
  if (!audienceMatches(payload.aud, config.aud)) return { ok: false, reason: 'wrong_audience' };

  if (typeof payload.exp !== 'number' || payload.exp + CLOCK_SKEW_SECONDS < now) {
    return { ok: false, reason: 'expired' };
  }
  if (typeof payload.nbf === 'number' && payload.nbf - CLOCK_SKEW_SECONDS > now) {
    return { ok: false, reason: 'not_yet_valid' };
  }

  return { ok: true, payload };
}

export function accessFailureStatus(reason: AccessFailureReason): 401 | 403 | 503 {
  if (reason === 'not_configured' || reason === 'jwks_unavailable') return 503;
  return 401;
}
