import { Hono, type Context } from 'hono';
import {
  ADMIN_LOGIN_RATE_LIMIT_MAX,
  ADMIN_LOGIN_RATE_LIMIT_WINDOW_SECONDS,
  createAdminSessionToken,
  getAdminSessionToken,
  serializeAdminSessionCookie,
  serializeClearAdminSessionCookie,
  verifyAdminPassword,
  verifyAdminSession,
} from '../lib/auth/admin-session';
import {
  getAdminAuthMode,
  isAdminOriginAllowed,
  renderAdminDeniedPage,
} from './admin-auth';
import { getClientIp } from './client-ip';
import { checkRateLimit, resetRateLimit } from './rate-limit';
import type { AppBindings } from './types';

/** Routes that make up the Worker-managed password login (no Cloudflare Access). */
export const adminAuthRoutes = new Hono<{ Bindings: AppBindings }>();

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function setPrivateHeaders(c: Context): void {
  c.header('cache-control', 'no-store');
  c.header('x-robots-tag', 'noindex, nofollow');
}

function storeNameFor(env: AppBindings): string {
  const raw = typeof env.STORE_NAME === 'string' ? env.STORE_NAME.trim() : '';
  return raw || 'Bath Studio';
}

function siteUrlFor(env: AppBindings): string {
  return typeof env.PUBLIC_SITE_URL === 'string' ? env.PUBLIC_SITE_URL : '';
}

function formatRetryWait(seconds: number): string {
  if (seconds >= 120) return `${Math.ceil(seconds / 60)} minutes`;
  if (seconds >= 60) return '1 minute';
  return `${Math.max(1, seconds)} seconds`;
}

async function readPasswordFromRequest(request: Request): Promise<string | null> {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  try {
    if (contentType.includes('application/json')) {
      const body = (await request.json()) as unknown;
      if (!body || typeof body !== 'object') return null;
      const value = (body as { password?: unknown }).password;
      return typeof value === 'string' ? value : null;
    }
    const form = await request.formData();
    const value = form.get('password');
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

export function renderAdminLoginPage(options: { storeName?: string; error?: string } = {}): string {
  const storeName = escapeHtml(options.storeName ?? 'Bath Studio');
  const error = options.error ? escapeHtml(options.error) : '';
  const describedBy = error ? ' aria-describedby="admin-login-error"' : '';
  return `<!doctype html>
<html lang="en-IN">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex, nofollow">
    <title>Admin sign in | ${storeName}</title>
    <style>
      @font-face {
        font-family: 'Instrument Sans';
        src: url('/fonts/instrument-sans-latin.woff2') format('woff2');
        font-weight: 400 700;
        font-style: normal;
        font-display: swap;
      }
      :root { color-scheme: light; }
      * { box-sizing: border-box; }
      html, body { margin: 0; }
      body {
        min-height: 100dvh;
        display: grid;
        place-items: center;
        padding: 1.5rem;
        background: #f6f4ef;
        color: #171614;
        font: 400 16px/1.55 'Instrument Sans', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif;
      }
      main { width: min(24rem, 100%); border-top: 2px solid #171614; padding-top: 1.5rem; }
      p { margin: 0; }
      .eyebrow {
        font-size: 0.75rem;
        font-weight: 600;
        letter-spacing: 0.12em;
        text-transform: uppercase;
        color: #6a665e;
        margin-bottom: 0.75rem;
      }
      h1 {
        margin: 0 0 0.625rem;
        font-size: 1.75rem;
        line-height: 1.15;
        letter-spacing: -0.025em;
      }
      .lede { color: #6a665e; font-size: 0.9375rem; }
      .error {
        margin-top: 1.25rem;
        padding: 0.75rem 1rem;
        border-left: 3px solid #8f3327;
        background: #fbf1ef;
        color: #7a2a20;
        font-size: 0.875rem;
      }
      form { display: grid; gap: 0.5rem; margin-top: 1.5rem; }
      label { font-size: 0.875rem; font-weight: 600; }
      input {
        width: 100%;
        min-height: 2.75rem;
        padding: 0 0.875rem;
        border: 1px solid #c8c1b4;
        border-radius: 0;
        background: #ffffff;
        color: #171614;
        font: inherit;
        font-size: 1rem;
      }
      input:focus-visible {
        outline: none;
        border-color: #1f3d35;
        box-shadow: 0 0 0 2px #f6f4ef, 0 0 0 4px #1f3d35;
      }
      button {
        width: 100%;
        min-height: 2.75rem;
        margin-top: 0.5rem;
        padding: 0 1.25rem;
        border: 1px solid #171614;
        border-radius: 0;
        background: #171614;
        color: #ffffff;
        font: inherit;
        font-size: 0.875rem;
        font-weight: 600;
        cursor: pointer;
      }
      @media (hover: hover) and (pointer: fine) {
        button:hover { background: #000000; border-color: #000000; }
      }
      button:active { transform: translateY(1px); }
      button:focus-visible { outline: none; box-shadow: 0 0 0 2px #f6f4ef, 0 0 0 4px #1f3d35; }
      .back { margin-top: 1.25rem; }
      .back a {
        display: inline-flex;
        align-items: center;
        min-height: 2.75rem;
        color: #171614;
        font-size: 0.875rem;
        text-decoration: underline;
        text-underline-offset: 0.2em;
      }
      .back a:focus-visible { outline: 2px solid #1f3d35; outline-offset: 3px; }
    </style>
  </head>
  <body>
    <main data-admin-login>
      <p class="eyebrow">Admin</p>
      <h1>Sign in</h1>
      <p class="lede">Enter the admin password to review orders and check variant availability.</p>
      ${error ? `<p class="error" id="admin-login-error" role="alert" data-login-error>${error}</p>` : ''}
      <form method="post" action="/admin/login" data-login-form>
        <label for="admin-password">Admin password</label>
        <input
          id="admin-password"
          name="password"
          type="password"
          autocomplete="current-password"
          autocapitalize="off"
          spellcheck="false"
          required
          autofocus${describedBy}
        />
        <button type="submit">Sign in</button>
      </form>
      <p class="back"><a href="/">Back to store</a></p>
    </main>
  </body>
</html>`;
}

adminAuthRoutes.get('/admin/login', async (c) => {
  setPrivateHeaders(c);
  const env = c.env;
  const mode = getAdminAuthMode(env as unknown as Record<string, unknown>);
  if (mode === 'access') return c.redirect('/admin', 302);
  if (mode === 'unconfigured') {
    return c.html(renderAdminDeniedPage(503, 'not_configured'), 503);
  }
  const password = env.ADMIN_PASSWORD as string;
  const session = await verifyAdminSession(getAdminSessionToken(c.req.raw.headers), password);
  if (session.ok) return c.redirect('/admin', 302);
  return c.html(renderAdminLoginPage({ storeName: storeNameFor(env) }));
});

adminAuthRoutes.post('/admin/login', async (c) => {
  setPrivateHeaders(c);
  const env = c.env;
  const mode = getAdminAuthMode(env as unknown as Record<string, unknown>);
  if (mode === 'access') return c.redirect('/admin', 303);
  if (mode === 'unconfigured') {
    return c.html(renderAdminDeniedPage(503, 'not_configured'), 503);
  }
  if (!isAdminOriginAllowed(c.req.raw, siteUrlFor(env))) {
    return c.html(renderAdminDeniedPage(403, 'forbidden_origin'), 403);
  }

  const rateKey = `admin-login:${getClientIp(c.req.raw)}`;
  const limit = checkRateLimit(
    rateKey,
    ADMIN_LOGIN_RATE_LIMIT_MAX,
    ADMIN_LOGIN_RATE_LIMIT_WINDOW_SECONDS,
  );
  if (!limit.allowed) {
    c.header('retry-after', String(limit.retryAfterSeconds));
    return c.html(
      renderAdminLoginPage({
        storeName: storeNameFor(env),
        error: `Too many attempts. Try again in ${formatRetryWait(limit.retryAfterSeconds)}.`,
      }),
      429,
    );
  }

  const candidate = await readPasswordFromRequest(c.req.raw);
  if (candidate === null || candidate.length === 0) {
    return c.html(
      renderAdminLoginPage({ storeName: storeNameFor(env), error: 'Enter the admin password.' }),
      400,
    );
  }

  const password = env.ADMIN_PASSWORD as string;
  if (candidate.length > 1024 || !(await verifyAdminPassword(candidate, password))) {
    return c.html(
      renderAdminLoginPage({
        storeName: storeNameFor(env),
        error: 'That password is not correct.',
      }),
      401,
    );
  }

  resetRateLimit(rateKey);
  const token = await createAdminSessionToken(password);
  c.header('set-cookie', serializeAdminSessionCookie(token));
  return c.redirect('/admin', 303);
});

adminAuthRoutes.post('/admin/logout', async (c) => {
  setPrivateHeaders(c);
  const env = c.env;
  const mode = getAdminAuthMode(env as unknown as Record<string, unknown>);
  if (!isAdminOriginAllowed(c.req.raw, siteUrlFor(env))) {
    return c.html(renderAdminDeniedPage(403, 'forbidden_origin'), 403);
  }
  c.header('set-cookie', serializeClearAdminSessionCookie());
  return c.redirect(mode === 'password' ? '/admin/login' : '/admin', 303);
});

// Signing out must be a POST; a stray GET just returns to the admin gate.
adminAuthRoutes.get('/admin/logout', (c) => {
  setPrivateHeaders(c);
  return c.redirect('/admin', 302);
});
