import { cf } from '@astrojs/cloudflare/hono';
import { actions, middleware, notFound, pages } from 'astro/hono';
import { Hono } from 'hono';
import { api } from './worker/api';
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
app.route('/api', api);
app.use('*', notFound());
app.use('*', actions());
app.use('*', middleware());
app.use('*', pages());

export default app;
