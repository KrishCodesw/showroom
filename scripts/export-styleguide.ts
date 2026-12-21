/**
 * Exports the small set of real imported products used by /styleguide.
 *
 * Reads the local D1 database (the same rows the importer wrote), copies the
 * matching source images into public/images/styleguide/ and writes
 * src/data/styleguide-products.json. Re-run after changing the importer or the
 * finish mapping: `pnpm styleguide:data`.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import { parseCsvObjects } from '../src/lib/import/csv';
import type { FinishMapping } from '../src/lib/mappings';
import { displayName } from '../src/lib/catalogue/product';
import type {
  CatalogueProduct,
  FinishFamily,
  FinishSwatch,
  ImageKind,
  StyleguideData,
} from '../src/lib/catalogue/types';

const GRID_CODES = [
  'SC-4033-BG',
  'SC-5020-GM',
  'SC-9815-BLM',
  'SC-9822-RG',
  'SC-6301-G',
  'SC-9331',
  'SC-911-RBR',
  'SC-9815-WHITE',
] as const;

// Real finish family for the swatch demo (same source category and size).
const FAMILY_CODES = [
  'SC-9815-BLM',
  'SC-9815-BRM',
  'SC-9815-GM',
  'SC-9815-RG',
  'SC-9815-G',
  'SC-9815-WG',
] as const;

// Extra rows used only in state specimens (missing photo, no finish).
const EXTRA_CODES = ['SC-4008-BG', 'SC-4007-BLM', 'SC-101-CP'] as const;

const ALL_CODES = [...new Set<string>([...GRID_CODES, ...FAMILY_CODES, ...EXTRA_CODES])];

interface DbRow {
  code: string;
  slug: string;
  title: string;
  status: 'published' | 'unpublished';
  review_flags: string | null;
  category_slug: string;
  category_name: string;
  variant_id: number;
  finish_label: string | null;
  finish_code: string | null;
  size_label: string | null;
  mrp_paise: number | null;
  selling_price_paise: number | null;
  available: number;
  r2_key: string | null;
  width: number | null;
  height: number | null;
  kind: ImageKind | null;
  is_low_res: number | null;
  alt: string | null;
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function swatchFor(code: string | null, mapping: FinishMapping): FinishSwatch {
  const neutral = mapping.swatches[mapping.neutralSwatch] ?? '#d8d2c7';
  if (!code) return { color: neutral, unknown: true };
  const entry = mapping.finishes[code];
  if (!entry) return { color: neutral, unknown: true };
  return { color: mapping.swatches[entry.swatch] ?? neutral, unknown: false };
}

async function main(): Promise<void> {
  const finishMapping = readJson<FinishMapping>('data/mappings/finishes.json');
  const csvRows = parseCsvObjects(readFileSync('data/raw/scuba_all_products.csv', 'utf8'));
  const imageFileByCode = new Map(csvRows.map((row) => [row.code ?? '', (row.image_file ?? '').trim()]));

  const outDir = resolve('public/images/styleguide');
  mkdirSync(outDir, { recursive: true });

  const proxy = await getPlatformProxy<{ DB: D1Database }>({ configPath: 'wrangler.jsonc' });
  try {
    const placeholders = ALL_CODES.map(() => '?').join(', ');
    const result = await proxy.env.DB.prepare(
      `SELECT p.code, p.slug, p.title, p.status, p.review_flags,
              c.slug AS category_slug, c.name AS category_name,
              v.id AS variant_id, v.finish_label, v.finish_code, v.size_label,
              v.mrp_paise, v.selling_price_paise, v.available,
              i.r2_key, i.width, i.height, i.kind, i.is_low_res, i.alt
       FROM products p
       JOIN categories c ON c.id = p.category_id
       JOIN variants v ON v.product_id = p.id AND v.is_default = 1
       LEFT JOIN images i ON i.product_id = p.id AND i.is_primary = 1
       WHERE p.code IN (${placeholders})
       ORDER BY p.code`,
    )
      .bind(...ALL_CODES)
      .all<DbRow>();

    const byCode = new Map<string, CatalogueProduct>();
    for (const row of result.results) {
      let image: CatalogueProduct['image'] = null;
      if (row.r2_key && row.width && row.height && row.kind) {
        const sourceFile = imageFileByCode.get(row.code);
        if (!sourceFile) throw new Error(`No source image file for ${row.code}`);
        const ext = sourceFile.toLowerCase().endsWith('.png') ? 'png' : 'jpg';
        const targetName = `${row.code.toLowerCase()}.${ext}`;
        copyFileSync(resolve('data/raw/images', sourceFile), join(outDir, targetName));
        image = {
          url: `/images/styleguide/${targetName}`,
          width: row.width,
          height: row.height,
          kind: row.kind,
          isLowRes: Boolean(row.is_low_res),
          alt: row.alt ?? row.title,
        };
      }

      byCode.set(row.code, {
        code: row.code,
        slug: row.slug,
        brandName: 'SCUBA',
        name: displayName(row.title, 'SCUBA', row.code),
        title: row.title,
        categorySlug: row.category_slug,
        categoryName: row.category_name,
        variantId: row.variant_id,
        finishLabel: row.finish_label,
        finishCode: row.finish_code,
        finishSwatch: swatchFor(row.finish_code, finishMapping),
        sizeLabel: row.size_label,
        mrpPaise: row.mrp_paise,
        sellingPricePaise: row.selling_price_paise,
        available: Boolean(row.available),
        status: row.status,
        reviewFlags: row.review_flags,
        image,
      });
    }

    const missing = ALL_CODES.filter((code) => !byCode.has(code));
    if (missing.length > 0) throw new Error(`Missing products in local D1: ${missing.join(', ')}`);

    const familyOptions = FAMILY_CODES.map((code) => byCode.get(code)!);
    const family: FinishFamily = {
      name: familyOptions[0]!.name,
      sizeLabel: familyOptions[0]!.sizeLabel,
      options: familyOptions,
    };

    const data: StyleguideData = {
      brandName: 'SCUBA',
      products: GRID_CODES.map((code) => byCode.get(code)!),
      finishFamily: family,
    };

    const extra = Object.fromEntries(EXTRA_CODES.map((code) => [code, byCode.get(code)!]));
    const output = { ...data, extra };
    mkdirSync(resolve('src/data'), { recursive: true });
    writeFileSync(resolve('src/data/styleguide-products.json'), `${JSON.stringify(output, null, 2)}\n`, 'utf8');
    console.log(
      `styleguide data: ${GRID_CODES.length} grid products, ${familyOptions.length} finish options, ${EXTRA_CODES.length} state specimens`,
    );
  } finally {
    await proxy.dispose();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
