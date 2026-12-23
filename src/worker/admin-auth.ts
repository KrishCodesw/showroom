import {
  accessFailureStatus,
  getAccessConfig,
  getAccessToken,
  verifyAccessJwt,
  type AccessFailureReason,
} from '../lib/auth/access';
import {
  getAdminSessionToken,
  isAdminPasswordUsable,
  verifyAdminSession,
  type AdminSessionFailureReason,
} from '../lib/auth/admin-session';

export type AdminAuthMode = 'access' | 'password' | 'unconfigured';

export type AdminAuthFailureReason = AccessFailureReason | AdminSessionFailureReason;

export type AdminAuthResult =
  | { ok: true; mode: 'access' | 'password' }
  | { ok: false; status: 401 | 403 | 503; reason: AdminAuthFailureReason };

type EnvLike = Record<string, unknown> | undefined;

function readEnvString(env: EnvLike, key: string): string {
  const value = env?.[key];
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Chooses the admin auth mode from the environment. Cloudflare Access wins
 * when either Access variable is present (an incomplete Access setup fails
 * closed rather than silently falling back to a password). Otherwise the
 * Worker-managed password is used when ADMIN_PASSWORD is set to 16+ chars.
 */
export function getAdminAuthMode(env: EnvLike): AdminAuthMode {
  if (readEnvString(env, 'ACCESS_TEAM_DOMAIN') !== '' || readEnvString(env, 'ACCESS_AUD') !== '') {
    return 'access';
  }
  return isAdminPasswordUsable(env?.ADMIN_PASSWORD) ? 'password' : 'unconfigured';
}

/**
 * Authenticates an admin request. Used by the Worker gate on /admin and by the
 * /api/admin routes:
 * - Cloudflare Access mode (when ACCESS_TEAM_DOMAIN/ACCESS_AUD are set):
 *   verifies the signed Access JWT.
 * - Password mode (ADMIN_PASSWORD secret set): verifies the signed session
 *   cookie issued by POST /admin/login.
 * - Unconfigured: fails closed with 503.
 */
export async function authenticateAdmin(
  request: Request,
  env: EnvLike,
): Promise<AdminAuthResult> {
  const raw = (env ?? {}) as Record<string, unknown>;
  const mode = getAdminAuthMode(raw);
  if (mode === 'unconfigured') {
    return { ok: false, status: 503, reason: 'not_configured' };
  }

  if (mode === 'access') {
    const access = getAccessConfig({
      ACCESS_TEAM_DOMAIN: readEnvString(raw, 'ACCESS_TEAM_DOMAIN'),
      ACCESS_AUD: readEnvString(raw, 'ACCESS_AUD'),
    });
    const token = getAccessToken(request.headers);

    let result;
    try {
      result = await verifyAccessJwt(token, access);
    } catch (error) {
      console.error('Access verification error:', error);
      result = { ok: false, reason: 'jwks_unavailable' } as const;
    }

    if (result.ok) return { ok: true, mode: 'access' };
    return {
      ok: false,
      status: accessFailureStatus(result.reason),
      reason: result.reason,
    };
  }

  const password = raw.ADMIN_PASSWORD as string;
  const session = await verifyAdminSession(getAdminSessionToken(request.headers), password);
  if (session.ok) return { ok: true, mode: 'password' };
  return { ok: false, status: 401, reason: session.reason };
}

/**
 * Same-origin check for admin state-changing requests. Browsers send Origin
 * on POST; requests without one (CLI, tests) rely on the Access token or
 * signed session cookie instead. If Sec-Fetch-Site is present it must be
 * same-origin/same-site/none.
 */
export function isAdminOriginAllowed(request: Request, siteUrl: string): boolean {
  const headers = request.headers;
  const origin = headers.get('origin');
  if (origin !== null) {
    try {
      const originUrl = new URL(origin).origin;
      const requestOrigin = new URL(request.url).origin;
      let siteOrigin = '';
      try {
        siteOrigin = new URL(siteUrl).origin;
      } catch {
        siteOrigin = '';
      }
      return originUrl === requestOrigin || (siteOrigin !== '' && originUrl === siteOrigin);
    } catch {
      return false;
    }
  }

  const fetchSite = headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'same-site' && fetchSite !== 'none') {
    return false;
  }
  return true;
}

export function renderAdminDeniedPage(status: 401 | 403 | 503, reason: string): string {
  const heading =
    status === 503 ? 'Admin is not set up yet' : 'Admin access is required';
  const detail =
    status === 503
      ? 'Admin sign-in is not configured for this environment, so admin is closed.'
      : status === 403
        ? 'Admin access could not be confirmed for this request.'
        : 'Sign in to open admin.';
  const code = reason.replace(/[^a-z_]/g, '');
  return `<!doctype html>
<html lang="en-IN">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex, nofollow">
    <title>Admin access | Bath Studio</title>
    <style>
      :root { color-scheme: light; }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100dvh;
        display: grid;
        place-items: center;
        padding: 1.5rem;
        background: #f6f4ef;
        color: #171614;
        font: 400 16px/1.55 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif;
      }
      main { width: min(32rem, 100%); border-top: 2px solid #171614; padding-top: 1.5rem; }
      p { margin: 0; }
      .eyebrow {
        font-size: 0.75rem;
        font-weight: 600;
        letter-spacing: 0.12em;
        text-transform: uppercase;
        color: #6a665e;
        margin-bottom: 0.75rem;
      }
      h1 { margin: 0 0 0.75rem; font-size: 1.75rem; line-height: 1.15; letter-spacing: -0.025em; }
      .detail { color: #6a665e; max-width: 44ch; }
      .reason { margin-top: 1rem; font-size: 0.75rem; color: #918b80; }
      .reason code { font: inherit; letter-spacing: 0.04em; }
      a {
        display: inline-flex;
        align-items: center;
        min-height: 2.75rem;
        margin-top: 1.5rem;
        padding: 0 1.25rem;
        background: #171614;
        color: #ffffff;
        text-decoration: none;
        font-size: 0.875rem;
        font-weight: 600;
      }
      a:focus-visible { outline: 2px solid #1f3d35; outline-offset: 3px; }
    </style>
  </head>
  <body>
    <main data-admin-denied data-reason="${code}">
      <p class="eyebrow">Admin</p>
      <h1>${heading}</h1>
      <p class="detail">${detail}</p>
      <p class="reason">Reference: <code>${code}</code></p>
      <a href="/">Back to store</a>
    </main>
  </body>
</html>`;
}
