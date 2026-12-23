import type { D1Database } from '@cloudflare/workers-types';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import { applyMigrations } from '../../src/lib/import/migrations';
import {
  createOrder,
  getPublicOrder,
  listAdminOrders,
  replayOrderByKey,
  searchAdminVariants,
  updateOrderStatus,
  updateVariantAvailability,
} from '../../src/lib/order-service';
import { parseConfig, type ServerConfig } from '../../src/lib/config';
import { api } from '../../src/worker/api';
import { adminAuthRoutes } from '../../src/worker/admin-login';
import { createAdminSessionToken } from '../../src/lib/auth/admin-session';
import { checkRateLimit, resetRateLimits } from '../../src/worker/rate-limit';
import { authenticateAdmin, isAdminOriginAllowed } from '../../src/worker/admin-auth';
import { clearAccessKeyCache } from '../../src/lib/auth/access';
import type { AppBindings } from '../../src/worker/types';
import type { CreateOrderInput } from '../../src/lib/orders';
import {
  TEST_AUD,
  TEST_KID,
  TEST_TEAM_DOMAIN,
  createTestSigningKey,
  signTestJwt,
  validAccessPayload,
} from './helpers/access-jwt';

const config: ServerConfig = {
  ...parseConfig({}),
  storeName: 'Bath Studio',
  storeWhatsapp: '919876543210',
  siteUrl: 'https://store.test',
};

const TABLES = [
  'order_items',
  'orders',
  'images',
  'variants',
  'products',
  'brands',
  'categories',
  'import_runs',
];

interface Fixture {
  publishedId: number;
  variantA: number;
  variantB: number;
  discountedVariant: number;
  unpublishedVariant: number;
  offVariant: number;
  noImageVariant: number;
  noPriceVariant: number;
}

let proxy: Awaited<ReturnType<typeof getPlatformProxy<{ DB: D1Database }>>>;
let db: D1Database;
let persistDir: string;
let fixture: Fixture;

async function insert(sql: string, ...values: unknown[]): Promise<number> {
  const result = await db.prepare(sql).bind(...values).run();
  return Number(result.meta.last_row_id);
}

async function seed(): Promise<Fixture> {
  const brandId = await insert("INSERT INTO brands (name, slug) VALUES ('SCUBA', 'scuba')");
  const categoryId = await insert(
    "INSERT INTO categories (slug, name) VALUES ('faucets', 'Faucets')",
  );
  const publishedId = await insert(
    `INSERT INTO products (brand_id, category_id, code, slug, title, source_category, status)
     VALUES (?, ?, 'SC-1016-BLM', 'scuba-sc-1016-blm', 'SCUBA Basin Mixer — SC-1016-BLM', 'Basin Mixer', 'published')`,
    brandId,
    categoryId,
  );
  const unpublishedId = await insert(
    `INSERT INTO products (brand_id, category_id, code, slug, title, source_category, status)
     VALUES (?, ?, 'SC-9001-TEST', 'scuba-sc-9001-test', 'SCUBA Hidden Product — SC-9001-TEST', 'Basin Mixer', 'unpublished')`,
    brandId,
    categoryId,
  );

  const variantA = await insert(
    `INSERT INTO variants (product_id, finish_label, finish_code, size_label, mrp_paise, selling_price_paise, available, is_default)
     VALUES (?, 'Black Matt', 'BLM', '150 x 150mm', 250000, 199900, 1, 1)`,
    publishedId,
  );
  const variantB = await insert(
    `INSERT INTO variants (product_id, finish_label, finish_code, size_label, mrp_paise, selling_price_paise, available, is_default)
     VALUES (?, 'Chrome Plated', 'CP', '150 x 150mm', 119000, NULL, 1, 1)`,
    publishedId,
  );
  const discountedVariant = variantA;
  const offVariant = await insert(
    `INSERT INTO variants (product_id, finish_label, finish_code, size_label, mrp_paise, selling_price_paise, available, is_default)
     VALUES (?, 'Gold', 'G', '150 x 150mm', 300000, 280000, 0, 0)`,
    publishedId,
  );
  // A second published product that has no photo at all.
  const noImageProduct = await insert(
    `INSERT INTO products (brand_id, category_id, code, slug, title, source_category, status)
     VALUES (?, ?, 'SC-1017-NOI', 'scuba-sc-1017-noi', 'SCUBA No Photo Mixer — SC-1017-NOI', 'Basin Mixer', 'published')`,
    brandId,
    categoryId,
  );
  const noImageVariant = await insert(
    `INSERT INTO variants (product_id, finish_label, finish_code, size_label, mrp_paise, selling_price_paise, available, is_default)
     VALUES (?, 'Rose Gold', 'RG', '150 x 150mm', 210000, NULL, 1, 1)`,
    noImageProduct,
  );
  const unpublishedVariant = await insert(
    `INSERT INTO variants (product_id, finish_label, finish_code, size_label, mrp_paise, selling_price_paise, available, is_default)
     VALUES (?, 'Black Matt', 'BLM', '150 x 150mm', 150000, NULL, 1, 1)`,
    unpublishedId,
  );
  // Unpublished product with no price at all (blank source price).
  const noPriceProduct = await insert(
    `INSERT INTO products (brand_id, category_id, code, slug, title, source_category, status)
     VALUES (?, ?, 'SC-9002-NOP', 'scuba-sc-9002-nop', 'SCUBA No Price — SC-9002-NOP', 'Basin Mixer', 'unpublished')`,
    brandId,
    categoryId,
  );
  const noPriceVariant = await insert(
    `INSERT INTO variants (product_id, finish_label, finish_code, size_label, mrp_paise, selling_price_paise, available, is_default)
     VALUES (?, 'Black Matt', 'BLM', '150 x 150mm', NULL, NULL, 1, 1)`,
    noPriceProduct,
  );

  await insert(
    `INSERT INTO images (product_id, variant_id, r2_key, width, height, kind, position, is_primary, is_low_res, alt)
     VALUES (?, ?, 'products/scuba/sc-1016-blm/hero.jpg', 1200, 900, 'hero', 0, 1, 0, 'SCUBA Basin Mixer')`,
    publishedId,
    variantA,
  );
  await insert(
    `INSERT INTO images (product_id, variant_id, r2_key, width, height, kind, position, is_primary, is_low_res, alt)
     VALUES (?, NULL, 'products/scuba/sc-9001-test/low.jpg', 160, 120, 'cutout', 0, 1, 1, 'Hidden')`,
    unpublishedId,
  );

  return {
    publishedId,
    variantA,
    variantB,
    discountedVariant,
    unpublishedVariant,
    offVariant,
    noImageVariant,
    noPriceVariant,
  };
}

const customer: CreateOrderInput['customer'] = {
  name: 'Asha Rao',
  phone: '9876543210',
  pin: '560001',
  note: undefined,
  gstin: undefined,
};

beforeAll(async () => {
  persistDir = mkdtempSync(join(tmpdir(), 'bath-order-d1-'));
  proxy = await getPlatformProxy<{ DB: D1Database }>({
    configPath: 'wrangler.jsonc',
    persist: { path: persistDir },
    remoteBindings: false,
  });
  db = proxy.env.DB;
  await applyMigrations(db, 'migrations');
});

afterAll(async () => {
  await proxy.dispose();
  rmSync(persistDir, { recursive: true, force: true });
});

beforeEach(async () => {
  for (const table of TABLES) {
    await db.prepare(`DELETE FROM ${table}`).run();
  }
  fixture = await seed();
  resetRateLimits();
  clearAccessKeyCache();
});

describe('order service against local D1', () => {
  it('creates an order using D1 prices and snapshots every line', async () => {
    const outcome = await createOrder(
      db,
      config,
      {
        items: [
          // Client claims a lower price; the server must still charge the D1 price.
          { variantId: fixture.variantA, quantity: 2, expectedPricePaise: 199900 },
          { variantId: fixture.variantB, quantity: 1, expectedPricePaise: 119000 },
          { variantId: fixture.noImageVariant, quantity: 1, expectedPricePaise: 210000 },
        ],
        customer: { ...customer, note: 'Call before dispatch', gstin: '29ABCDE1234F1Z5' },
      },
      'test-key-0001',
    );

    expect(outcome.status).toBe(201);
    if (outcome.status !== 201) return;
    const { order, whatsappUrl, message, replayed } = outcome.body;
    expect(replayed).toBe(false);
    expect(order.number).toMatch(/^BS-\d{6}-[A-HJ-NP-Z2-9]{4}$/);
    expect(order.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(order.url).toBe(`https://store.test/o/${order.token}`);
    expect(order.status).toBe('new');
    // 2 × ₹1,999 + 1 × ₹1,190 + 1 × ₹2,100 = ₹7,288.
    expect(order.totalPaise).toBe(728800);
    expect(order.itemCount).toBe(4);

    // WhatsApp message: link first, then order number, codes, total, ask to confirm.
    expect(message.split('\n')).toEqual([
      `Order: https://store.test/o/${order.token}`,
      `Order no. ${order.number}`,
      '1. SC-1016-BLM x2',
      '2. SC-1016-BLM x1',
      '3. SC-1017-NOI x1',
      'Total: ₹7,288',
      'Please confirm availability.',
    ]);
    const waUrl = new URL(whatsappUrl);
    expect(waUrl.origin + waUrl.pathname).toBe('https://wa.me/919876543210');
    expect(waUrl.searchParams.get('text')).toBe(message);

    const stored = await db
      .prepare('SELECT * FROM orders WHERE token = ?')
      .bind(order.token)
      .first<Record<string, unknown>>();
    expect(stored).toMatchObject({
      order_number: order.number,
      idempotency_key: 'test-key-0001',
      status: 'new',
      customer_name: 'Asha Rao',
      customer_phone: '9876543210',
      customer_pin: '560001',
      customer_note: 'Call before dispatch',
      customer_gstin: '29ABCDE1234F1Z5',
      subtotal_paise: 728800,
      total_paise: 728800,
      item_count: 4,
    });

    const items = await db
      .prepare('SELECT * FROM order_items ORDER BY id')
      .all<Record<string, unknown>>();
    expect(items.results).toHaveLength(3);
    expect(items.results[0]).toMatchObject({
      variant_id: fixture.variantA,
      product_code: 'SC-1016-BLM',
      title: 'SCUBA Basin Mixer',
      finish_label: 'Black Matt',
      size_label: '150 x 150mm',
      unit_price_paise: 199900,
      quantity: 2,
      line_total_paise: 399800,
      image_key: '/images/products/sc-1016-blm.jpg',
    });
    // Blank selling price sells at MRP without inventing a discount.
    expect(items.results[1]).toMatchObject({
      product_code: 'SC-1016-BLM',
      finish_label: 'Chrome Plated',
      unit_price_paise: 119000,
      quantity: 1,
      line_total_paise: 119000,
    });
    // A variant without a primary image stores a null image key.
    expect(items.results[2]).toMatchObject({
      variant_id: fixture.noImageVariant,
      product_code: 'SC-1017-NOI',
      finish_label: 'Rose Gold',
      unit_price_paise: 210000,
      image_key: null,
    });
  });

  it('replays the original order for the same idempotency key and saves nothing new', async () => {
    const input = {
      items: [{ variantId: fixture.variantA, quantity: 1, expectedPricePaise: 199900 }],
      customer,
    };
    const first = await createOrder(db, config, input, 'same-key-0001');
    expect(first.status).toBe(201);
    if (first.status !== 201) return;

    const second = await createOrder(db, config, input, 'same-key-0001');
    expect(second.status).toBe(200);
    if (second.status !== 200) return;
    expect(second.body.replayed).toBe(true);
    expect(second.body.order).toEqual(first.body.order);
    expect(second.body.message).toBe(first.body.message);

    const replayed = await replayOrderByKey(db, config, 'same-key-0001');
    expect(replayed?.order.number).toBe(first.body.order.number);
    expect(replayed?.replayed).toBe(true);
    expect(await replayOrderByKey(db, config, 'missing-key')).toBeNull();

    const count = await db.prepare('SELECT COUNT(*) AS n FROM orders').first<{ n: number }>();
    expect(count?.n).toBe(1);
    const itemCount = await db
      .prepare('SELECT COUNT(*) AS n FROM order_items')
      .first<{ n: number }>();
    expect(itemCount?.n).toBe(1);
  });

  it('rejects price changes with 409 and saves nothing, then succeeds when confirmed', async () => {
    const stale = await createOrder(
      db,
      config,
      {
        items: [
          { variantId: fixture.variantA, quantity: 2, expectedPricePaise: 179900 },
          { variantId: fixture.variantB, quantity: 1, expectedPricePaise: 119000 },
        ],
        customer,
      },
      'price-key-0001',
    );
    expect(stale).toEqual({
      status: 409,
      body: {
        error: 'price_changed',
        changes: [
          {
            variantId: fixture.variantA,
            code: 'SC-1016-BLM',
            title: 'SCUBA Basin Mixer',
            previousPricePaise: 179900,
            currentPricePaise: 199900,
          },
        ],
      },
    });
    expect((await db.prepare('SELECT COUNT(*) AS n FROM orders').first<{ n: number }>())?.n).toBe(0);

    // The same key is reusable because no order was saved for it.
    const confirmed = await createOrder(
      db,
      config,
      {
        items: [
          { variantId: fixture.variantA, quantity: 2, expectedPricePaise: 199900 },
          { variantId: fixture.variantB, quantity: 1, expectedPricePaise: 119000 },
        ],
        customer,
      },
      'price-key-0001',
    );
    expect(confirmed.status).toBe(201);
    if (confirmed.status !== 201) return;
    expect(confirmed.body.order.totalPaise).toBe(518800);
  });

  it('rejects unpublished, unavailable, missing and unpriced variants with reasons', async () => {
    const outcome = await createOrder(
      db,
      config,
      {
        items: [
          { variantId: fixture.unpublishedVariant, quantity: 1, expectedPricePaise: 150000 },
          { variantId: fixture.offVariant, quantity: 1, expectedPricePaise: 280000 },
          { variantId: fixture.noPriceVariant, quantity: 1, expectedPricePaise: 100000 },
          { variantId: 999999, quantity: 1, expectedPricePaise: 100000 },
        ],
        customer,
      },
      'bad-items-0001',
    );
    expect(outcome).toEqual({
      status: 409,
      body: {
        error: 'items_unavailable',
        items: [
          { variantId: fixture.unpublishedVariant, code: null, title: null, reason: 'unpublished' },
          {
            variantId: fixture.offVariant,
            code: 'SC-1016-BLM',
            title: 'SCUBA Basin Mixer',
            reason: 'unavailable',
          },
          { variantId: fixture.noPriceVariant, code: null, title: null, reason: 'unpublished' },
          { variantId: 999999, code: null, title: null, reason: 'not_found' },
        ],
      },
    });
    expect((await db.prepare('SELECT COUNT(*) AS n FROM orders').first<{ n: number }>())?.n).toBe(0);
  });

  it('prevents adding an item that was switched off before checkout', async () => {
    expect(await updateVariantAvailability(db, fixture.variantA, false)).toBe(true);
    expect(await updateVariantAvailability(db, 999999, false)).toBe(false);

    const outcome = await createOrder(
      db,
      config,
      {
        items: [{ variantId: fixture.variantA, quantity: 1, expectedPricePaise: 199900 }],
        customer,
      },
      'off-key-0001',
    );
    expect(outcome.status).toBe(409);
    if (outcome.status !== 409) return;
    expect(outcome.body).toMatchObject({
      error: 'items_unavailable',
      items: [{ variantId: fixture.variantA, reason: 'unavailable' }],
    });

    await updateVariantAvailability(db, fixture.variantA, true);
    const allowed = await createOrder(
      db,
      config,
      {
        items: [{ variantId: fixture.variantA, quantity: 1, expectedPricePaise: 199900 }],
        customer,
      },
      'off-key-0002',
    );
    expect(allowed.status).toBe(201);
  });

  it('returns a public order view with photos but never customer details', async () => {
    const created = await createOrder(
      db,
      config,
      {
        items: [
          { variantId: fixture.variantB, quantity: 1, expectedPricePaise: 119000 },
          { variantId: fixture.variantA, quantity: 1, expectedPricePaise: 199900 },
        ],
        customer: { ...customer, note: 'Private note', gstin: '29ABCDE1234F1Z5' },
      },
      'public-key-0001',
    );
    expect(created.status).toBe(201);
    if (created.status !== 201) return;

    const view = await getPublicOrder(db, created.body.order.token);
    expect(view).not.toBeNull();
    expect(view).toMatchObject({
      orderNumber: created.body.order.number,
      token: created.body.order.token,
      status: 'new',
      totalPaise: 318900,
      itemCount: 2,
    });
    expect(view?.items).toEqual([
      {
        productCode: 'SC-1016-BLM',
        title: 'SCUBA Basin Mixer',
        finishLabel: 'Chrome Plated',
        sizeLabel: '150 x 150mm',
        quantity: 1,
        unitPricePaise: 119000,
        lineTotalPaise: 119000,
        imageUrl: '/images/products/sc-1016-blm.jpg',
        imageWidth: 1200,
        imageHeight: 900,
        isLowRes: false,
      },
      {
        productCode: 'SC-1016-BLM',
        title: 'SCUBA Basin Mixer',
        finishLabel: 'Black Matt',
        sizeLabel: '150 x 150mm',
        quantity: 1,
        unitPricePaise: 199900,
        lineTotalPaise: 199900,
        imageUrl: '/images/products/sc-1016-blm.jpg',
        imageWidth: 1200,
        imageHeight: 900,
        isLowRes: false,
      },
    ]);
    const serialised = JSON.stringify(view);
    expect(serialised).not.toContain('Asha Rao');
    expect(serialised).not.toContain('9876543210');
    expect(serialised).not.toContain('560001');
    expect(serialised).not.toContain('Private note');
    expect(serialised).not.toContain('29ABCDE1234F1Z5');
    expect(serialised).not.toContain('customer');
    expect(Object.keys(view!).sort()).toEqual([
      'createdAt',
      'itemCount',
      'items',
      'orderNumber',
      'status',
      'token',
      'totalPaise',
    ]);
    expect(await getPublicOrder(db, 'not-a-real-token')).toBeNull();
  });

  it('keeps showing a low-res order image at natural snapshot metadata', async () => {
    // Insert a published product with a low-res primary image to check flags survive.
    const brandId = await db.prepare("SELECT id FROM brands WHERE slug = 'scuba'").first<{ id: number }>();
    const categoryId = await db.prepare("SELECT id FROM categories WHERE slug = 'faucets'").first<{ id: number }>();
    const productId = await insert(
      `INSERT INTO products (brand_id, category_id, code, slug, title, source_category, status)
       VALUES (?, ?, 'SC-4007-LOW', 'scuba-sc-4007-low', 'SCUBA Low Res Shower — SC-4007-LOW', 'Shower', 'published')`,
      brandId!.id,
      categoryId!.id,
    );
    const variantId = await insert(
      `INSERT INTO variants (product_id, finish_label, finish_code, size_label, mrp_paise, selling_price_paise, available, is_default)
       VALUES (?, 'Chrome', 'CP', '200mm', 500000, NULL, 1, 1)`,
      productId,
    );
    await insert(
      `INSERT INTO images (product_id, variant_id, r2_key, width, height, kind, position, is_primary, is_low_res, alt)
       VALUES (?, ?, 'products/scuba/sc-4007-low/tiny.png', 180, 135, 'cutout', 0, 1, 1, 'Low res')`,
      productId,
      variantId,
    );

    const created = await createOrder(
      db,
      config,
      { items: [{ variantId, quantity: 1, expectedPricePaise: 500000 }], customer },
      'lowres-key-0001',
    );
    expect(created.status).toBe(201);
    if (created.status !== 201) return;
    const view = await getPublicOrder(db, created.body.order.token);
    expect(view?.items[0]).toMatchObject({
      imageUrl: '/images/products/sc-4007-low.png',
      imageWidth: 180,
      imageHeight: 135,
      isLowRes: true,
    });
  });

  it('lists orders for admin with contact details and updates statuses', async () => {
    const first = await createOrder(
      db,
      config,
      {
        items: [{ variantId: fixture.variantA, quantity: 1, expectedPricePaise: 199900 }],
        customer,
      },
      'admin-key-0001',
    );
    const second = await createOrder(
      db,
      config,
      {
        items: [{ variantId: fixture.variantB, quantity: 3, expectedPricePaise: 119000 }],
        customer: { ...customer, name: 'Ravi Kumar', phone: '9123456780', pin: '400001' },
      },
      'admin-key-0002',
    );
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    const orders = await listAdminOrders(db);
    expect(orders).toHaveLength(2);
    // Newest first.
    expect(orders[0]).toMatchObject({
      customerName: 'Ravi Kumar',
      customerPhone: '9123456780',
      customerPin: '400001',
      totalPaise: 357000,
      itemCount: 3,
      status: 'new',
      items: [{ code: 'SC-1016-BLM', finishLabel: 'Chrome Plated', quantity: 3, unitPricePaise: 119000 }],
    });
    expect(orders[1]).toMatchObject({
      customerName: 'Asha Rao',
      customerPhone: '9876543210',
      totalPaise: 199900,
      itemCount: 1,
    });

    expect(await updateOrderStatus(db, orders[0]!.id, 'contacted')).toBe(true);
    expect(await updateOrderStatus(db, 999999, 'paid')).toBe(false);
    const updated = await listAdminOrders(db);
    expect(updated[0]?.status).toBe('contacted');
    expect(updated[1]?.status).toBe('new');
  });

  it('searches variants for admin, escapes wildcards and sorts published first', async () => {
    const byCode = await searchAdminVariants(db, 'sc-1016');
    expect(byCode.length).toBe(3);
    expect(byCode[0]).toMatchObject({
      productId: fixture.publishedId,
      code: 'SC-1016-BLM',
      status: 'published',
    });
    expect(byCode.some((row) => row.available === false)).toBe(true);

    const byTitle = await searchAdminVariants(db, 'Hidden');
    expect(byTitle).toHaveLength(1);
    expect(byTitle[0]).toMatchObject({
      code: 'SC-9001-TEST',
      status: 'unpublished',
      variantId: fixture.unpublishedVariant,
    });

    expect(await searchAdminVariants(db, '%')).toEqual([]);
    expect(await searchAdminVariants(db, '_')).toEqual([]);
    expect(await searchAdminVariants(db, '   ')).toEqual([]);

    const limited = await searchAdminVariants(db, 'SC-', 2);
    expect(limited).toHaveLength(2);
  });
});

describe('worker API routes', () => {
  const bindings = (): AppBindings =>
    ({
      DB: db,
      ...config,
      STORE_NAME: config.storeName,
      STORE_WHATSAPP: config.storeWhatsapp,
      STORE_REPLY_HOURS: config.storeReplyHours,
      PUBLIC_SITE_URL: config.siteUrl,
      ENVIRONMENT: config.environment,
    }) as unknown as AppBindings;

  async function postOrder(body: unknown, key: string | null, ip = '203.0.113.5') {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'cf-connecting-ip': ip,
    };
    if (key !== null) headers['idempotency-key'] = key;
    return api.request('/orders', { method: 'POST', headers, body: JSON.stringify(body) }, bindings());
  }

  const validBody = () => ({
    items: [{ variantId: fixture.variantA, quantity: 2, expectedPricePaise: 199900 }],
    customer: { name: 'Asha Rao', phone: '+91 98765 43210', pin: '560001' },
  });

  it('creates, replays and validates orders over HTTP', async () => {
    const health = await api.request('/health', {}, bindings());
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, database: 'ok', environment: 'development' });

    const missingKey = await postOrder(validBody(), null);
    expect(missingKey.status).toBe(400);
    expect(await missingKey.json()).toMatchObject({ error: 'invalid_input' });

    const badJson = await api.request(
      '/orders',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': 'bad-json-0001' },
        body: '{not json',
      },
      bindings(),
    );
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toEqual({ error: 'invalid_json' });

    const invalid = await postOrder(
      {
        items: [{ variantId: fixture.variantA, quantity: 0, expectedPricePaise: 199900 }],
        customer: { name: '', phone: '123', pin: '000000' },
      },
      'invalid-key-0001',
    );
    expect(invalid.status).toBe(400);
    const invalidBody = (await invalid.json()) as { error: string; issues: { path: string }[] };
    expect(invalidBody.error).toBe('invalid_input');
    expect(invalidBody.issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining(['items.0.quantity', 'customer.name', 'customer.phone', 'customer.pin']),
    );

    const created = await postOrder(validBody(), 'http-key-0001');
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      order: { number: string; token: string; totalPaise: number };
      replayed: boolean;
      whatsappUrl: string;
      message: string;
    };
    expect(createdBody.replayed).toBe(false);
    expect(createdBody.order.totalPaise).toBe(399800);
    // Customer input is normalised before storage.
    const stored = await db
      .prepare('SELECT customer_phone FROM orders WHERE idempotency_key = ?')
      .bind('http-key-0001')
      .first<{ customer_phone: string }>();
    expect(stored?.customer_phone).toBe('9876543210');

    const replay = await postOrder(validBody(), 'http-key-0001');
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({
      replayed: true,
      order: { number: createdBody.order.number, token: createdBody.order.token },
    });

    const stale = await postOrder(
      {
        items: [{ variantId: fixture.variantA, quantity: 1, expectedPricePaise: 100 }],
        customer: validBody().customer,
      },
      'http-key-0002',
    );
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      error: 'price_changed',
      changes: [{ variantId: fixture.variantA, currentPricePaise: 199900 }],
    });

    const off = await postOrder(
      {
        items: [{ variantId: fixture.offVariant, quantity: 1, expectedPricePaise: 280000 }],
        customer: validBody().customer,
      },
      'http-key-0003',
    );
    expect(off.status).toBe(409);
    expect(await off.json()).toMatchObject({
      error: 'items_unavailable',
      items: [{ variantId: fixture.offVariant, reason: 'unavailable' }],
    });
  });

  it('rate-limits order creation per IP but still replays a saved order on double tap', async () => {
    const small = {
      ...bindings(),
      ORDER_RATE_LIMIT_MAX: '2',
      ORDER_RATE_LIMIT_WINDOW_SECONDS: '120',
    } as unknown as AppBindings;

    const body = {
      items: [{ variantId: fixture.variantA, quantity: 1, expectedPricePaise: 199900 }],
      customer: { name: 'Asha Rao', phone: '9876543210', pin: '560001' },
    };
    const send = (key: string) =>
      api.request(
        '/orders',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'idempotency-key': key,
            'cf-connecting-ip': '198.51.100.7',
          },
          body: JSON.stringify(body),
        },
        small,
      );

    const first = await send('limit-key-0001');
    expect(first.status).toBe(201);
    const second = await send('limit-key-0002');
    expect(second.status).toBe(201);
    const third = await send('limit-key-0003');
    expect(third.status).toBe(429);
    expect(third.headers.get('retry-after')).toMatch(/^\d+$/);
    expect(await third.json()).toMatchObject({ error: 'rate_limited', retryAfterSeconds: 120 });

    // Replaying the first saved order still returns it even though the IP is limited.
    const replay = await send('limit-key-0001');
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ replayed: true });

    // A different IP has its own bucket.
    const otherIp = await api.request(
      '/orders',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': 'limit-key-0004',
          'cf-connecting-ip': '198.51.100.8',
        },
        body: JSON.stringify(body),
      },
      small,
    );
    expect(otherIp.status).toBe(201);
  });

  it('serves live availability and never marks unpublished, off or unpriced variants available', async () => {
    await updateVariantAvailability(db, fixture.variantA, false);
    const ids = [
      fixture.variantA,
      fixture.variantB,
      fixture.unpublishedVariant,
      fixture.noPriceVariant,
      999999,
    ];
    const response = await api.request(
      `/catalogue/availability?variantIds=${ids.join(',')},${fixture.variantA}`,
      {},
      bindings(),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      variants: Array<Record<string, unknown>>;
    };
    expect(body.variants).toEqual([
      {
        id: fixture.variantA,
        found: true,
        productId: fixture.publishedId,
        published: true,
        mrpPaise: 250000,
        sellingPricePaise: 199900,
        effectivePricePaise: 199900,
        available: false,
      },
      {
        id: fixture.variantB,
        found: true,
        productId: fixture.publishedId,
        published: true,
        mrpPaise: 119000,
        sellingPricePaise: null,
        effectivePricePaise: 119000,
        available: true,
      },
      {
        id: fixture.unpublishedVariant,
        found: true,
        productId: expect.any(Number),
        published: false,
        mrpPaise: 150000,
        sellingPricePaise: null,
        effectivePricePaise: 150000,
        available: false,
      },
      {
        id: fixture.noPriceVariant,
        found: true,
        productId: expect.any(Number),
        published: false,
        mrpPaise: null,
        sellingPricePaise: null,
        effectivePricePaise: null,
        available: false,
      },
      { id: 999999, found: false },
    ]);

    const empty = await api.request('/catalogue/availability?variantIds=', {}, bindings());
    expect(await empty.json()).toEqual({ variants: [] });
  });

  it('rejects every admin API call without a valid Access token and fails closed when unconfigured', async () => {
    const unconfigured = await api.request('/admin/orders', {}, bindings());
    expect(unconfigured.status).toBe(503);
    expect(await unconfigured.json()).toEqual({
      error: 'admin_not_configured',
      reason: 'not_configured',
    });

    const configured = {
      ...bindings(),
      ACCESS_TEAM_DOMAIN: TEST_TEAM_DOMAIN,
      ACCESS_AUD: TEST_AUD,
    } as unknown as AppBindings;

    const noToken = await api.request('/admin/orders', {}, configured);
    expect(noToken.status).toBe(401);
    expect(await noToken.json()).toEqual({ error: 'unauthorized', reason: 'missing_token' });

    const junk = await api.request(
      '/admin/variants/search?q=SC',
      { headers: { 'cf-access-jwt-assertion': 'not-a-jwt' } },
      configured,
    );
    expect(junk.status).toBe(401);
    expect(await junk.json()).toEqual({ error: 'unauthorized', reason: 'malformed' });

    // Even the status/availability POST routes deny before validation.
    const denials = await Promise.all([
      api.request(
        `/admin/orders/1/status`,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"status":"paid"}' },
        configured,
      ),
      api.request(
        `/admin/variants/${fixture.variantA}/availability`,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"available":false}' },
        configured,
      ),
    ]);
    for (const response of denials) {
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ error: 'unauthorized' });
    }
    // Nothing was changed.
    const variant = await db
      .prepare('SELECT available FROM variants WHERE id = ?')
      .bind(fixture.variantA)
      .first<{ available: number }>();
    expect(variant?.available).toBe(1);
  });

  it('accepts a signed Access JWT on admin APIs and enforces same-origin on changes', async () => {
    const key = await createTestSigningKey();
    const token = await signTestJwt({
      payload: await validAccessPayload(Math.floor(Date.now() / 1000)),
      privateKey: key.privateKey,
    });
    const configured = {
      ...bindings(),
      ACCESS_TEAM_DOMAIN: TEST_TEAM_DOMAIN,
      ACCESS_AUD: TEST_AUD,
    } as unknown as AppBindings;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toBe(`https://${TEST_TEAM_DOMAIN}/cdn-cgi/access/certs`);
      return new Response(JSON.stringify({ keys: [key.publicJwk] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      const order = await api.request(
        '/orders',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'idempotency-key': 'admin-flow-0001',
            'cf-connecting-ip': '203.0.113.9',
          },
          body: JSON.stringify(validBody()),
        },
        configured,
      );
      expect(order.status).toBe(201);

      // Cookie-based Access sessions are accepted too.
      const list = await api.request(
        '/admin/orders',
        { headers: { cookie: `CF_Authorization=${token}` } },
        configured,
      );
      expect(list.status).toBe(200);
      const listBody = (await list.json()) as { orders: Array<{ id: number; customerPhone: string }> };
      expect(listBody.orders).toHaveLength(1);
      expect(listBody.orders[0]?.customerPhone).toBe('9876543210');
      const orderId = listBody.orders[0]!.id;

      const search = await api.request(
        '/admin/variants/search?q=SC-1016',
        { headers: { 'cf-access-jwt-assertion': token } },
        configured,
      );
      expect(search.status).toBe(200);
      const searchBody = (await search.json()) as { variants: Array<{ code: string; variantId: number }> };
      expect(searchBody.variants.length).toBe(3);

      // Cross-origin state changes are refused.
      const crossOrigin = await api.request(
        `/admin/orders/${orderId}/status`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'cf-access-jwt-assertion': token,
            origin: 'https://evil.example',
          },
          body: JSON.stringify({ status: 'paid' }),
        },
        configured,
      );
      expect(crossOrigin.status).toBe(403);
      expect(await crossOrigin.json()).toEqual({ error: 'forbidden_origin' });

      const invalidStatus = await api.request(
        `/admin/orders/${orderId}/status`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'cf-access-jwt-assertion': token,
            origin: 'https://store.test',
          },
          body: JSON.stringify({ status: 'shipped' }),
        },
        configured,
      );
      expect(invalidStatus.status).toBe(400);

      const missingOrder = await api.request(
        `/admin/orders/999999/status`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'cf-access-jwt-assertion': token,
            origin: 'https://store.test',
          },
          body: JSON.stringify({ status: 'paid' }),
        },
        configured,
      );
      expect(missingOrder.status).toBe(404);

      const status = await api.request(
        `/admin/orders/${orderId}/status`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'cf-access-jwt-assertion': token,
            origin: 'https://store.test',
          },
          body: JSON.stringify({ status: 'payment_link_sent' }),
        },
        configured,
      );
      expect(status.status).toBe(200);
      expect(await status.json()).toEqual({ ok: true, id: orderId, status: 'payment_link_sent' });

      const toggleBody = JSON.stringify({ available: false });
      const crossToggle = await api.request(
        `/admin/variants/${fixture.variantA}/availability`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'cf-access-jwt-assertion': token,
            origin: 'https://evil.example',
          },
          body: toggleBody,
        },
        configured,
      );
      expect(crossToggle.status).toBe(403);

      const invalidToggle = await api.request(
        `/admin/variants/${fixture.variantA}/availability`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'cf-access-jwt-assertion': token,
            origin: 'https://store.test',
          },
          body: JSON.stringify({ available: 'no' }),
        },
        configured,
      );
      expect(invalidToggle.status).toBe(400);

      const toggle = await api.request(
        `/admin/variants/${fixture.variantA}/availability`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'cf-access-jwt-assertion': token,
            origin: 'https://store.test',
          },
          body: toggleBody,
        },
        configured,
      );
      expect(toggle.status).toBe(200);
      expect(await toggle.json()).toEqual({ ok: true, id: fixture.variantA, available: false });

      const live = await api.request(
        `/catalogue/availability?variantIds=${fixture.variantA}`,
        {},
        configured,
      );
      const liveBody = (await live.json()) as { variants: Array<{ available: boolean }> };
      expect(liveBody.variants[0]?.available).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('guards admin APIs with the password session cookie and same-origin checks', async () => {
    const password = 'route-test-admin-password-2026';
    const passwordBindings = {
      ...bindings(),
      ADMIN_PASSWORD: password,
    } as unknown as AppBindings;

    // No cookie, a forged cookie and a cookie signed with a different password all fail closed.
    const noSession = await api.request('/admin/orders', {}, passwordBindings);
    expect(noSession.status).toBe(401);
    expect(await noSession.json()).toEqual({ error: 'unauthorized', reason: 'missing_session' });

    const forged = await api.request(
      '/admin/orders',
      { headers: { cookie: 'bath_admin_session=v1.forged.signature' } },
      passwordBindings,
    );
    expect(forged.status).toBe(401);
    expect(await forged.json()).toEqual({ error: 'unauthorized', reason: 'invalid_session' });

    // A session signed with a different password is rejected.
    const otherPasswordToken = await createAdminSessionToken('another-route-test-password-2026');
    const wrongPasswordCookie = await api.request(
      '/admin/orders',
      { headers: { cookie: `bath_admin_session=${otherPasswordToken}` } },
      passwordBindings,
    );
    expect(wrongPasswordCookie.status).toBe(401);
    expect(await wrongPasswordCookie.json()).toEqual({
      error: 'unauthorized',
      reason: 'invalid_session',
    });

    // Sign in through the login route and reuse its cookie for the admin API.
    const login = await adminAuthRoutes.request(
      'https://store.test/admin/login',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: 'https://store.test',
          'cf-connecting-ip': '203.0.113.77',
        },
        body: new URLSearchParams({ password }).toString(),
      },
      passwordBindings,
    );
    expect(login.status).toBe(303);
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).toMatch(/^bath_admin_session=v1\./);

    const created = await createOrder(
      db,
      config,
      {
        items: [{ variantId: fixture.variantA, quantity: 1, expectedPricePaise: 199900 }],
        customer,
      },
      'admin-session-order-0001',
    );
    expect(created.status).toBe(201);
    if (created.status !== 201) return;
    const orderRow = await db
      .prepare('SELECT id FROM orders WHERE order_number = ?')
      .bind(created.body.order.number)
      .first<{ id: number }>();
    const orderId = orderRow!.id;

    const list = await api.request('/admin/orders', { headers: { cookie } }, passwordBindings);
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { orders: Array<{ id: number; customerPhone: string }> };
    expect(listBody.orders).toHaveLength(1);
    expect(listBody.orders[0]).toMatchObject({ id: orderId, customerPhone: '9876543210' });

    const search = await api.request(
      '/admin/variants/search?q=SC-1016',
      { headers: { cookie } },
      passwordBindings,
    );
    expect(search.status).toBe(200);
    const searchBody = (await search.json()) as { variants: Array<{ code: string }> };
    expect(searchBody.variants).toHaveLength(3);

    // Cross-origin state changes are refused even with a valid session cookie.
    const crossOrigin = await api.request(
      `/admin/orders/${orderId}/status`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie, origin: 'https://evil.example' },
        body: JSON.stringify({ status: 'paid' }),
      },
      passwordBindings,
    );
    expect(crossOrigin.status).toBe(403);
    expect(await crossOrigin.json()).toEqual({ error: 'forbidden_origin' });
    const unchanged = await db
      .prepare('SELECT status FROM orders WHERE id = ?')
      .bind(orderId)
      .first<{ status: string }>();
    expect(unchanged?.status).toBe('new');

    const status = await api.request(
      `/admin/orders/${orderId}/status`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie, origin: 'https://store.test' },
        body: JSON.stringify({ status: 'contacted' }),
      },
      passwordBindings,
    );
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({ ok: true, id: orderId, status: 'contacted' });

    const toggle = await api.request(
      `/admin/variants/${fixture.variantA}/availability`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie, origin: 'https://store.test' },
        body: JSON.stringify({ available: false }),
      },
      passwordBindings,
    );
    expect(toggle.status).toBe(200);
    expect(await toggle.json()).toEqual({ ok: true, id: fixture.variantA, available: false });

    const live = await api.request(
      `/catalogue/availability?variantIds=${fixture.variantA}`,
      {},
      passwordBindings,
    );
    const liveBody = (await live.json()) as { variants: Array<{ available: boolean }> };
    expect(liveBody.variants[0]?.available).toBe(false);

    // Signing out clears the cookie and a missing session cannot change anything.
    const logout = await adminAuthRoutes.request(
      'https://store.test/admin/logout',
      {
        method: 'POST',
        headers: { origin: 'https://store.test', cookie },
      },
      passwordBindings,
    );
    expect(logout.status).toBe(303);
    expect(logout.headers.get('set-cookie')).toContain('Max-Age=0');

    const afterLogout = await api.request('/admin/orders', {}, passwordBindings);
    expect(afterLogout.status).toBe(401);
  });
});

describe('rate limiter', () => {
  beforeEach(() => resetRateLimits());

  it('allows up to the max inside a window, then blocks with a retry delay', () => {
    const start = 1_000_000;
    expect(checkRateLimit('ip-a', 2, 60, start)).toEqual({
      allowed: true,
      retryAfterSeconds: 0,
      remaining: 1,
    });
    expect(checkRateLimit('ip-a', 2, 60, start + 1000)).toMatchObject({ allowed: true, remaining: 0 });
    expect(checkRateLimit('ip-a', 2, 60, start + 5000)).toEqual({
      allowed: false,
      retryAfterSeconds: 55,
      remaining: 0,
    });
    // Other buckets are independent.
    expect(checkRateLimit('ip-b', 2, 60, start + 5000).allowed).toBe(true);
    // A new window starts after the duration passes.
    expect(checkRateLimit('ip-a', 2, 60, start + 60_000)).toEqual({
      allowed: true,
      retryAfterSeconds: 0,
      remaining: 1,
    });
  });
});

describe('admin auth helpers', () => {
  it('checks admin origins against both the request origin and configured site URL', () => {
    const request = new Request('https://store.test/api/admin/orders/1/status', { method: 'POST' });
    expect(isAdminOriginAllowed(request, 'https://store.test')).toBe(true);
    expect(
      isAdminOriginAllowed(
        new Request('https://store.test/api/admin/orders/1/status', {
          method: 'POST',
          headers: { origin: 'https://store.test' },
        }),
        'https://store.test',
      ),
    ).toBe(true);
    expect(
      isAdminOriginAllowed(
        new Request('https://store.test/api/admin/orders/1/status', {
          method: 'POST',
          headers: { origin: 'https://evil.example' },
        }),
        'https://store.test',
      ),
    ).toBe(false);
    expect(
      isAdminOriginAllowed(
        new Request('https://store.test/api/admin/orders/1/status', {
          method: 'POST',
          headers: { origin: 'not a url' },
        }),
        'https://store.test',
      ),
    ).toBe(false);
    expect(
      isAdminOriginAllowed(
        new Request('https://store.test/api/admin/orders/1/status', {
          method: 'POST',
          headers: { 'sec-fetch-site': 'cross-site' },
        }),
        'https://store.test',
      ),
    ).toBe(false);
  });

  it('rejects unconfigured and forged tokens before any key fetch', async () => {
    expect(await authenticateAdmin(new Request('https://store.test/admin'), {})).toEqual({
      ok: false,
      status: 503,
      reason: 'not_configured',
    });
    expect(
      await authenticateAdmin(new Request('https://store.test/admin'), {
        ACCESS_TEAM_DOMAIN: TEST_TEAM_DOMAIN,
        ACCESS_AUD: TEST_AUD,
      }),
    ).toEqual({ ok: false, status: 401, reason: 'missing_token' });
  });

  it('returns 503 when Access certs cannot be fetched', async () => {
    const key = await createTestSigningKey();
    const token = await signTestJwt({
      payload: await validAccessPayload(Math.floor(Date.now() / 1000)),
      privateKey: key.privateKey,
      header: { alg: 'RS256', typ: 'JWT', kid: TEST_KID },
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    try {
      const result = await authenticateAdmin(
        new Request('https://store.test/admin', {
          headers: { 'cf-access-jwt-assertion': token },
        }),
        { ACCESS_TEAM_DOMAIN: TEST_TEAM_DOMAIN, ACCESS_AUD: TEST_AUD },
      );
      expect(result).toEqual({ ok: false, status: 503, reason: 'jwks_unavailable' });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
