import { describe, expect, it } from 'vitest';
import {
  accessFailureStatus,
  clearAccessKeyCache,
  getAccessConfig,
  getAccessToken,
  normalizeTeamDomain,
  verifyAccessJwt,
  type AccessConfig,
} from '../../src/lib/auth/access';
import {
  TEST_AUD,
  TEST_KID,
  TEST_TEAM_DOMAIN,
  base64UrlEncode,
  createTestSigningKey,
  signTestJwt,
  validAccessPayload,
} from './helpers/access-jwt';

const NOW = 1_800_000_000;
const config: AccessConfig = { teamDomain: TEST_TEAM_DOMAIN, aud: TEST_AUD };

describe('Cloudflare Access JWT verification', () => {
  it('accepts a correctly signed, current token and reads keys from the certs URL', async () => {
    const key = await createTestSigningKey();
    let requestedUrl = '';
    const token = await signTestJwt({
      payload: await validAccessPayload(NOW),
      privateKey: key.privateKey,
    });

    const result = await verifyAccessJwt(token, config, {
      now: NOW,
      loadKeys: async (certsUrl) => {
        requestedUrl = certsUrl;
        return [key.publicJwk];
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.email).toBe('team@example.com');
    expect(requestedUrl).toBe(`https://${TEST_TEAM_DOMAIN}/cdn-cgi/access/certs`);
  });

  it('accepts an audience array containing the configured tag', async () => {
    const key = await createTestSigningKey();
    const token = await signTestJwt({
      payload: await validAccessPayload(NOW, { aud: ['other-app', TEST_AUD] }),
      privateKey: key.privateKey,
    });
    const result = await verifyAccessJwt(token, config, {
      now: NOW,
      loadKeys: async () => [key.publicJwk],
    });
    expect(result.ok).toBe(true);
  });

  it('rejects missing, malformed, unsupported and unconfigured tokens', async () => {
    expect(await verifyAccessJwt(null, config)).toEqual({ ok: false, reason: 'missing_token' });
    expect(await verifyAccessJwt('   ', config)).toEqual({ ok: false, reason: 'missing_token' });
    expect(await verifyAccessJwt('not-a-jwt', config)).toEqual({ ok: false, reason: 'malformed' });
    expect(await verifyAccessJwt('a.b', config)).toEqual({ ok: false, reason: 'malformed' });
    expect(await verifyAccessJwt('abc', { teamDomain: '', aud: '' })).toEqual({
      ok: false,
      reason: 'not_configured',
    });
    expect(await verifyAccessJwt('abc', { teamDomain: TEST_TEAM_DOMAIN, aud: '' })).toEqual({
      ok: false,
      reason: 'not_configured',
    });

    const key = await createTestSigningKey();
    const payload = await validAccessPayload(NOW);
    // A JWT with `alg: none` has an empty signature segment; it must never reach key lookup.
    const algNone = `${base64UrlEncode(JSON.stringify({ alg: 'none', kid: TEST_KID }))}.${base64UrlEncode(JSON.stringify(payload))}.`;
    expect(await verifyAccessJwt(algNone, config, { now: NOW, loadKeys: async () => [key.publicJwk] })).toEqual({
      ok: false,
      reason: 'malformed',
    });
    const algNoneWithSig = `${base64UrlEncode(JSON.stringify({ alg: 'none', kid: TEST_KID }))}.${base64UrlEncode(JSON.stringify(payload))}.abc`;
    expect(await verifyAccessJwt(algNoneWithSig, config, { now: NOW, loadKeys: async () => [key.publicJwk] })).toEqual({
      ok: false,
      reason: 'unsupported_alg',
    });
    const hs256 = `${base64UrlEncode(JSON.stringify({ alg: 'HS256', kid: TEST_KID }))}.${base64UrlEncode(JSON.stringify(payload))}.sig`;
    expect(await verifyAccessJwt(hs256, config, { now: NOW, loadKeys: async () => [key.publicJwk] })).toEqual({
      ok: false,
      reason: 'unsupported_alg',
    });
  });

  it('rejects expired and not-yet-valid tokens outside clock skew', async () => {
    const key = await createTestSigningKey();
    const loadKeys = async () => [key.publicJwk];

    const expired = await signTestJwt({
      payload: await validAccessPayload(NOW, { exp: NOW - 120, nbf: NOW - 3600 }),
      privateKey: key.privateKey,
    });
    expect(await verifyAccessJwt(expired, config, { now: NOW, loadKeys })).toEqual({
      ok: false,
      reason: 'expired',
    });

    const missingExp = await signTestJwt({
      payload: await validAccessPayload(NOW, { exp: undefined }),
      privateKey: key.privateKey,
    });
    expect(await verifyAccessJwt(missingExp, config, { now: NOW, loadKeys })).toEqual({
      ok: false,
      reason: 'expired',
    });

    const early = await signTestJwt({
      payload: await validAccessPayload(NOW, { nbf: NOW + 120 }),
      privateKey: key.privateKey,
    });
    expect(await verifyAccessJwt(early, config, { now: NOW, loadKeys })).toEqual({
      ok: false,
      reason: 'not_yet_valid',
    });

    // A token expiring within the 60s skew window is still accepted.
    const withinSkew = await signTestJwt({
      payload: await validAccessPayload(NOW, { exp: NOW - 30, nbf: NOW - 3600 }),
      privateKey: key.privateKey,
    });
    const skewResult = await verifyAccessJwt(withinSkew, config, { now: NOW, loadKeys });
    expect(skewResult.ok).toBe(true);
  });

  it('rejects wrong issuer and wrong audience', async () => {
    const key = await createTestSigningKey();
    const loadKeys = async () => [key.publicJwk];

    const wrongIssuer = await signTestJwt({
      payload: await validAccessPayload(NOW, { iss: 'https://other.cloudflareaccess.com' }),
      privateKey: key.privateKey,
    });
    expect(await verifyAccessJwt(wrongIssuer, config, { now: NOW, loadKeys })).toEqual({
      ok: false,
      reason: 'wrong_issuer',
    });

    const wrongAudience = await signTestJwt({
      payload: await validAccessPayload(NOW, { aud: 'another-aud' }),
      privateKey: key.privateKey,
    });
    expect(await verifyAccessJwt(wrongAudience, config, { now: NOW, loadKeys })).toEqual({
      ok: false,
      reason: 'wrong_audience',
    });

    const arrayAudience = await signTestJwt({
      payload: await validAccessPayload(NOW, { aud: ['a', 'b'] }),
      privateKey: key.privateKey,
    });
    expect(await verifyAccessJwt(arrayAudience, config, { now: NOW, loadKeys })).toEqual({
      ok: false,
      reason: 'wrong_audience',
    });
  });

  it('rejects tampered payloads, bad signatures, unknown keys and unavailable certs', async () => {
    const key = await createTestSigningKey();
    const loadKeys = async () => [key.publicJwk];
    const token = await signTestJwt({
      payload: await validAccessPayload(NOW),
      privateKey: key.privateKey,
    });
    const [header, , signature] = token.split('.');

    const tamperedPayload = base64UrlEncode(
      JSON.stringify(await validAccessPayload(NOW, { aud: 'attacker' })),
    );
    const tampered = `${header}.${tamperedPayload}.${signature}`;
    expect(await verifyAccessJwt(tampered, config, { now: NOW, loadKeys })).toEqual({
      ok: false,
      reason: 'bad_signature',
    });

    const firstChar = signature!.charAt(0);
    const flippedSig = `${firstChar === 'A' ? 'B' : 'A'}${signature!.slice(1)}`;
    const badSig = `${header}.${token.split('.')[1]}.${flippedSig}`;
    expect(await verifyAccessJwt(badSig, config, { now: NOW, loadKeys })).toEqual({
      ok: false,
      reason: 'bad_signature',
    });

    const otherKey = await createTestSigningKey('other-kid');
    const unknownKid = await signTestJwt({
      payload: await validAccessPayload(NOW),
      privateKey: otherKey.privateKey,
      header: { alg: 'RS256', typ: 'JWT', kid: 'missing-kid' },
    });
    expect(await verifyAccessJwt(unknownKid, config, { now: NOW, loadKeys })).toEqual({
      ok: false,
      reason: 'unknown_key',
    });

    expect(
      await verifyAccessJwt(token, config, {
        now: NOW,
        loadKeys: async () => {
          throw new Error('network down');
        },
      }),
    ).toEqual({ ok: false, reason: 'jwks_unavailable' });
  });

  it('caches fetched certs by URL and supports clearing the cache', async () => {
    clearAccessKeyCache();
    const key = await createTestSigningKey();
    const token = await signTestJwt({
      payload: await validAccessPayload(NOW),
      privateKey: key.privateKey,
    });
    const calls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ keys: [key.publicJwk] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      expect((await verifyAccessJwt(token, config, { now: NOW })).ok).toBe(true);
      expect((await verifyAccessJwt(token, config, { now: NOW })).ok).toBe(true);
      expect(calls).toEqual([`https://${TEST_TEAM_DOMAIN}/cdn-cgi/access/certs`]);

      clearAccessKeyCache();
      expect((await verifyAccessJwt(token, config, { now: NOW })).ok).toBe(true);
      expect(calls).toHaveLength(2);
    } finally {
      globalThis.fetch = originalFetch;
      clearAccessKeyCache();
    }
  });
});

describe('Access helpers', () => {
  it('reads the token from the assertion header first, then the cookie', () => {
    const headerToken = new Headers({ 'cf-access-jwt-assertion': '  header-token  ' });
    expect(getAccessToken(headerToken)).toBe('header-token');

    expect(getAccessToken(new Headers())).toBeNull();
    expect(getAccessToken(new Headers({ cookie: 'other=1; CF_Authorization=cookie-token; x=2' }))).toBe(
      'cookie-token',
    );
    expect(getAccessToken(new Headers({ cookie: 'CF_Authorization=' }))).toBeNull();
    expect(
      getAccessToken(
        new Headers({ 'cf-access-jwt-assertion': 'header-token', cookie: 'CF_Authorization=cookie-token' }),
      ),
    ).toBe('header-token');
  });

  it('normalises the team domain and reads config', () => {
    expect(normalizeTeamDomain('https://team.cloudflareaccess.com/')).toBe('team.cloudflareaccess.com');
    expect(normalizeTeamDomain(' http://team.cloudflareaccess.com// ')).toBe('team.cloudflareaccess.com');
    expect(getAccessConfig({ ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com/', ACCESS_AUD: ' aud ' })).toEqual({
      teamDomain: 'team.cloudflareaccess.com',
      aud: 'aud',
    });
    expect(getAccessConfig({})).toEqual({ teamDomain: '', aud: '' });
  });

  it('maps failures to status codes and fails closed when unconfigured', () => {
    expect(accessFailureStatus('not_configured')).toBe(503);
    expect(accessFailureStatus('jwks_unavailable')).toBe(503);
    expect(accessFailureStatus('missing_token')).toBe(401);
    expect(accessFailureStatus('wrong_audience')).toBe(401);
  });
});
