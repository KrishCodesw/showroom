import type { D1Database } from '@cloudflare/workers-types';
import type { BatchItem } from 'drizzle-orm/batch';
import { and, asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import * as schema from '../db/schema';
import type { ImportPlan, PlannedProduct } from './plan';

export interface ImportRunMeta {
  sourceFile: string;
  sourceHash: string;
  now?: Date;
}

export interface ImportRunStats {
  totalRows: number;
  uniqueProducts: number;
  inserted: number;
  updated: number;
  unchanged: number;
  skipped: number;
  staleInDatabase: number;
  published: number;
  unpublished: number;
  variants: number;
  images: number;
  productsInDatabase: number;
}

export interface ImportRunResult {
  runId: number;
  stats: ImportRunStats;
}

type Db = ReturnType<typeof drizzle>;
type Statement = BatchItem<'sqlite'>;

const BATCH_SIZE = 100;

function sameNumber(a: number | null, b: number | null): boolean {
  return a === b;
}

function sameText(a: string | null, b: string | null): boolean {
  return a === b;
}

async function nextId(db: D1Database, table: 'products' | 'variants' | 'images'): Promise<number> {
  const row = await db
    .prepare(`SELECT COALESCE(MAX(id), 0) + 1 AS next FROM ${table}`)
    .first<{ next: number }>();
  return row?.next ?? 1;
}

/**
 * Applies an import plan to D1 idempotently.
 *
 * - Products are keyed by (brand, code): a re-import updates the same row and
 *   keeps its internal id; it never creates a duplicate.
 * - Each product's default variant is updated in place. The admin-controlled
 *   `available` switch is never overwritten on update.
 * - The product's primary image is updated in place; a row without a photo in
 *   the source has its image removed.
 * - Writes are grouped into D1 batches so a full 1,280-row import stays fast.
 * - Every run is recorded in import_runs.
 */
export async function runImport(
  d1: D1Database,
  plan: ImportPlan,
  meta: ImportRunMeta,
): Promise<ImportRunResult> {
  const orm = drizzle(d1);
  const now = meta.now ?? new Date();
  const products = plan.products;

  const [runRow] = await orm
    .insert(schema.importRuns)
    .values({
      sourceFile: meta.sourceFile,
      sourceHash: meta.sourceHash,
      startedAt: now,
      status: 'running',
      totalRows: products.length,
    })
    .returning({ id: schema.importRuns.id });
  const runId = runRow!.id;

  try {
    // Categories: upsert names/order from the editable mapping; keep is_active.
    for (const target of plan.targets) {
      await orm
        .insert(schema.categories)
        .values({
          slug: target.slug,
          name: target.name,
          sortOrder: target.sortOrder,
        })
        .onConflictDoUpdate({
          target: schema.categories.slug,
          set: { name: target.name, sortOrder: target.sortOrder },
        })
        .run();
    }
    const categoryRows = await orm.select().from(schema.categories).all();
    const categoryIds = new Map(categoryRows.map((row) => [row.slug, row.id]));

    // Brand.
    await orm
      .insert(schema.brands)
      .values({
        name: plan.brand.name,
        slug: plan.brand.slug,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: schema.brands.slug,
        set: { name: plan.brand.name, updatedAt: now },
      })
      .run();
    const brandRow = await orm
      .select()
      .from(schema.brands)
      .where(eq(schema.brands.slug, plan.brand.slug))
      .get();
    if (!brandRow) throw new Error(`Brand ${plan.brand.slug} was not created`);
    const brandId = brandRow.id;

    // Preload existing state for this brand.
    const existingProducts = await orm
      .select()
      .from(schema.products)
      .where(eq(schema.products.brandId, brandId))
      .all();
    const productByCode = new Map(existingProducts.map((row) => [row.code, row]));
    const productIds = new Set(existingProducts.map((row) => row.id));

    const existingVariants = await orm
      .select()
      .from(schema.variants)
      .orderBy(asc(schema.variants.id))
      .all();
    const defaultVariantByProduct = new Map<number, schema.Variant>();
    for (const variant of existingVariants) {
      if (!productIds.has(variant.productId) || !variant.isDefault) continue;
      if (!defaultVariantByProduct.has(variant.productId)) {
        defaultVariantByProduct.set(variant.productId, variant);
      }
    }

    const existingImages = await orm
      .select()
      .from(schema.images)
      .orderBy(asc(schema.images.position), asc(schema.images.id))
      .all();
    const imagesByProduct = new Map<number, schema.ProductImage[]>();
    for (const image of existingImages) {
      if (!productIds.has(image.productId)) continue;
      const list = imagesByProduct.get(image.productId) ?? [];
      list.push(image);
      imagesByProduct.set(image.productId, list);
    }

    let nextProductId = await nextId(d1, 'products');
    let nextVariantId = await nextId(d1, 'variants');
    let nextImageId = await nextId(d1, 'images');

    const statements: Statement[] = [];
    let inserted = 0;
    let updated = 0;
    let unchanged = 0;
    let published = 0;
    let unpublished = 0;

    for (const product of products) {
      if (product.status === 'published') published += 1;
      else unpublished += 1;

      const categoryId = categoryIds.get(product.categorySlug);
      if (categoryId === undefined) {
        throw new Error(`Unknown category slug "${product.categorySlug}" for ${product.code}`);
      }

      const desiredProduct = {
        brandId,
        categoryId,
        code: product.code,
        slug: product.slug,
        title: product.title,
        sourceCategory: product.sourceCategory,
        status: product.status,
        reviewFlags: product.reviewFlags,
        sourcePage: product.sourcePage,
      };

      const existing = productByCode.get(product.code);
      let productId: number;
      let changed = false;

      if (!existing) {
        productId = nextProductId;
        nextProductId += 1;
        statements.push(
          orm.insert(schema.products).values({
            id: productId,
            ...desiredProduct,
            createdAt: now,
            updatedAt: now,
          }),
        );
        inserted += 1;
        changed = true;
      } else {
        productId = existing.id;
        const productDiffers =
          existing.categoryId !== desiredProduct.categoryId ||
          existing.slug !== desiredProduct.slug ||
          existing.title !== desiredProduct.title ||
          existing.sourceCategory !== desiredProduct.sourceCategory ||
          existing.status !== desiredProduct.status ||
          existing.reviewFlags !== desiredProduct.reviewFlags ||
          existing.sourcePage !== desiredProduct.sourcePage;
        if (productDiffers) {
          statements.push(
            orm
              .update(schema.products)
              .set({ ...desiredProduct, updatedAt: now })
              .where(eq(schema.products.id, productId)),
          );
          changed = true;
        }
      }

      // Default variant.
      const variant = planDefaultVariant(
        orm,
        product,
        productId,
        defaultVariantByProduct.get(productId),
        nextVariantId,
        now,
        statements,
      );
      if (variant.created) nextVariantId += 1;
      if (variant.changed) changed = true;

      // Primary image.
      const imageChanged = planImage(
        orm,
        product,
        productId,
        variant.id,
        imagesByProduct.get(productId) ?? [],
        nextImageId,
        now,
        statements,
      );
      if (imageChanged.created) nextImageId += 1;
      if (imageChanged.changed) changed = true;

      if (existing) {
        if (changed) updated += 1;
        else unchanged += 1;
      }
    }

    for (let i = 0; i < statements.length; i += BATCH_SIZE) {
      const chunk = statements.slice(i, i + BATCH_SIZE) as [Statement, ...Statement[]];
      await orm.batch(chunk);
    }

    const planCodes = new Set(products.map((product) => product.code));
    const staleInDatabase = existingProducts.filter((row) => !planCodes.has(row.code)).length;

    const totals = await d1
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM products) AS products,
          (SELECT COUNT(*) FROM variants) AS variants,
          (SELECT COUNT(*) FROM images) AS images`,
      )
      .first<{ products: number; variants: number; images: number }>();

    const stats: ImportRunStats = {
      totalRows: products.length,
      uniqueProducts: products.length,
      inserted,
      updated,
      unchanged,
      skipped: 0,
      staleInDatabase,
      published,
      unpublished,
      variants: totals?.variants ?? 0,
      images: totals?.images ?? 0,
      productsInDatabase: totals?.products ?? 0,
    };

    await orm
      .update(schema.importRuns)
      .set({
        status: 'succeeded',
        finishedAt: new Date(),
        totalRows: stats.totalRows,
        inserted: stats.inserted,
        updated: stats.updated,
        published: stats.published,
        unpublished: stats.unpublished,
        skipped: stats.skipped,
        reportJson: JSON.stringify({ stats }),
      })
      .where(eq(schema.importRuns.id, runId))
      .run();

    return { runId, stats };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await orm
      .update(schema.importRuns)
      .set({
        status: 'failed',
        finishedAt: new Date(),
        error: message,
      })
      .where(eq(schema.importRuns.id, runId))
      .run();
    throw error;
  }
}

function planDefaultVariant(
  orm: Db,
  product: PlannedProduct,
  productId: number,
  existing: schema.Variant | undefined,
  nextVariantId: number,
  now: Date,
  statements: Statement[],
): { id: number; changed: boolean; created: boolean } {
  const desired = {
    finishLabel: product.finish.label,
    finishCode: product.finish.code,
    sizeLabel: product.sizeLabel,
    sizeNormalized: product.sizeNormalized,
    mrpPaise: product.mrpPaise,
    sellingPricePaise: product.sellingPricePaise,
  };

  if (!existing) {
    statements.push(
      orm.insert(schema.variants).values({
        id: nextVariantId,
        productId,
        ...desired,
        available: true,
        isDefault: true,
        createdAt: now,
        updatedAt: now,
      }),
    );
    return { id: nextVariantId, changed: true, created: true };
  }

  const differs =
    !sameText(existing.finishLabel, desired.finishLabel) ||
    !sameText(existing.finishCode, desired.finishCode) ||
    !sameText(existing.sizeLabel, desired.sizeLabel) ||
    !sameText(existing.sizeNormalized, desired.sizeNormalized) ||
    !sameNumber(existing.mrpPaise, desired.mrpPaise) ||
    !sameNumber(existing.sellingPricePaise, desired.sellingPricePaise);

  if (differs) {
    statements.push(
      orm
        .update(schema.variants)
        .set({ ...desired, updatedAt: now })
        .where(eq(schema.variants.id, existing.id)),
    );
  }
  return { id: existing.id, changed: differs, created: false };
}

function planImage(
  orm: Db,
  product: PlannedProduct,
  productId: number,
  variantId: number,
  existing: schema.ProductImage[],
  nextImageId: number,
  now: Date,
  statements: Statement[],
): { changed: boolean; created: boolean } {
  const desired = product.image;
  const primary = existing[0];

  if (!desired) {
    if (existing.length === 0) return { changed: false, created: false };
    statements.push(orm.delete(schema.images).where(eq(schema.images.productId, productId)));
    return { changed: true, created: false };
  }

  if (!primary) {
    statements.push(
      orm.insert(schema.images).values({
        id: nextImageId,
        productId,
        variantId,
        r2Key: desired.r2Key,
        width: desired.width,
        height: desired.height,
        kind: desired.kind,
        position: 0,
        isPrimary: true,
        isLowRes: desired.isLowRes,
        alt: desired.alt,
        derivatives: null,
        createdAt: now,
      }),
    );
    return { changed: true, created: true };
  }

  let changed = false;
  const differs =
    primary.r2Key !== desired.r2Key ||
    primary.variantId !== variantId ||
    primary.width !== desired.width ||
    primary.height !== desired.height ||
    primary.kind !== desired.kind ||
    primary.position !== 0 ||
    !primary.isPrimary ||
    primary.isLowRes !== desired.isLowRes ||
    primary.alt !== desired.alt ||
    primary.derivatives !== null;

  if (differs) {
    statements.push(
      orm
        .update(schema.images)
        .set({
          r2Key: desired.r2Key,
          variantId,
          width: desired.width,
          height: desired.height,
          kind: desired.kind,
          position: 0,
          isPrimary: true,
          isLowRes: desired.isLowRes,
          alt: desired.alt,
          derivatives: null,
        })
        .where(eq(schema.images.id, primary.id)),
    );
    changed = true;
  }

  if (existing.length > 1) {
    for (const extra of existing.slice(1)) {
      statements.push(orm.delete(schema.images).where(eq(schema.images.id, extra.id)));
    }
    changed = true;
  }

  return { changed, created: false };
}

/** Stores the full validation report JSON on an import run. */
export async function attachImportReport(
  d1: D1Database,
  runId: number,
  report: unknown,
): Promise<void> {
  const orm = drizzle(d1);
  await orm
    .update(schema.importRuns)
    .set({ reportJson: JSON.stringify(report) })
    .where(and(eq(schema.importRuns.id, runId)))
    .run();
}
