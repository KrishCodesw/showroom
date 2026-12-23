import { Hono } from 'hono';
import { parseConfig, type ServerConfig } from '../lib/config';
import {
  createOrder,
  replayOrderByKey,
  searchAdminVariants,
  updateOrderStatus,
  updateVariantAvailability,
  listAdminOrders,
} from '../lib/order-service';
import {
  availabilityInputSchema,
  createOrderInputSchema,
  idempotencyKeySchema,
  issuesFromZod,
  orderStatusSchema,
} from '../lib/orders';
import type { AppBindings } from './types';
import { checkRateLimit } from './rate-limit';
import {
  authenticateAdmin,
  isAdminOriginAllowed,
  type AdminAuthResult,
} from './admin-auth';
import { z } from 'zod';

export const api = new Hono<{ Bindings: AppBindings }>();

api.get('/health', async (c) => {
  let databaseOk: boolean;
  try {
    const row = await c.env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();
    databaseOk = row?.ok === 1;
  } catch (error) {
    console.error('Health check database error:', error);
    databaseOk = false;
  }

  const config = parseConfig(c.env as unknown as Record<string, string | undefined>);

  return c.json(
    {
      ok: databaseOk,
      service: 'bathware-store',
      environment: config.environment,
      database: databaseOk ? 'ok' : 'error',
    },
    databaseOk ? 200 : 503,
  );
});

const availabilityQuery = z.object({
  variantIds: z.string().max(2000),
});

/**
 * Live price and availability check for variant IDs.
 * Used by product pages and the cart to revalidate reserved price/availability
 * areas. Server calculates from D1 — never trusts client prices.
 */
api.get('/catalogue/availability', async (c) => {
  const parsedQuery = availabilityQuery.safeParse(c.req.query());
  if (!parsedQuery.success) {
    return c.json({ error: 'invalid_input', issues: issuesFromZod(parsedQuery.error) }, 400);
  }

  const ids = [
    ...new Set(
      parsedQuery.data.variantIds
        .split(',')
        .map((id) => Number.parseInt(id.trim(), 10))
        .filter((id) => Number.isInteger(id) && id > 0),
    ),
  ].slice(0, 100);

  if (ids.length === 0) return c.json({ variants: [] });

  const placeholders = ids.map(() => '?').join(', ');
  const result = await c.env.DB.prepare(
    `SELECT v.id, v.product_id, v.mrp_paise, v.selling_price_paise, v.available, p.status
     FROM variants v
     JOIN products p ON p.id = v.product_id
     WHERE v.id IN (${placeholders})`,
  )
    .bind(...ids)
    .all<{
      id: number;
      product_id: number;
      mrp_paise: number | null;
      selling_price_paise: number | null;
      available: number;
      status: 'published' | 'unpublished';
    }>();

  const byId = new Map(result.results.map((row) => [row.id, row]));

  return c.json({
    variants: ids.map((id) => {
      const variant = byId.get(id);
      if (!variant) return { id, found: false };
      const effectivePrice = variant.selling_price_paise ?? variant.mrp_paise;
      const published = variant.status === 'published';
      return {
        id,
        found: true,
        productId: variant.product_id,
        published,
        mrpPaise: variant.mrp_paise,
        sellingPricePaise: variant.selling_price_paise,
        effectivePricePaise: effectivePrice,
        available: published && Boolean(variant.available) && effectivePrice !== null,
      };
    }),
  });
});

api.post('/orders', async (c) => {
  let config: ServerConfig;
  try {
    config = parseConfig(c.env as unknown as Record<string, string | undefined>);
  } catch (error) {
    console.error('Invalid store configuration:', error);
    return c.json({ error: 'not_configured' }, 500);
  }

  const keyResult = idempotencyKeySchema.safeParse(c.req.header('idempotency-key') ?? '');
  if (!keyResult.success) {
    return c.json(
      {
        error: 'invalid_input',
        issues: [
          {
            path: 'idempotencyKey',
            message: keyResult.error.issues[0]?.message ?? 'Idempotency key is missing.',
          },
        ],
      },
      400,
    );
  }

  // A retry of an already-saved order returns that order even if the IP has
  // just reached the rate limit, so double taps never strand the customer.
  try {
    const replayed = await replayOrderByKey(c.env.DB, config, keyResult.data);
    if (replayed) return c.json(replayed, 200);
  } catch (error) {
    console.error('Order replay lookup failed:', error);
  }

  const ip =
    c.req.header('cf-connecting-ip') ??
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ??
    'local';
  const limit = checkRateLimit(
    `orders:${ip}`,
    config.orderRateLimitMax,
    config.orderRateLimitWindowSeconds,
  );
  if (!limit.allowed) {
    c.header('Retry-After', String(limit.retryAfterSeconds));
    return c.json(
      { error: 'rate_limited', retryAfterSeconds: limit.retryAfterSeconds },
      429,
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }

  const parsed = createOrderInputSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'invalid_input', issues: issuesFromZod(parsed.error) }, 400);
  }

  try {
    const outcome = await createOrder(c.env.DB, config, parsed.data, keyResult.data);
    return c.json(outcome.body, outcome.status);
  } catch (error) {
    console.error('Order creation failed:', error);
    return c.json({ error: 'order_save_failed' }, 500);
  }
});

/* ---------- Admin API (Cloudflare Access JWT required) ---------- */

const admin = new Hono<{ Bindings: AppBindings }>();

function adminDenied(result: Extract<AdminAuthResult, { ok: false }>): Response {
  return new Response(
    JSON.stringify({
      error: result.reason === 'not_configured' ? 'admin_not_configured' : 'unauthorized',
      reason: result.reason,
    }),
    { status: result.status, headers: { 'content-type': 'application/json; charset=utf-8' } },
  );
}

admin.use('*', async (c, next) => {
  const result = await authenticateAdmin(c.req.raw, c.env as unknown as Record<string, unknown>);
  if (!result.ok) return adminDenied(result);
  await next();
});

// State-changing admin requests must come from the store's own origin. This
// closes CSRF against the Access cookie; header-token callers without Origin
// are still protected by the JWT itself.
admin.use('*', async (c, next) => {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    let siteUrl: string;
    try {
      siteUrl = parseConfig(c.env as unknown as Record<string, string | undefined>).siteUrl;
    } catch {
      siteUrl = '';
    }
    if (!isAdminOriginAllowed(c.req.raw, siteUrl)) {
      return c.json({ error: 'forbidden_origin' }, 403);
    }
  }
  await next();
});

const idParam = z.coerce.number().int().positive();

admin.get('/orders', async (c) => {
  const orders = await listAdminOrders(c.env.DB);
  return c.json({ orders });
});

admin.post('/orders/:id/status', async (c) => {
  const id = idParam.safeParse(c.req.param('id'));
  if (!id.success) return c.json({ error: 'invalid_input' }, 400);

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }
  const parsed = z.object({ status: orderStatusSchema }).safeParse(rawBody);
  if (!parsed.success) return c.json({ error: 'invalid_input', issues: issuesFromZod(parsed.error) }, 400);

  const updated = await updateOrderStatus(c.env.DB, id.data, parsed.data.status);
  if (!updated) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true, id: id.data, status: parsed.data.status });
});

admin.post('/variants/:id/availability', async (c) => {
  const id = idParam.safeParse(c.req.param('id'));
  if (!id.success) return c.json({ error: 'invalid_input' }, 400);

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }
  const parsed = availabilityInputSchema.safeParse(rawBody);
  if (!parsed.success) return c.json({ error: 'invalid_input', issues: issuesFromZod(parsed.error) }, 400);

  const updated = await updateVariantAvailability(c.env.DB, id.data, parsed.data.available);
  if (!updated) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true, id: id.data, available: parsed.data.available });
});

admin.get('/variants/search', async (c) => {
  const query = (c.req.query('q') ?? '').trim().slice(0, 60);
  const variants = await searchAdminVariants(c.env.DB, query);
  return c.json({ variants });
});

api.route('/admin', admin);
