import type { D1Database } from '@cloudflare/workers-types';
import { count, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import * as schema from '../../src/lib/db/schema';
import { parseCsvObjects } from '../../src/lib/import/csv';
import { applyMigrations } from '../../src/lib/import/migrations';
import {
  buildImportPlan,
  type ImageManifest,
  type ManifestImage,
  type SourceCsvRow,
} from '../../src/lib/import/plan';
import { runImport } from '../../src/lib/import/run';
import type { CategoryMapping, FinishMapping } from '../../src/lib/mappings';

const categoryMapping = JSON.parse(
  readFileSync('data/mappings/categories.json', 'utf8'),
) as CategoryMapping;
const finishMapping = JSON.parse(
  readFileSync('data/mappings/finishes.json', 'utf8'),
) as FinishMapping;

function sourceRow(overrides: Partial<SourceCsvRow>): SourceCsvRow {
  return {
    brand: 'SCUBA',
    category: 'Floor Drainer',
    code: 'SC-A',
    finish: '',
    finish_code: 'CP',
    size: '150 x 150mm',
    mrp: '1190',
    selling_price: '',
    stock: '42',
    image_file: 'SC-A.jpg',
    image_width_px: '120',
    source_page: '200',
    review_flags: 'low-res photo',
    ...overrides,
  };
}

function manifestFor(codes: string[]): ImageManifest {
  const images: ManifestImage[] = codes.map((code, index) => ({
    code,
    file: `${code}.jpg`,
    width: index === 0 ? 1200 : 120,
    height: index === 0 ? 900 : 80,
    kind: index === 0 ? 'hero' : 'cutout',
  }));
  return { images };
}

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

describe('importer against local D1', () => {
  let proxy: Awaited<ReturnType<typeof getPlatformProxy<{ DB: D1Database }>>>;
  let db: D1Database;
  let persistDir: string;

  beforeAll(async () => {
    persistDir = mkdtempSync(join(tmpdir(), 'scuba-d1-'));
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
  });

  it('imports, updates on re-import and never duplicates', async () => {
    const orm = drizzle(db);
    const rows = [
      sourceRow({ code: 'SC-A', mrp: '1190', review_flags: 'low-res photo', stock: '42' }),
      sourceRow({ code: 'SC-B', mrp: '2490', review_flags: 'low-res photo' }),
      sourceRow({ code: 'SC-C', mrp: '', review_flags: 'several prices on page: enter by hand; low-res photo' }),
    ];
    const plan = buildImportPlan({
      rows,
      manifest: manifestFor(['SC-A', 'SC-B', 'SC-C']),
      categoryMapping,
      finishMapping,
      hashImage: (file) => `hash-${file.replace('.jpg', '')}`,
    });

    const first = await runImport(db, plan, {
      sourceFile: 'test.csv',
      sourceHash: 'hash-1',
      now: new Date('2026-01-01T00:00:00Z'),
    });
    expect(first.stats).toMatchObject({
      inserted: 3,
      updated: 0,
      unchanged: 0,
      published: 2,
      unpublished: 1,
      productsInDatabase: 3,
      variants: 3,
      images: 3,
    });

    const productRows = await orm.select().from(schema.products).all();
    const variantRows = await orm.select().from(schema.variants).all();
    const imageRows = await orm.select().from(schema.images).all();
    expect(productRows).toHaveLength(3);
    expect(variantRows).toHaveLength(3);
    expect(imageRows).toHaveLength(3);

    const productA = productRows.find((item) => item.code === 'SC-A')!;
    const productC = productRows.find((item) => item.code === 'SC-C')!;
    expect(productA).toMatchObject({
      slug: 'scuba-sc-a',
      title: 'SCUBA Floor Drainer, Chrome Plated, 150 x 150mm — SC-A',
      status: 'published',
      sourceCategory: 'Floor Drainer',
      sourcePage: 200,
      reviewFlags: 'low-res photo',
    });
    expect(productC).toMatchObject({ status: 'unpublished' });

    const variantA = variantRows.find((item) => item.productId === productA.id)!;
    expect(variantA).toMatchObject({
      finishLabel: 'Chrome Plated',
      finishCode: 'CP',
      sizeLabel: '150 x 150mm',
      sizeNormalized: '150x150mm',
      mrpPaise: 119_000,
      sellingPricePaise: null,
      available: true,
      isDefault: true,
    });
    const variantC = variantRows.find((item) => item.productId === productC.id)!;
    expect(variantC.mrpPaise).toBeNull();
    expect(variantC.sellingPricePaise).toBeNull();

    const imageA = imageRows.find((item) => item.productId === productA.id)!;
    expect(imageA).toMatchObject({
      r2Key: 'products/scuba/sc-a/hash-SC-A.jpg',
      variantId: variantA.id,
      width: 1200,
      height: 900,
      kind: 'hero',
      isPrimary: true,
      isLowRes: false,
      alt: productA.title,
    });

    // Stock is ignored: no stock column exists anywhere in the schema.
    const columns = await db.prepare('PRAGMA table_info(variants)').all<{ name: string }>();
    expect(columns.results.map((column) => column.name)).not.toContain('stock');
    const productColumns = await db.prepare('PRAGMA table_info(products)').all<{ name: string }>();
    expect(productColumns.results.map((column) => column.name)).not.toContain('stock');

    // Running the same import again changes nothing and creates no duplicates.
    const second = await runImport(db, plan, { sourceFile: 'test.csv', sourceHash: 'hash-1' });
    expect(second.stats).toMatchObject({
      inserted: 0,
      updated: 0,
      unchanged: 3,
      productsInDatabase: 3,
      variants: 3,
      images: 3,
    });
    const idsAfterSecond = (await orm.select().from(schema.products).all())
      .map((item) => `${item.code}:${item.id}`)
      .sort();
    expect(idsAfterSecond).toEqual(productRows.map((item) => `${item.code}:${item.id}`).sort());

    // Admin toggles availability off; the next import updates price/finish in
    // place, keeps the same product row, and never resets `available`.
    await orm
      .update(schema.variants)
      .set({ available: false })
      .where(eq(schema.variants.id, variantA.id))
      .run();

    const changedPlan = buildImportPlan({
      rows: [
        sourceRow({ code: 'SC-A', mrp: '1290', finish: 'ROSE GOLD', finish_code: 'RG' }),
        rows[1]!,
        rows[2]!,
      ],
      manifest: manifestFor(['SC-A', 'SC-B', 'SC-C']),
      categoryMapping,
      finishMapping,
      hashImage: (file) => `hash-${file.replace('.jpg', '')}`,
    });
    const third = await runImport(db, changedPlan, { sourceFile: 'test.csv', sourceHash: 'hash-2' });
    expect(third.stats).toMatchObject({ inserted: 0, updated: 1, unchanged: 2 });

    const updatedProduct = await orm
      .select()
      .from(schema.products)
      .where(eq(schema.products.code, 'SC-A'))
      .get();
    expect(updatedProduct?.id).toBe(productA.id);
    expect(updatedProduct?.title).toBe(
      'SCUBA Floor Drainer, Rose Gold, 150 x 150mm — SC-A',
    );
    const updatedVariant = await orm
      .select()
      .from(schema.variants)
      .where(eq(schema.variants.productId, productA.id))
      .get();
    expect(updatedVariant).toMatchObject({
      id: variantA.id,
      mrpPaise: 129_000,
      finishLabel: 'Rose Gold',
      finishCode: 'RG',
      available: false,
    });

    const runs = await orm.select().from(schema.importRuns).all();
    expect(runs).toHaveLength(3);
    expect(runs.every((run) => run.status === 'succeeded')).toBe(true);
  });

  it('imports the full catalogue once and is idempotent on the second run', async () => {
    const orm = drizzle(db);
    const rows = parseCsvObjects(
      readFileSync('data/raw/scuba_all_products.csv', 'utf8'),
    ) as unknown as SourceCsvRow[];
    const baselineRows = parseCsvObjects(
      readFileSync('data/baseline/scuba_all_products.csv', 'utf8'),
    ) as unknown as SourceCsvRow[];
    const manifest = JSON.parse(
      readFileSync('data/raw/image_manifest.json', 'utf8'),
    ) as ImageManifest;

    const plan = buildImportPlan({
      rows,
      manifest,
      categoryMapping,
      finishMapping,
      baselineRows,
      hashImage: (file) => `h-${file.replace('.jpg', '')}`,
    });

    const first = await runImport(db, plan, { sourceFile: 'data/raw/scuba_all_products.csv', sourceHash: 'full-1' });
    expect(first.stats).toMatchObject({
      inserted: 1280,
      updated: 0,
      unchanged: 0,
      published: 919,
      unpublished: 361,
      productsInDatabase: 1280,
      variants: 1280,
      images: 1268,
    });

    const second = await runImport(db, plan, { sourceFile: 'data/raw/scuba_all_products.csv', sourceHash: 'full-1' });
    expect(second.stats).toMatchObject({
      inserted: 0,
      updated: 0,
      unchanged: 1280,
      productsInDatabase: 1280,
      variants: 1280,
      images: 1268,
    });

    const [{ value: productCount } = { value: 0 }] = await orm
      .select({ value: count() })
      .from(schema.products)
      .all();
    expect(productCount).toBe(1280);

    const publishedRows = await orm
      .select()
      .from(schema.products)
      .where(eq(schema.products.status, 'published'))
      .all();
    expect(publishedRows).toHaveLength(919);
    for (const product of publishedRows) {
      const blocking = (product.reviewFlags ?? '')
        .split(';')
        .map((flag) => flag.trim())
        .filter((flag) => flag && flag !== 'low-res photo');
      expect(blocking).toEqual([]);
    }

    // Every published variant has an MRP; every row without MRP is unpublished.
    const allVariants = await orm.select().from(schema.variants).all();
    const variantsByProduct = new Map(allVariants.map((variant) => [variant.productId, variant]));
    for (const product of await orm.select().from(schema.products).all()) {
      const variant = variantsByProduct.get(product.id);
      expect(variant).toBeDefined();
      expect(variant?.sellingPricePaise).toBeNull();
      if (variant?.mrpPaise === null) expect(product.status).toBe('unpublished');
      if (product.status === 'published') expect(variant?.mrpPaise).not.toBeNull();
    }

    // Spot checks against the approved extraction.
    const byCode = new Map(
      (await orm.select().from(schema.products).all()).map((product) => [product.code, product]),
    );
    const images = await orm.select().from(schema.images).all();
    const imageByProduct = new Map(images.map((image) => [image.productId, image]));

    const heroShower = byCode.get('SC-4007-BLM')!;
    expect(heroShower.status).toBe('published');
    expect(imageByProduct.get(heroShower.id)).toMatchObject({
      width: 1078,
      kind: 'hero',
      isLowRes: false,
    });

    // SC-9530 appears on several pages; the conflicting duplicate keeps the
    // baseline listing (flagged) instead of silently swapping the product.
    const repeated = byCode.get('SC-9530')!;
    expect(repeated.status).toBe('unpublished');
    expect(repeated.sourceCategory).toBe('Art White Basin');

    const basin = byCode.get('SC-9815-BLM')!;
    expect(basin.title).toBe(
      'SCUBA Timeless Aesthetics Basin, Black Matt, 24”x14” — SC-9815-BLM',
    );
    expect(basin.slug).toBe('scuba-sc-9815-blm');

    const noPhoto = byCode.get('SC-4012-RG')!;
    expect(noPhoto.status).toBe('unpublished');
    expect(imageByProduct.has(noPhoto.id)).toBe(false);

    expect(images.filter((image) => image.kind === 'hero')).toHaveLength(242);
    expect(images.filter((image) => image.kind === 'cutout')).toHaveLength(1026);
    expect(images.every((image) => image.isLowRes === (image.width < 400))).toBe(true);
  }, 180_000);
});
