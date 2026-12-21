import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

const nowMs = sql`(unixepoch() * 1000)`;

export const brands = sqliteTable('brands', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(nowMs),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(nowMs),
});

export const categories = sqliteTable('categories', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
});

export const products = sqliteTable(
  'products',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    brandId: integer('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'restrict' }),
    categoryId: integer('category_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    slug: text('slug').notNull().unique(),
    title: text('title').notNull(),
    sourceCategory: text('source_category').notNull(),
    status: text('status', { enum: ['published', 'unpublished'] })
      .notNull()
      .default('unpublished'),
    reviewFlags: text('review_flags'),
    sourcePage: integer('source_page'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(nowMs),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(nowMs),
  },
  (table) => [
    uniqueIndex('products_brand_code_unique').on(table.brandId, table.code),
    index('products_category_status_idx').on(table.categoryId, table.status),
    index('products_status_idx').on(table.status),
  ],
);

export const variants = sqliteTable(
  'variants',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    productId: integer('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    finishLabel: text('finish_label'),
    finishCode: text('finish_code'),
    sizeLabel: text('size_label'),
    sizeNormalized: text('size_normalized'),
    // Null means the price is not known yet (blank in source); such rows stay unpublished.
    mrpPaise: integer('mrp_paise'),
    // Null means sell at MRP and show one price. Never invent a discount.
    sellingPricePaise: integer('selling_price_paise'),
    // No stock quantities in this version: a single on/off switch per variant.
    available: integer('available', { mode: 'boolean' }).notNull().default(true),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(nowMs),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(nowMs),
  },
  (table) => [
    index('variants_product_idx').on(table.productId),
    check('variants_mrp_paise_check', sql`${table.mrpPaise} IS NULL OR ${table.mrpPaise} > 0`),
    check(
      'variants_selling_price_paise_check',
      sql`${table.sellingPricePaise} IS NULL OR ${table.sellingPricePaise} > 0`,
    ),
  ],
);

export const images = sqliteTable(
  'images',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    productId: integer('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    variantId: integer('variant_id').references(() => variants.id, { onDelete: 'set null' }),
    r2Key: text('r2_key').notNull().unique(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    kind: text('kind', { enum: ['hero', 'cutout', 'gallery'] }).notNull(),
    position: integer('position').notNull().default(0),
    isPrimary: integer('is_primary', { mode: 'boolean' }).notNull().default(false),
    isLowRes: integer('is_low_res', { mode: 'boolean' }).notNull().default(false),
    alt: text('alt').notNull(),
    derivatives: text('derivatives'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(nowMs),
  },
  (table) => [
    index('images_product_position_idx').on(table.productId, table.position),
    check('images_width_check', sql`${table.width} > 0`),
    check('images_height_check', sql`${table.height} > 0`),
  ],
);

export const ORDER_STATUSES = [
  'new',
  'contacted',
  'availability_confirmed',
  'payment_link_sent',
  'paid',
  'dispatched',
  'delivered',
  'cancelled',
  'refunded',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

const orderStatusList = sql.raw(ORDER_STATUSES.map((status) => `'${status}'`).join(', '));

export const orders = sqliteTable(
  'orders',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    orderNumber: text('order_number').notNull().unique(),
    token: text('token').notNull().unique(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    status: text('status', { enum: ORDER_STATUSES }).notNull().default('new'),
    customerName: text('customer_name').notNull(),
    customerPhone: text('customer_phone').notNull(),
    customerPin: text('customer_pin').notNull(),
    customerNote: text('customer_note'),
    customerGstin: text('customer_gstin'),
    subtotalPaise: integer('subtotal_paise').notNull(),
    totalPaise: integer('total_paise').notNull(),
    itemCount: integer('item_count').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(nowMs),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(nowMs),
  },
  (table) => [
    index('orders_status_idx').on(table.status),
    index('orders_created_at_idx').on(table.createdAt),
    check('orders_status_check', sql`${table.status} IN (${orderStatusList})`),
    check('orders_item_count_check', sql`${table.itemCount} > 0`),
  ],
);

export const orderItems = sqliteTable(
  'order_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    variantId: integer('variant_id').references(() => variants.id, { onDelete: 'set null' }),
    productCode: text('product_code').notNull(),
    title: text('title').notNull(),
    finishLabel: text('finish_label'),
    sizeLabel: text('size_label'),
    unitPricePaise: integer('unit_price_paise').notNull(),
    quantity: integer('quantity').notNull(),
    lineTotalPaise: integer('line_total_paise').notNull(),
    imageKey: text('image_key'),
  },
  (table) => [
    index('order_items_order_idx').on(table.orderId),
    check('order_items_quantity_check', sql`${table.quantity} > 0`),
    check('order_items_unit_price_check', sql`${table.unitPricePaise} > 0`),
    check(
      'order_items_line_total_check',
      sql`${table.lineTotalPaise} = ${table.unitPricePaise} * ${table.quantity}`,
    ),
  ],
);

export const importRuns = sqliteTable('import_runs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sourceFile: text('source_file').notNull(),
  sourceHash: text('source_hash').notNull(),
  startedAt: integer('started_at', { mode: 'timestamp_ms' }).notNull().default(nowMs),
  finishedAt: integer('finished_at', { mode: 'timestamp_ms' }),
  status: text('status', { enum: ['running', 'succeeded', 'failed'] }).notNull().default('running'),
  totalRows: integer('total_rows').notNull().default(0),
  inserted: integer('inserted').notNull().default(0),
  updated: integer('updated').notNull().default(0),
  published: integer('published').notNull().default(0),
  unpublished: integer('unpublished').notNull().default(0),
  skipped: integer('skipped').notNull().default(0),
  reportJson: text('report_json'),
  error: text('error'),
});

export type Brand = typeof brands.$inferSelect;
export type Category = typeof categories.$inferSelect;
export type Product = typeof products.$inferSelect;
export type Variant = typeof variants.$inferSelect;
export type ProductImage = typeof images.$inferSelect;
export type Order = typeof orders.$inferSelect;
export type OrderItem = typeof orderItems.$inferSelect;
export type ImportRun = typeof importRuns.$inferSelect;
