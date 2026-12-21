import { Hono } from 'hono';
import { parseConfig } from '../lib/config';
import { drizzle } from 'drizzle-orm/d1';
import { inArray } from 'drizzle-orm';
import * as schema from '../lib/db/schema';
import type { AppBindings } from './types';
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
  variantIds: z.string(),
});

/**
 * Live price and availability check for variant IDs.
 * Used by product pages to revalidate reserved price/availability areas.
 * Server calculates from D1 — never trusts client prices.
 */
api.get('/catalogue/availability', async (c) => {
  const { variantIds } = availabilityQuery.parse(c.req.query());
  const ids = variantIds
    .split(',')
    .map((id) => Number.parseInt(id.trim(), 10))
    .filter((id) => Number.isInteger(id) && id > 0);

  if (ids.length === 0) return c.json({ variants: [] });

  const orm = drizzle(c.env.DB);
  const variants = await orm
    .select({
      id: schema.variants.id,
      productId: schema.variants.productId,
      mrpPaise: schema.variants.mrpPaise,
      sellingPricePaise: schema.variants.sellingPricePaise,
      available: schema.variants.available,
    })
    .from(schema.variants)
    .where(inArray(schema.variants.id, ids));

  const byId = new Map(variants.map((v) => [v.id, v]));

  return c.json({
    variants: ids.map((id) => {
      const variant = byId.get(id);
      if (!variant) return { id, found: false };
      const effectivePrice = variant.sellingPricePaise ?? variant.mrpPaise;
      return {
        id,
        found: true,
        productId: variant.productId,
        mrpPaise: variant.mrpPaise,
        sellingPricePaise: variant.sellingPricePaise,
        effectivePricePaise: effectivePrice ?? null,
        available: variant.available,
      };
    }),
  });
});
