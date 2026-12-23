import type { D1Database } from '@cloudflare/workers-types';
import type { ServerConfig } from './config';
import { ORDER_STATUSES, type OrderStatus } from './db/schema';
import { displayName } from './catalogue/helpers';
import {
  ORDER_LISTED_ITEMS,
  generateOrderNumber,
  orderItemCount,
  orderTotalPaise,
  publicImagePath,
  randomToken,
  type CreateOrderInput,
} from './orders';
import { buildOrderWhatsappMessage, buildWhatsappUrl } from './whatsapp';

export type UnavailableReason = 'not_found' | 'unpublished' | 'unavailable' | 'no_price';

export interface UnavailableItem {
  variantId: number;
  code: string | null;
  title: string | null;
  reason: UnavailableReason;
}

export interface PriceChange {
  variantId: number;
  code: string;
  title: string;
  previousPricePaise: number;
  currentPricePaise: number;
}

export interface ApiOrder {
  number: string;
  token: string;
  url: string;
  status: OrderStatus;
  totalPaise: number;
  itemCount: number;
  createdAt: string;
}

export interface CreateOrderSuccess {
  order: ApiOrder;
  whatsappUrl: string;
  message: string;
  replayed: boolean;
}

export type CreateOrderOutcome =
  | { status: 200 | 201; body: CreateOrderSuccess }
  | { status: 409; body: { error: 'price_changed'; changes: PriceChange[] } }
  | { status: 409; body: { error: 'items_unavailable'; items: UnavailableItem[] } };

interface VariantRow {
  variant_id: number;
  product_id: number;
  finish_label: string | null;
  finish_code: string | null;
  size_label: string | null;
  mrp_paise: number | null;
  selling_price_paise: number | null;
  available: number;
  code: string;
  slug: string;
  title: string;
  status: 'published' | 'unpublished';
  r2_key: string | null;
}

interface OrderRow {
  id: number;
  order_number: string;
  token: string;
  idempotency_key: string;
  status: OrderStatus;
  customer_name: string;
  customer_phone: string;
  customer_pin: string;
  customer_note: string | null;
  customer_gstin: string | null;
  subtotal_paise: number;
  total_paise: number;
  item_count: number;
  created_at: number;
  updated_at: number;
}

interface ResolvedItem {
  variantId: number;
  code: string;
  title: string;
  finishLabel: string | null;
  sizeLabel: string | null;
  unitPricePaise: number;
  quantity: number;
  lineTotalPaise: number;
  imageKey: string | null;
}

function isUniqueError(error: unknown): boolean {
  return /UNIQUE constraint failed/i.test(String(error));
}

function buildOrderSuccess(
  order: {
    orderNumber: string;
    token: string;
    status: OrderStatus;
    totalPaise: number;
    itemCount: number;
    createdAt: number;
  },
  lines: { code: string; quantity: number }[],
  config: ServerConfig,
  replayed: boolean,
): CreateOrderSuccess {
  const url = `${config.siteUrl}/o/${order.token}`;
  const message = buildOrderWhatsappMessage({
    orderUrl: url,
    orderNumber: order.orderNumber,
    lines,
    totalPaise: order.totalPaise,
    maxListedItems: ORDER_LISTED_ITEMS,
  });
  return {
    order: {
      number: order.orderNumber,
      token: order.token,
      url,
      status: order.status,
      totalPaise: order.totalPaise,
      itemCount: order.itemCount,
      createdAt: new Date(order.createdAt).toISOString(),
    },
    whatsappUrl: buildWhatsappUrl(config.storeWhatsapp, message),
    message,
    replayed,
  };
}

async function findOrderByKey(db: D1Database, key: string): Promise<OrderRow | null> {
  return db.prepare('SELECT * FROM orders WHERE idempotency_key = ?').bind(key).first<OrderRow>();
}

async function orderLinesForMessage(
  db: D1Database,
  orderId: number,
): Promise<{ code: string; quantity: number }[]> {
  const result = await db
    .prepare('SELECT product_code, quantity FROM order_items WHERE order_id = ? ORDER BY id')
    .bind(orderId)
    .all<{ product_code: string; quantity: number }>();
  return result.results.map((row) => ({ code: row.product_code, quantity: row.quantity }));
}

async function replaySuccess(db: D1Database, row: OrderRow, config: ServerConfig): Promise<CreateOrderOutcome> {
  const lines = await orderLinesForMessage(db, row.id);
  return {
    status: 200,
    body: buildOrderSuccess(
      {
        orderNumber: row.order_number,
        token: row.token,
        status: row.status,
        totalPaise: row.total_paise,
        itemCount: row.item_count,
        createdAt: row.created_at,
      },
      lines,
      config,
      true,
    ),
  };
}

const PRIMARY_IMAGE_JOIN = `LEFT JOIN images i ON i.id = (
         SELECT i2.id FROM images i2
         WHERE i2.product_id = p.id AND i2.is_primary = 1
         ORDER BY i2.position, i2.id LIMIT 1
       )`;

async function loadVariants(db: D1Database, variantIds: number[]): Promise<Map<number, VariantRow>> {
  const unique = [...new Set(variantIds)];
  if (unique.length === 0) return new Map();
  const placeholders = unique.map(() => '?').join(', ');
  const result = await db
    .prepare(
      `SELECT v.id AS variant_id, v.product_id, v.finish_label, v.finish_code, v.size_label,
              v.mrp_paise, v.selling_price_paise, v.available,
              p.code, p.slug, p.title, p.status,
              i.r2_key
       FROM variants v
       JOIN products p ON p.id = v.product_id
       ${PRIMARY_IMAGE_JOIN}
       WHERE v.id IN (${placeholders})`,
    )
    .bind(...unique)
    .all<VariantRow>();
  return new Map(result.results.map((row) => [row.variant_id, row]));
}

/**
 * Returns the original order when a client retries with the same idempotency
 * key. Used before the rate limiter so a double tap is safe even when the
 * caller has just hit the limit.
 */
export async function replayOrderByKey(
  db: D1Database,
  config: ServerConfig,
  idempotencyKey: string,
): Promise<CreateOrderSuccess | null> {
  const existing = await findOrderByKey(db, idempotencyKey);
  if (!existing) return null;
  const lines = await orderLinesForMessage(db, existing.id);
  return buildOrderSuccess(
    {
      orderNumber: existing.order_number,
      token: existing.token,
      status: existing.status,
      totalPaise: existing.total_paise,
      itemCount: existing.item_count,
      createdAt: existing.created_at,
    },
    lines,
    config,
    true,
  );
}

/**
 * Create an order from a validated payload. Prices, availability and titles
 * always come from D1, never from the client. Repeating the same idempotency
 * key returns the original order instead of creating a duplicate.
 */
export async function createOrder(
  db: D1Database,
  config: ServerConfig,
  input: CreateOrderInput,
  idempotencyKey: string,
): Promise<CreateOrderOutcome> {
  const existing = await findOrderByKey(db, idempotencyKey);
  if (existing) return replaySuccess(db, existing, config);

  const rows = await loadVariants(
    db,
    input.items.map((item) => item.variantId),
  );

  const unavailable: UnavailableItem[] = [];
  const priceChanges: PriceChange[] = [];
  const resolved: ResolvedItem[] = [];

  for (const line of input.items) {
    const row = rows.get(line.variantId);
    if (!row) {
      unavailable.push({ variantId: line.variantId, code: null, title: null, reason: 'not_found' });
      continue;
    }

    const name = displayName(row.title, row.code, row.finish_label, row.size_label);

    if (row.status !== 'published') {
      unavailable.push({ variantId: line.variantId, code: null, title: null, reason: 'unpublished' });
      continue;
    }
    if (!row.available) {
      unavailable.push({ variantId: line.variantId, code: row.code, title: name, reason: 'unavailable' });
      continue;
    }

    const currentPrice = row.selling_price_paise ?? row.mrp_paise;
    if (currentPrice === null || currentPrice <= 0) {
      unavailable.push({ variantId: line.variantId, code: row.code, title: name, reason: 'no_price' });
      continue;
    }

    if (currentPrice !== line.expectedPricePaise) {
      priceChanges.push({
        variantId: line.variantId,
        code: row.code,
        title: name,
        previousPricePaise: line.expectedPricePaise,
        currentPricePaise: currentPrice,
      });
    }

    resolved.push({
      variantId: line.variantId,
      code: row.code,
      title: name,
      finishLabel: row.finish_label ?? row.finish_code ?? null,
      sizeLabel: row.size_label,
      unitPricePaise: currentPrice,
      quantity: line.quantity,
      lineTotalPaise: currentPrice * line.quantity,
      imageKey: publicImagePath(row.code, row.r2_key),
    });
  }

  if (unavailable.length > 0) {
    return { status: 409, body: { error: 'items_unavailable', items: unavailable } };
  }

  if (priceChanges.length > 0) {
    return { status: 409, body: { error: 'price_changed', changes: priceChanges } };
  }

  const customer = input.customer;
  const totalPaise = orderTotalPaise(resolved);
  const itemCount = orderItemCount(resolved);
  const now = Date.now();

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const orderNumber = generateOrderNumber(new Date(now));
    const token = randomToken(32);

    const insertOrder = db
      .prepare(
        `INSERT INTO orders
          (order_number, token, idempotency_key, status, customer_name, customer_phone, customer_pin,
           customer_note, customer_gstin, subtotal_paise, total_paise, item_count, created_at, updated_at)
         VALUES (?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        orderNumber,
        token,
        idempotencyKey,
        customer.name,
        customer.phone,
        customer.pin,
        customer.note ?? null,
        customer.gstin ?? null,
        totalPaise,
        totalPaise,
        itemCount,
        now,
        now,
      );

    const insertItems = resolved.map((item) =>
      db
        .prepare(
          `INSERT INTO order_items
            (order_id, variant_id, product_code, title, finish_label, size_label,
             unit_price_paise, quantity, line_total_paise, image_key)
           SELECT id, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM orders WHERE order_number = ?`,
        )
        .bind(
          item.variantId,
          item.code,
          item.title,
          item.finishLabel,
          item.sizeLabel,
          item.unitPricePaise,
          item.quantity,
          item.lineTotalPaise,
          item.imageKey,
          orderNumber,
        ),
    );

    try {
      await db.batch([insertOrder, ...insertItems]);
      return {
        status: 201,
        body: buildOrderSuccess(
          {
            orderNumber,
            token,
            status: 'new',
            totalPaise,
            itemCount,
            createdAt: now,
          },
          resolved,
          config,
          false,
        ),
      };
    } catch (error) {
      if (isUniqueError(error)) {
        if (/idempotency_key/i.test(String(error))) {
          const raced = await findOrderByKey(db, idempotencyKey);
          if (raced) return replaySuccess(db, raced, config);
        }
        if (/order_number|orders\.token/i.test(String(error))) continue;
      }
      throw error;
    }
  }

  throw new Error('Could not allocate a unique order number');
}

export interface PublicOrderItem {
  productCode: string;
  title: string;
  finishLabel: string | null;
  sizeLabel: string | null;
  quantity: number;
  unitPricePaise: number;
  lineTotalPaise: number;
  imageUrl: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  isLowRes: boolean;
}

export interface PublicOrder {
  orderNumber: string;
  token: string;
  status: OrderStatus;
  totalPaise: number;
  itemCount: number;
  createdAt: number;
  items: PublicOrderItem[];
}

/**
 * Public order view for /o/<token>. Deliberately excludes customer name,
 * phone, PIN code, note and GSTIN.
 */
export async function getPublicOrder(db: D1Database, token: string): Promise<PublicOrder | null> {
  const order = await db
    .prepare(
      `SELECT order_number, token, status, total_paise, item_count, created_at
       FROM orders WHERE token = ?`,
    )
    .bind(token)
    .first<{
      order_number: string;
      token: string;
      status: OrderStatus;
      total_paise: number;
      item_count: number;
      created_at: number;
    }>();
  if (!order) return null;

  const items = await db
    .prepare(
      `SELECT oi.product_code, oi.title, oi.finish_label, oi.size_label,
              oi.quantity, oi.unit_price_paise, oi.line_total_paise, oi.image_key,
              i.width AS image_width, i.height AS image_height, i.is_low_res AS image_is_low_res
       FROM order_items oi
       LEFT JOIN variants v ON v.id = oi.variant_id
       LEFT JOIN images i ON i.id = (
         SELECT i2.id FROM images i2
         WHERE i2.product_id = v.product_id AND i2.is_primary = 1
         ORDER BY i2.position, i2.id LIMIT 1
       )
       WHERE oi.order_id = (SELECT id FROM orders WHERE token = ?)
       ORDER BY oi.id`,
    )
    .bind(token)
    .all<{
      product_code: string;
      title: string;
      finish_label: string | null;
      size_label: string | null;
      quantity: number;
      unit_price_paise: number;
      line_total_paise: number;
      image_key: string | null;
      image_width: number | null;
      image_height: number | null;
      image_is_low_res: number | null;
    }>();

  return {
    orderNumber: order.order_number,
    token: order.token,
    status: order.status,
    totalPaise: order.total_paise,
    itemCount: order.item_count,
    createdAt: order.created_at,
    items: items.results.map((item) => ({
      productCode: item.product_code,
      title: item.title,
      finishLabel: item.finish_label,
      sizeLabel: item.size_label,
      quantity: item.quantity,
      unitPricePaise: item.unit_price_paise,
      lineTotalPaise: item.line_total_paise,
      imageUrl: item.image_key,
      imageWidth: item.image_width,
      imageHeight: item.image_height,
      isLowRes: Boolean(item.image_is_low_res),
    })),
  };
}

export interface AdminOrder {
  id: number;
  orderNumber: string;
  token: string;
  status: OrderStatus;
  customerName: string;
  customerPhone: string;
  customerPin: string;
  customerNote: string | null;
  customerGstin: string | null;
  totalPaise: number;
  itemCount: number;
  createdAt: number;
  items: { code: string; title: string; finishLabel: string | null; quantity: number; unitPricePaise: number }[];
}

export async function listAdminOrders(db: D1Database, limit = 100): Promise<AdminOrder[]> {
  const orders = await db
    .prepare(
      `SELECT id, order_number, token, status, customer_name, customer_phone, customer_pin,
              customer_note, customer_gstin, total_paise, item_count, created_at
       FROM orders ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .bind(limit)
    .all<{
      id: number;
      order_number: string;
      token: string;
      status: OrderStatus;
      customer_name: string;
      customer_phone: string;
      customer_pin: string;
      customer_note: string | null;
      customer_gstin: string | null;
      total_paise: number;
      item_count: number;
      created_at: number;
    }>();

  if (orders.results.length === 0) return [];

  const placeholders = orders.results.map(() => '?').join(', ');
  const items = await db
    .prepare(
      `SELECT order_id, product_code, title, finish_label, quantity, unit_price_paise
       FROM order_items WHERE order_id IN (${placeholders}) ORDER BY id`,
    )
    .bind(...orders.results.map((order) => order.id))
    .all<{
      order_id: number;
      product_code: string;
      title: string;
      finish_label: string | null;
      quantity: number;
      unit_price_paise: number;
    }>();

  const byOrder = new Map<number, AdminOrder['items']>();
  for (const item of items.results) {
    const list = byOrder.get(item.order_id) ?? [];
    list.push({
      code: item.product_code,
      title: item.title,
      finishLabel: item.finish_label,
      quantity: item.quantity,
      unitPricePaise: item.unit_price_paise,
    });
    byOrder.set(item.order_id, list);
  }

  return orders.results.map((order) => ({
    id: order.id,
    orderNumber: order.order_number,
    token: order.token,
    status: order.status,
    customerName: order.customer_name,
    customerPhone: order.customer_phone,
    customerPin: order.customer_pin,
    customerNote: order.customer_note,
    customerGstin: order.customer_gstin,
    totalPaise: order.total_paise,
    itemCount: order.item_count,
    createdAt: order.created_at,
    items: byOrder.get(order.id) ?? [],
  }));
}

export async function updateOrderStatus(
  db: D1Database,
  orderId: number,
  status: OrderStatus,
): Promise<boolean> {
  const result = await db
    .prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?')
    .bind(status, Date.now(), orderId)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export interface AdminVariantRow {
  variantId: number;
  productId: number;
  code: string;
  title: string;
  status: 'published' | 'unpublished';
  finishLabel: string | null;
  sizeLabel: string | null;
  mrpPaise: number | null;
  sellingPricePaise: number | null;
  available: boolean;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

export async function searchAdminVariants(db: D1Database, query: string, limit = 40): Promise<AdminVariantRow[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const pattern = `%${escapeLike(trimmed)}%`;
  const result = await db
    .prepare(
      `SELECT v.id AS variant_id, v.product_id, p.code, p.title, p.status,
              v.finish_label, v.size_label, v.mrp_paise, v.selling_price_paise, v.available
       FROM variants v
       JOIN products p ON p.id = v.product_id
       WHERE p.code LIKE ? ESCAPE '\\' OR p.title LIKE ? ESCAPE '\\'
       ORDER BY p.status = 'published' DESC, p.code LIMIT ?`,
    )
    .bind(pattern, pattern, limit)
    .all<{
      variant_id: number;
      product_id: number;
      code: string;
      title: string;
      status: 'published' | 'unpublished';
      finish_label: string | null;
      size_label: string | null;
      mrp_paise: number | null;
      selling_price_paise: number | null;
      available: number;
    }>();

  return result.results.map((row) => ({
    variantId: row.variant_id,
    productId: row.product_id,
    code: row.code,
    title: displayName(row.title, row.code, row.finish_label, row.size_label),
    status: row.status,
    finishLabel: row.finish_label,
    sizeLabel: row.size_label,
    mrpPaise: row.mrp_paise,
    sellingPricePaise: row.selling_price_paise,
    available: Boolean(row.available),
  }));
}

export async function updateVariantAvailability(
  db: D1Database,
  variantId: number,
  available: boolean,
): Promise<boolean> {
  const result = await db
    .prepare('UPDATE variants SET available = ?, updated_at = ? WHERE id = ?')
    .bind(available ? 1 : 0, Date.now(), variantId)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export { ORDER_STATUSES };
