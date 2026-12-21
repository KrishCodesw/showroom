/**
 * Exports the published catalogue from local D1 into JSON files used by the
 * pre-rendered Astro pages, and copies the matching source images into
 * public/images/products/ so they are referenceable with absolute URLs.
 *
 * Re-run after changing the importer or the finish mapping:
 *   pnpm export:catalogue
 */
import type { D1Database } from '@cloudflare/workers-types';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import { parseCsvObjects } from '../src/lib/import/csv';
import { formatPaise } from '../src/lib/money';

const CSV_PATH = 'data/raw/scuba_all_products.csv';
const IMAGES_DIR = 'data/raw/images';
const OUT_DATA_DIR = resolve('src/data/catalogue');
const OUT_IMAGES_DIR = resolve('public/images/products');

interface DbRow {
  code: string;
  slug: string;
  title: string;
  status: 'published' | 'unpublished';
  category_slug: string;
  category_name: string;
  variant_id: number;
  finish_label: string | null;
  finish_code: string | null;
  size_label: string | null;
  size_normalized: string | null;
  mrp_paise: number | null;
  selling_price_paise: number | null;
  available: number;
  r2_key: string | null;
  width: number | null;
  height: number | null;
  kind: string | null;
  is_low_res: number | null;
  alt: string | null;
}

interface ExportProduct {
  code: string;
  slug: string;
  title: string;
  categorySlug: string;
  categoryName: string;
  variantId: number;
  finishLabel: string | null;
  finishCode: string | null;
  sizeLabel: string | null;
  sizeNormalized: string | null;
  mrpPaise: number | null;
  sellingPricePaise: number | null;
  effectivePricePaise: number | null;
  priceText: string;
  available: boolean;
  imageUrl: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  imageKind: string | null;
  isLowRes: boolean;
  alt: string;
}

interface ExportCategory {
  slug: string;
  name: string;
  productCount: number;
}

function formatPrice(paise: number | null): string {
  if (paise === null) return 'Price on request';
  return formatPaise(paise);
}

async function main(): Promise<void> {
  const csvRows = parseCsvObjects(readFileSync(CSV_PATH, 'utf8'));
  const imageFileByCode = new Map(
    csvRows.map((row) => [row.code ?? '', (row.image_file ?? '').trim()]),
  );

  mkdirSync(OUT_DATA_DIR, { recursive: true });
  mkdirSync(OUT_IMAGES_DIR, { recursive: true });

  // Copy the finish mapping so product pages can resolve swatch colours.
  copyFileSync('data/mappings/finishes.json', resolve(OUT_DATA_DIR, 'finishes.json'));

  const proxy = await getPlatformProxy<{ DB: D1Database }>({ configPath: 'wrangler.jsonc' });
  try {
    const result = await proxy.env.DB.prepare(
      `SELECT p.code, p.slug, p.title, p.status,
              c.slug AS category_slug, c.name AS category_name,
              v.id AS variant_id, v.finish_label, v.finish_code, v.size_label,
              v.size_normalized, v.mrp_paise, v.selling_price_paise, v.available,
              i.r2_key, i.width, i.height, i.kind, i.is_low_res, i.alt
       FROM products p
       JOIN categories c ON c.id = p.category_id
       JOIN variants v ON v.product_id = p.id AND v.is_default = 1
       LEFT JOIN images i ON i.product_id = p.id AND i.is_primary = 1
       WHERE p.status = 'published'
       ORDER BY p.code`,
    ).all<DbRow>();

    const products: ExportProduct[] = [];
    const imagesCopied = new Set<string>();

    for (const row of result.results) {
      let imageUrl: string | null = null;
      let imageWidth: number | null = null;
      let imageHeight: number | null = null;
      let imageKind: string | null = null;
      let isLowRes = false;
      let alt = row.title;

      if (row.r2_key && row.width && row.height && row.kind) {
        const sourceFile = imageFileByCode.get(row.code);
        if (sourceFile) {
          const ext = sourceFile.toLowerCase().endsWith('.png') ? 'png' : 'jpg';
          const safeCode = row.code
            .toLowerCase()
            .replace(/[^a-z0-9-]/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-+|-+$/g, '');
          const targetName = `${safeCode}.${ext}`;
          const targetPath = join(OUT_IMAGES_DIR, targetName);
          if (!imagesCopied.has(targetName)) {
            mkdirSync(join(OUT_IMAGES_DIR), { recursive: true });
            copyFileSync(resolve(IMAGES_DIR, sourceFile), targetPath);
            imagesCopied.add(targetName);
          }
          imageUrl = `/images/products/${targetName}`;
          imageWidth = row.width;
          imageHeight = row.height;
          imageKind = row.kind;
          isLowRes = Boolean(row.is_low_res);
          alt = row.alt ?? row.title;
        }
      }

      const mrpPaise = row.mrp_paise;
      const sellingPricePaise = row.selling_price_paise;
      const effectivePricePaise = sellingPricePaise ?? mrpPaise;

      products.push({
        code: row.code,
        slug: row.slug,
        title: row.title,
        categorySlug: row.category_slug,
        categoryName: row.category_name,
        variantId: row.variant_id,
        finishLabel: row.finish_label,
        finishCode: row.finish_code,
        sizeLabel: row.size_label,
        sizeNormalized: row.size_normalized,
        mrpPaise,
        sellingPricePaise,
        effectivePricePaise,
        priceText: formatPrice(effectivePricePaise),
        available: Boolean(row.available),
        imageUrl,
        imageWidth,
        imageHeight,
        imageKind,
        isLowRes,
        alt,
      });
    }

    // Group by category.
    const byCategory = new Map<string, ExportProduct[]>();
    for (const product of products) {
      const list = byCategory.get(product.categorySlug) ?? [];
      list.push(product);
      byCategory.set(product.categorySlug, list);
    }

    // Category summaries.
    const categoryRows = await proxy.env.DB.prepare(
      `SELECT c.slug, c.name, COUNT(p.id) AS product_count
       FROM categories c
       LEFT JOIN products p ON p.category_id = c.id AND p.status = 'published'
       GROUP BY c.id, c.slug, c.name
       ORDER BY c.sort_order`,
    ).all<{ slug: string; name: string; product_count: number }>();

    const categories: ExportCategory[] = categoryRows.results.map((row) => ({
      slug: row.slug,
      name: row.name,
      productCount: row.product_count,
    }));

    const data = {
      generatedAt: new Date().toISOString(),
      productCount: products.length,
      categories,
      products,
      byCategory: Object.fromEntries(
        [...byCategory.entries()].map(([slug, items]) => [slug, items]),
      ),
    };

    writeFileSync(
      resolve(OUT_DATA_DIR, 'catalogue.json'),
      `${JSON.stringify(data, null, 2)}\n`,
      'utf8',
    );

    // Per-category files for smaller page payloads.
    for (const [slug, items] of byCategory) {
      writeFileSync(
        resolve(OUT_DATA_DIR, `category-${slug}.json`),
        `${JSON.stringify({ slug, products: items }, null, 2)}\n`,
        'utf8',
      );
    }

    console.log(
      `catalogue export: ${products.length} published products, ${categories.length} categories, ${imagesCopied.size} images copied`,
    );
  } finally {
    await proxy.dispose();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
