import { beforeEach, describe, expect, it } from 'vitest';
import {
  ADMIN_LOGIN_RATE_LIMIT_MAX,
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_TTL_SECONDS,
  createAdminSessionToken,
  getAdminSessionToken,
  isAdminPasswordUsable,
  serializeAdminSessionCookie,
  serializeClearAdminSessionCookie,
  verifyAdminPassword,
  verifyAdminSession,
} from '../../src/lib/auth/admin-session';
import { authenticateAdmin, getAdminAuthMode } from '../../src/worker/admin-auth';
import { adminAuthRoutes, renderAdminLoginPage } from '../../src/worker/admin-login';
import { resetRateLimits } from '../../src/worker/rate-limit';
import type { AppBindings } from '../../src/worker/types';

const PASSWORD = 'admin-password-for-tests-2026';
const WRONG_PASSWORD = 'wrong-admin-password-2026';
const NOW = 1_800_000_000;
const ORIGIN = 'https://store.test';

function bindings(overrides: Record<string, unknown> = {}): AppBindings {
  return {
    ADMIN_PASSWORD: PASSWORD,
    PUBLIC_SITE_URL: ORIGIN,
    STORE_NAME: 'Bath Studio',
    ...overrides,
  } as unknown as AppBindings;
}

function loginRequest(
  password: string,
  options: {
    env?: AppBindings;
    origin?: string | null;
    ip?: string;
  } = {},
): [string, RequestInit, AppBindings] {
  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    'cf-connecting-ip': options.ip ?? '198.51.100.10',
  };
  if (options.origin !== null) headers.origin = options.origin ?? ORIGIN;
  return [
    `${ORIGIN}/admin/login`,
    {
      method: 'POST',
      headers,
      body: new URLSearchParams({ password }).toString(),
    },
    options.env ?? bindings(),
  ];
}

async function postLogin(
  password: string,
  options: { env?: AppBindings; origin?: string | null; ip?: string } = {},
): Promise<Response> {
  const [url, init, env] = loginRequest(password, options);
  return adminAuthRoutes.request(url, init, env);
}

async function sessionCookie(options: { env?: AppBindings; ip?: string } = {}): Promise<string> {
  const response = await postLogin(PASSWORD, {
    env: options.env,
    ip: options.ip ?? '198.51.100.11',
  });
  expect(response.status).toBe(303);
  const setCookie = response.headers.get('set-cookie') ?? '';
  return setCookie.split(';')[0]!;
}

beforeEach(() => {
  resetRateLimits();
});

describe('admin session tokens', () => {
  it('verifies a fresh token and reports expiry at the 24-hour boundary', async () => {
    const token = await createAdminSessionToken(PASSWORD, NOW);
    expect(token.startsWith('v1.')).toBe(true);

    const verified = await verifyAdminSession(token, PASSWORD, NOW + 60);
    expect(verified).toEqual({
      ok: true,
      payload: { iat: NOW, exp: NOW + ADMIN_SESSION_TTL_SECONDS },
    });

    expect(
      await verifyAdminSession(token, PASSWORD, NOW + ADMIN_SESSION_TTL_SECONDS - 1),
    ).toMatchObject({ ok: true });
    expect(await verifyAdminSession(token, PASSWORD, NOW + ADMIN_SESSION_TTL_SECONDS)).toEqual({
      ok: false,
      reason: 'session_expired',
    });
  });

  it('rejects missing, malformed, tampered and wrong-password tokens', async () => {
    const token = await createAdminSessionToken(PASSWORD, NOW);
    const [version, payload, signature] = token.split('.') as [string, string, string];

    expect(await verifyAdminSession(null, PASSWORD, NOW)).toEqual({
      ok: false,
      reason: 'missing_session',
    });
    expect(await verifyAdminSession('', PASSWORD, NOW)).toEqual({
      ok: false,
      reason: 'missing_session',
    });
    for (const malformed of ['not-a-token', `${version}.${payload}`, `v2.${payload}.${signature}`]) {
      expect(await verifyAdminSession(malformed, PASSWORD, NOW)).toEqual({
        ok: false,
        reason: 'invalid_session',
      });
    }

    const tamperedSignature = `${signature.startsWith('A') ? 'B' : 'A'}${signature.slice(1)}`;
    expect(
      await verifyAdminSession(`${version}.${payload}.${tamperedSignature}`, PASSWORD, NOW),
    ).toEqual({ ok: false, reason: 'invalid_session' });

    const tamperedPayload = `${payload.slice(0, -1)}${payload.endsWith('A') ? 'B' : 'A'}`;
    expect(
      await verifyAdminSession(`${version}.${tamperedPayload}.${signature}`, PASSWORD, NOW),
    ).toEqual({ ok: false, reason: 'invalid_session' });

    // Rotating the password invalidates every session signed with the old one.
    expect(await verifyAdminSession(token, 'another-admin-password-2026', NOW)).toEqual({
      ok: false,
      reason: 'invalid_session',
    });
  });

  it('serializes and reads the HttpOnly, Secure, SameSite=Strict cookie', () => {
    const token = 'v1.payload.signature';
    const serialized = serializeAdminSessionCookie(token);
    expect(serialized).toBe(
      `${ADMIN_SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${ADMIN_SESSION_TTL_SECONDS}`,
    );

    const cleared = serializeClearAdminSessionCookie();
    expect(cleared).toContain(`${ADMIN_SESSION_COOKIE}=;`);
    expect(cleared).toContain('Path=/; HttpOnly; Secure; SameSite=Strict');
    expect(cleared).toContain('Max-Age=0');
    expect(cleared).toContain('Expires=Thu, 01 Jan 1970 00:00:00 GMT');

    expect(
      getAdminSessionToken(
        new Headers({ cookie: `theme=light; ${ADMIN_SESSION_COOKIE}=${token}; other=1` }),
      ),
    ).toBe(token);
    expect(getAdminSessionToken(new Headers({ cookie: 'theme=light' }))).toBeNull();
    expect(getAdminSessionToken(new Headers())).toBeNull();
    expect(getAdminSessionToken(new Headers({ cookie: `${ADMIN_SESSION_COOKIE}=` }))).toBeNull();
  });

  it('checks password usability and compares passwords without leaking length', async () => {
    expect(isAdminPasswordUsable(PASSWORD)).toBe(true);
    expect(isAdminPasswordUsable('short')).toBe(false);
    expect(isAdminPasswordUsable('')).toBe(false);
    expect(isAdminPasswordUsable(' '.repeat(24))).toBe(false);
    expect(isAdminPasswordUsable(undefined)).toBe(false);
    expect(isAdminPasswordUsable(1234567890)).toBe(false);

    expect(await verifyAdminPassword(PASSWORD, PASSWORD)).toBe(true);
    expect(await verifyAdminPassword(WRONG_PASSWORD, PASSWORD)).toBe(false);
    expect(await verifyAdminPassword('short', PASSWORD)).toBe(false);
  });

  it('renders the login page as noindex and escapes the store name', () => {
    const html = renderAdminLoginPage({ storeName: '<b>Shop & Co</b>', error: 'Wrong <pw>' });
    expect(html).toContain('&lt;b&gt;Shop &amp; Co&lt;/b&gt;');
    expect(html).not.toContain('<b>Shop & Co</b>');
    expect(html).toContain('Wrong &lt;pw&gt;');
    expect(html).toContain('name="robots" content="noindex, nofollow"');
    expect(html).toContain('action="/admin/login"');
    expect(html).toContain('autocomplete="current-password"');
    expect(html).toContain('data-admin-login');
  });
});

describe('authenticateAdmin with password mode', () => {
  it('fails closed when neither Access nor a usable password is configured', async () => {
    for (const env of [
      undefined,
      {},
      { ADMIN_PASSWORD: '' },
      { ADMIN_PASSWORD: 'short' },
      { ADMIN_PASSWORD: ' '.repeat(24) },
    ]) {
      expect(getAdminAuthMode(env)).toBe('unconfigured');
      expect(await authenticateAdmin(new Request(`${ORIGIN}/admin`), env)).toEqual({
        ok: false,
        status: 503,
        reason: 'not_configured',
      });
    }
  });

  it('accepts a valid password session and rejects missing, tampered and expired cookies', async () => {
    const env = { ADMIN_PASSWORD: PASSWORD };
    expect(getAdminAuthMode(env)).toBe('password');

    expect(await authenticateAdmin(new Request(`${ORIGIN}/admin`), env)).toEqual({
      ok: false,
      status: 401,
      reason: 'missing_session',
    });

    const token = await createAdminSessionToken(PASSWORD);
    const valid = await authenticateAdmin(
      new Request(`${ORIGIN}/admin`, { headers: { cookie: `${ADMIN_SESSION_COOKIE}=${token}` } }),
      env,
    );
    expect(valid).toEqual({ ok: true, mode: 'password' });

    const tampered = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    expect(
      await authenticateAdmin(
        new Request(`${ORIGIN}/admin`, {
          headers: { cookie: `${ADMIN_SESSION_COOKIE}=${tampered}` },
        }),
        env,
      ),
    ).toEqual({ ok: false, status: 401, reason: 'invalid_session' });

    const expiredToken = await createAdminSessionToken(
      PASSWORD,
      Math.floor(Date.now() / 1000) - ADMIN_SESSION_TTL_SECONDS - 5,
    );
    expect(
      await authenticateAdmin(
        new Request(`${ORIGIN}/admin`, {
          headers: { cookie: `${ADMIN_SESSION_COOKIE}=${expiredToken}` },
        }),
        env,
      ),
    ).toEqual({ ok: false, status: 401, reason: 'session_expired' });
  });

  it('gives Cloudflare Access precedence and fails closed on partial Access config', async () => {
    const validCookie = await sessionCookie();
    const accessEnv = {
      ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
      ACCESS_AUD: 'aud-tag',
      ADMIN_PASSWORD: PASSWORD,
    };
    expect(getAdminAuthMode(accessEnv)).toBe('access');
    // A password session is ignored once Access is configured.
    expect(
      await authenticateAdmin(
        new Request(`${ORIGIN}/admin`, { headers: { cookie: validCookie } }),
        accessEnv,
      ),
    ).toEqual({ ok: false, status: 401, reason: 'missing_token' });

    for (const partial of [
      { ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com', ADMIN_PASSWORD: PASSWORD },
      { ACCESS_AUD: 'aud-tag', ADMIN_PASSWORD: PASSWORD },
    ]) {
      expect(getAdminAuthMode(partial)).toBe('access');
      expect(
        await authenticateAdmin(
          new Request(`${ORIGIN}/admin`, { headers: { cookie: validCookie } }),
          partial,
        ),
      ).toEqual({ ok: false, status: 503, reason: 'not_configured' });
    }
  });
});

describe('admin login and logout routes', () => {
  it('renders the login page when signed out and redirects to admin when signed in', async () => {
    const response = await adminAuthRoutes.request(`${ORIGIN}/admin/login`, {}, bindings());
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    const html = await response.text();
    expect(html).toContain('data-admin-login');
    expect(html).toContain('name="robots" content="noindex, nofollow"');

    const cookie = await sessionCookie();
    const signedIn = await adminAuthRoutes.request(
      `${ORIGIN}/admin/login`,
      { headers: { cookie } },
      bindings(),
    );
    expect(signedIn.status).toBe(302);
    expect(signedIn.headers.get('location')).toBe('/admin');
    expect(signedIn.headers.get('cache-control')).toBe('no-store');
  });

  it('fails closed on login routes when neither Access nor a password is configured', async () => {
    const unconfigured = bindings({ ADMIN_PASSWORD: undefined });
    for (const response of [
      await adminAuthRoutes.request(`${ORIGIN}/admin/login`, {}, unconfigured),
      await postLogin(PASSWORD, { env: unconfigured }),
    ]) {
      expect(response.status).toBe(503);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      const html = await response.text();
      expect(html).toContain('data-admin-denied');
      expect(html).toContain('data-reason="not_configured"');
    }

    const shortPassword = bindings({ ADMIN_PASSWORD: 'too-short' });
    expect(
      (await adminAuthRoutes.request(`${ORIGIN}/admin/login`, {}, shortPassword)).status,
    ).toBe(503);
  });

  it('redirects login routes to /admin when Cloudflare Access is configured', async () => {
    const accessEnv = bindings({
      ADMIN_PASSWORD: undefined,
      ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
      ACCESS_AUD: 'aud-tag',
    });
    const get = await adminAuthRoutes.request(`${ORIGIN}/admin/login`, {}, accessEnv);
    expect(get.status).toBe(302);
    expect(get.headers.get('location')).toBe('/admin');

    const post = await postLogin(PASSWORD, { env: accessEnv });
    expect(post.status).toBe(303);
    expect(post.headers.get('location')).toBe('/admin');
  });

  it('rejects wrong, missing and cross-origin password submissions without setting a cookie', async () => {
    const wrong = await postLogin(WRONG_PASSWORD);
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get('set-cookie')).toBeNull();
    expect(wrong.headers.get('cache-control')).toBe('no-store');
    expect(await wrong.text()).toContain('That password is not correct.');

    const missing = await adminAuthRoutes.request(
      `${ORIGIN}/admin/login`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN },
        body: '',
      },
      bindings(),
    );
    expect(missing.status).toBe(400);
    expect(missing.headers.get('set-cookie')).toBeNull();
    expect(await missing.text()).toContain('Enter the admin password.');

    const crossOrigin = await postLogin(PASSWORD, { origin: 'https://evil.example' });
    expect(crossOrigin.status).toBe(403);
    expect(crossOrigin.headers.get('set-cookie')).toBeNull();
    expect(await crossOrigin.text()).toContain('forbidden_origin');
  });

  it('signs in with the right password and sets a strict 24-hour session cookie', async () => {
    const response = await postLogin(PASSWORD);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/admin');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');

    const setCookie = response.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(
      new RegExp(`^${ADMIN_SESSION_COOKIE}=v1\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+;`),
    );
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain(`Max-Age=${ADMIN_SESSION_TTL_SECONDS}`);

    const token = getAdminSessionToken(
      new Headers({ cookie: setCookie.split(';')[0] ?? '' }),
    );
    expect(await verifyAdminSession(token, PASSWORD)).toMatchObject({ ok: true });
  });

  it('signs out by expiring the cookie, requires same-origin and leaves GET harmless', async () => {
    const cookie = await sessionCookie();

    const crossOrigin = await adminAuthRoutes.request(
      `${ORIGIN}/admin/logout`,
      { method: 'POST', headers: { origin: 'https://evil.example', cookie } },
      bindings(),
    );
    expect(crossOrigin.status).toBe(403);
    expect(crossOrigin.headers.get('set-cookie')).toBeNull();

    const logout = await adminAuthRoutes.request(
      `${ORIGIN}/admin/logout`,
      { method: 'POST', headers: { origin: ORIGIN, cookie } },
      bindings(),
    );
    expect(logout.status).toBe(303);
    expect(logout.headers.get('location')).toBe('/admin/login');
    const cleared = logout.headers.get('set-cookie') ?? '';
    expect(cleared).toBe(serializeClearAdminSessionCookie());
    expect(cleared).toContain('Max-Age=0');

    const getLogout = await adminAuthRoutes.request(`${ORIGIN}/admin/logout`, {}, bindings());
    expect(getLogout.status).toBe(302);
    expect(getLogout.headers.get('location')).toBe('/admin');
    expect(getLogout.headers.get('set-cookie')).toBeNull();
  });

  it('rate-limits login attempts per IP, resets the bucket after success and leaves other IPs alone', async () => {
    const firstIp = '198.51.100.40';
    const secondIp = '198.51.100.41';

    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await postLogin(WRONG_PASSWORD, { ip: firstIp })).status).toBe(401);
    }
    expect((await postLogin(PASSWORD, { ip: firstIp })).status).toBe(303);

    for (let attempt = 0; attempt < ADMIN_LOGIN_RATE_LIMIT_MAX; attempt += 1) {
      expect((await postLogin(WRONG_PASSWORD, { ip: firstIp })).status).toBe(401);
    }

    const limited = await postLogin(PASSWORD, { ip: firstIp });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBeTruthy();
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(limited.headers.get('cache-control')).toBe('no-store');
    expect(limited.headers.get('set-cookie')).toBeNull();
    expect(await limited.text()).toContain('Too many attempts.');

    // Another IP is unaffected.
    const otherIp = await postLogin(PASSWORD, { ip: secondIp });
    expect(otherIp.status).toBe(303);
    expect(otherIp.headers.get('set-cookie')).toContain(`${ADMIN_SESSION_COOKIE}=v1.`);
  });
});
