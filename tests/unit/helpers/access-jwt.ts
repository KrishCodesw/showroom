/** Test helpers for signing RS256 Cloudflare Access-style JWTs with Web Crypto. */

export const TEST_KID = 'test-key-1';
export const TEST_TEAM_DOMAIN = 'team.cloudflareaccess.com';
export const TEST_AUD = 'aud-123';
export const TEST_ISSUER = `https://${TEST_TEAM_DOMAIN}`;

export function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export interface TestPublicJwk extends JsonWebKey {
  kid: string;
  alg: string;
  use: string;
}

export interface TestSigningKey {
  privateKey: CryptoKey;
  publicJwk: TestPublicJwk;
}

export async function createTestSigningKey(kid: string = TEST_KID): Promise<TestSigningKey> {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return {
    privateKey: pair.privateKey,
    publicJwk: { ...publicJwk, kid, alg: 'RS256', use: 'sig' },
  };
}

export interface SignedJwtOptions {
  payload: Record<string, unknown>;
  privateKey: CryptoKey;
  header?: Record<string, unknown>;
}

export async function signTestJwt({
  payload,
  privateKey,
  header = { alg: 'RS256', typ: 'JWT', kid: TEST_KID },
}: SignedJwtOptions): Promise<string> {
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

export async function validAccessPayload(
  nowSeconds: number,
  overrides: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  return {
    iss: TEST_ISSUER,
    aud: TEST_AUD,
    sub: 'user-123',
    email: 'team@example.com',
    iat: nowSeconds - 10,
    nbf: nowSeconds - 10,
    exp: nowSeconds + 3600,
    ...overrides,
  };
}
