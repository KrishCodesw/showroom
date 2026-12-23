import { cf } from '@astrojs/cloudflare/hono';
import { actions, middleware, notFound, pages } from 'astro/hono';
import { Hono, type MiddlewareHandler } from 'hono';
import { api } from './worker/api';
import { authenticateAdmin, renderAdminDeniedPage } from './worker/admin-auth';
import type { AppBindings } from './worker/types';

/**
 * Worker entrypoint: Hono handles API routes and the Astro request pipeline.
 *
 * `cf()` serves static assets and sets up the Cloudflare request context
 * (bindings, locals, client address, error-page fetch) before Astro handlers
 * run. `notFound()` must come before `actions()` so unmatched routes render
 * the prerendered 404 page; `pages()` always returns and must be last.
 */
const app = new Hono<{ Bindings: AppBindings }>();

app.use('*', cf());

// The admin page is server-rendered so the Worker can reject unauthenticated
// requests before any admin HTML is produced. /api/admin/* has its own guard.
const adminPageGate: MiddlewareHandler<{ Bindings: AppBindings }> = async (c, next) => {
  const result = await authenticateAdmin(c.req.raw, c.env as unknown as Record<string, unknown>);
  if (!result.ok) {
    c.header('cache-control', 'no-store');
    c.header('x-robots-tag', 'noindex, nofollow');
    return c.html(renderAdminDeniedPage(result.status, result.reason), result.status);
  }
  await next();
};

app.use('/admin', adminPageGate);
app.use('/admin/*', adminPageGate);
app.route('/api', api);
app.use('*', notFound());
app.use('*', actions());
app.use('*', middleware());
app.use('*', pages());

export default app;
