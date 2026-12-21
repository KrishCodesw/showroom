import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  blockingFlags,
  decidePublication,
  INVALID_PRICE_FLAG,
  isPublishable,
  joinFlags,
  LOW_RES_FLAG,
  parseFlags,
} from '../../src/lib/flags';
import { parseCsv, parseCsvObjects } from '../../src/lib/import/csv';
import {
  buildImportPlan,
  compareWithBaseline,
  type ImageManifest,
  type ManifestImage,
  type SourceCsvRow,
} from '../../src/lib/import/plan';
import {
  resolveFinish,
  validateMappings,
  type CategoryMapping,
  type FinishMapping,
} from '../../src/lib/mappings';
import {
  effectivePricePaise,
  formatPaise,
  hasDiscount,
  parsePrice,
  parseRupeesToPaise,
} from '../../src/lib/money';
import { compactCode, normalizeCode, normalizeSize, productSlug, slugify } from '../../src/lib/slug';
import { buildProductTitle } from '../../src/lib/title';

const categoryMapping = JSON.parse(
  readFileSync('data/mappings/categories.json', 'utf8'),
) as CategoryMapping;
const finishMapping = JSON.parse(
  readFileSync('data/mappings/finishes.json', 'utf8'),
) as FinishMapping;
const manifest = JSON.parse(readFileSync('data/raw/image_manifest.json', 'utf8')) as ImageManifest;
const realRows = parseCsvObjects(
  readFileSync('data/raw/scuba_all_products.csv', 'utf8'),
) as unknown as SourceCsvRow[];
const baselineRows = parseCsvObjects(
  readFileSync('data/baseline/scuba_all_products.csv', 'utf8'),
) as unknown as SourceCsvRow[];

function row(overrides: Partial<SourceCsvRow>): SourceCsvRow {
  return {
    brand: 'SCUBA',
    category: 'Floor Drainer',
    code: 'SC-1005-CP',
    finish: '',
    finish_code: 'CP',
    size: '150 x 150mm',
    mrp: '1190',
    selling_price: '',
    stock: '',
    image_file: 'SC-1005-CP.jpg',
    image_width_px: '120',
    source_page: '200',
    review_flags: '',
    ...overrides,
  };
}

function manifestFor(codes: string[]): ImageManifest {
  const images: ManifestImage[] = codes.map((code, index) => ({
    code,
    file: `${code}.jpg`,
    width: 120,
    height: 80,
    kind: index % 2 === 0 ? 'hero' : 'cutout',
  }));
  return { images };
}

describe('money', () => {
  it('parses rupee amounts into integer paise', () => {
    expect(parsePrice('11,990')).toEqual({ kind: 'valid', paise: 1_199_000 });
    expect(parsePrice('₹1,20,990')).toEqual({ kind: 'valid', paise: 12_099_000 });
    expect(parsePrice('11990.5')).toEqual({ kind: 'valid', paise: 1_199_050 });
    expect(parsePrice('0.99')).toEqual({ kind: 'valid', paise: 99 });
    expect(parseRupeesToPaise('1250')).toBe(125_000);
  });

  it('keeps blank distinct from invalid prices', () => {
    expect(parsePrice('')).toEqual({ kind: 'blank' });
    expect(parsePrice('   ')).toEqual({ kind: 'blank' });
    expect(parsePrice('abc')).toEqual({ kind: 'invalid' });
    expect(parsePrice('0')).toEqual({ kind: 'invalid' });
    expect(parsePrice('-50')).toEqual({ kind: 'invalid' });
    expect(parsePrice('12.345')).toEqual({ kind: 'invalid' });
    expect(parsePrice('12,34,56')).toEqual({ kind: 'valid', paise: 12_345_600 });
  });

  it('treats a blank selling price as MRP with no discount', () => {
    const variant = { mrpPaise: 1_199_000, sellingPricePaise: null };
    expect(effectivePricePaise(variant)).toBe(1_199_000);
    expect(hasDiscount(variant)).toBe(false);
  });

  it('uses the selling price only when it is a real lower price', () => {
    expect(effectivePricePaise({ mrpPaise: 1_199_000, sellingPricePaise: 999_000 })).toBe(999_000);
    expect(hasDiscount({ mrpPaise: 1_199_000, sellingPricePaise: 999_000 })).toBe(true);
    expect(hasDiscount({ mrpPaise: 1_199_000, sellingPricePaise: 1_199_000 })).toBe(false);
    expect(effectivePricePaise({ mrpPaise: null, sellingPricePaise: null })).toBeNull();
  });

  it('formats paise with Indian digit grouping', () => {
    expect(formatPaise(1_199_000)).toBe('₹11,990');
    expect(formatPaise(12_099_000)).toBe('₹1,20,990');
    expect(formatPaise(100_050)).toBe('₹1,000.50');
    expect(formatPaise(99)).toBe('₹0.99');
    expect(formatPaise(0)).toBe('₹0');
  });
});

describe('flags and publication rule', () => {
  it('normalizes flags and treats low-res photo as non-blocking', () => {
    expect(parseFlags('Check Price; low-res photo; check price')).toEqual([
      'check price',
      'low-res photo',
    ]);
    expect(blockingFlags(['low-res photo'])).toEqual([]);
    expect(blockingFlags(['low-res photo', 'check price'])).toEqual(['check price']);
    expect(joinFlags(['low-res photo', 'check price', 'LOW-RES PHOTO'])).toBe(
      'low-res photo; check price',
    );
  });

  it('publishes priced rows with no flags or only the low-res flag', () => {
    expect(isPublishable({ flags: [], mrpPaise: 100_000, sellingPricePaise: null })).toBe(true);
    expect(
      isPublishable({ flags: [LOW_RES_FLAG], mrpPaise: 100_000, sellingPricePaise: null }),
    ).toBe(true);
  });

  it('keeps blank-price rows unpublished even when clean', () => {
    const decision = decidePublication({ flags: [], mrpPaise: null, sellingPricePaise: null });
    expect(decision.published).toBe(false);
    expect(decision.reason).toBe('blank price');
    expect(isPublishable({ flags: [LOW_RES_FLAG], mrpPaise: null, sellingPricePaise: null })).toBe(
      false,
    );
  });

  it('keeps any other flag unpublished, including importer-added price flags', () => {
    for (const flag of ['check price', 'check photo', 'no photo', 'no price matched', INVALID_PRICE_FLAG]) {
      const decision = decidePublication({
        flags: ['low-res photo', flag],
        mrpPaise: 100_000,
        sellingPricePaise: null,
      });
      expect(decision.published).toBe(false);
      expect(decision.reason).toBe('blocking flags');
      expect(decision.blockingFlags).toContain(flag);
    }
  });
});

describe('slugs, codes, sizes and titles', () => {
  it('builds stable product slugs', () => {
    expect(productSlug('SCUBA', 'SC-1004-RG/BRG')).toBe('scuba-sc-1004-rg-brg');
    expect(slugify('Drains & Accessories')).toBe('drains-accessories');
    expect(normalizeCode(' sc - 1102 ')).toBe('SC-1102');
  });

  it('matches codes tolerantly for search', () => {
    expect(compactCode('sc 1102')).toBe('SC1102');
    expect(compactCode('SC-1102')).toBe('SC1102');
    expect(compactCode(' sc1102 ')).toBe('SC1102');
  });

  it('normalizes sizes without changing the display label', () => {
    expect(normalizeSize('20”x14”')).toBe('20inx14in');
    expect(normalizeSize('18" *14"')).toBe('18inx14in');
    expect(normalizeSize('150 x 150mm')).toBe('150x150mm');
    expect(normalizeSize('15” X 10”')).toBe('15inx10in');
    expect(normalizeSize('150*23cm | Inbuilt')).toBe('150x23cm | inbuilt');
    expect(normalizeSize('')).toBeNull();
  });

  it('builds titles with the approved rule and omits missing parts', () => {
    expect(
      buildProductTitle({
        brand: 'SCUBA',
        category: 'Matt Color Basin',
        finish: 'Black Matt',
        size: '24”x14”',
        code: 'SC-9815-BLM',
      }),
    ).toBe('SCUBA Matt Color Basin, Black Matt, 24”x14” — SC-9815-BLM');
    expect(
      buildProductTitle({ brand: 'SCUBA', category: 'Floor Drainer', code: 'SC-1005-CP' }),
    ).toBe('SCUBA Floor Drainer — SC-1005-CP');
    expect(
      buildProductTitle({
        brand: 'SCUBA',
        category: 'Ceiling-Mounted Shower (S.S. 304)',
        finish: 'Rose Gold',
        size: '19”x13”',
        code: 'SC-4007-RG',
      }),
    ).toBe('SCUBA Ceiling-Mounted Shower (S.S. 304), Rose Gold, 19”x13” — SC-4007-RG');
  });
});

describe('CSV parser', () => {
  it('handles BOM, CRLF, quoted commas, escaped quotes and newlines', () => {
    const csv = '\uFEFFa,b,c\r\n1,"two, three","say ""hi"""\r\n4,"line\nbreak",6\r\n\r\n';
    expect(parseCsv(csv)).toEqual({
      headers: ['a', 'b', 'c'],
      rows: [
        ['1', 'two, three', 'say "hi"'],
        ['4', 'line\nbreak', '6'],
      ],
    });
  });

  it('rejects duplicate headers and ragged rows', () => {
    expect(() => parseCsv('a,a\n1,2')).toThrow(/duplicate column/);
    expect(() => parseCsv('a,b\n1')).toThrow(/expected 2/);
    expect(() => parseCsv('')).toThrow(/empty/);
  });
});

describe('mappings', () => {
  it('has valid, complete mapping files for the catalogue', () => {
    expect(validateMappings(categoryMapping, finishMapping)).toEqual([]);
    expect(categoryMapping.targets.map((target) => target.slug)).toEqual([
      'basins',
      'toilets',
      'faucets',
      'showers',
      'kitchen',
      'drains-accessories',
    ]);
    const sourceCategories = new Set(realRows.map((item) => item.category));
    expect(sourceCategories.size).toBe(90);
    for (const category of sourceCategories) {
      expect(categoryMapping.categories[category]).toBeDefined();
    }
  });

  it('resolves finishes without guessing on conflicts or unknown codes', () => {
    expect(resolveFinish('', 'BLM', finishMapping)).toEqual({
      label: 'Black Matt',
      code: 'BLM',
      swatch: 'black-matt',
      status: 'canonical',
    });
    expect(resolveFinish('BLACK MATT', 'blm', finishMapping).status).toBe('canonical');
    expect(resolveFinish('', 'G', finishMapping).label).toBe('Gold');
    expect(resolveFinish('', 'G/BG', finishMapping)).toMatchObject({
      label: 'G/BG',
      swatch: 'neutral',
      status: 'raw',
    });
    expect(resolveFinish('', 'KLH', finishMapping)).toMatchObject({
      label: 'KLH',
      swatch: 'neutral',
      status: 'raw',
    });
    expect(resolveFinish('', '', finishMapping)).toMatchObject({
      label: null,
      swatch: 'neutral',
      status: 'none',
    });
    // Raw text contradicting the code keeps the raw text and neutral swatch.
    expect(resolveFinish('BLACK MATT', 'G', finishMapping)).toEqual({
      label: 'BLACK MATT',
      code: 'G',
      swatch: 'neutral',
      status: 'conflict',
    });
    // Raw text without a known code still matches a canonical label.
    expect(resolveFinish('Brush Gold', '', finishMapping)).toEqual({
      label: 'Brushed Gold',
      code: null,
      swatch: 'brushed-gold',
      status: 'canonical',
    });
  });
});

describe('buildImportPlan', () => {
  it('applies publication, pricing and stock rules', () => {
    const rows = [
      row({ code: 'SC-A', mrp: '1190', review_flags: 'low-res photo', stock: '7' }),
      row({ code: 'SC-B', mrp: '', review_flags: '' }),
      row({ code: 'SC-C', mrp: '2500', review_flags: 'check price; low-res photo' }),
      row({ code: 'SC-D', mrp: 'abc', review_flags: '' }),
      row({ code: 'SC-E', mrp: '3000', selling_price: '2500', review_flags: '' }),
      row({ code: 'SC-F', mrp: '3000', selling_price: '3500', review_flags: '' }),
    ];
    const plan = buildImportPlan({
      rows,
      manifest: manifestFor(rows.map((item) => item.code)),
      categoryMapping,
      finishMapping,
    });
    const byCode = new Map(plan.products.map((product) => [product.code, product]));

    // Priced row with only low-res photo is published; stock is ignored.
    expect(byCode.get('SC-A')).toMatchObject({
      status: 'published',
      mrpPaise: 119_000,
      sellingPricePaise: null,
      effectivePricePaise: 119_000,
      stockIgnored: true,
    });
    // Blank price stays unpublished and has no price stored.
    expect(byCode.get('SC-B')).toMatchObject({ status: 'unpublished', mrpPaise: null });
    // Any other flag keeps it unpublished.
    expect(byCode.get('SC-C')).toMatchObject({
      status: 'unpublished',
      blockingFlags: ['check price'],
    });
    // Invalid price is flagged, unpublished, and never turned into a number.
    expect(byCode.get('SC-D')).toMatchObject({ status: 'unpublished', mrpPaise: null });
    expect(byCode.get('SC-D')?.flags).toContain(INVALID_PRICE_FLAG);
    // A real lower selling price is used; a selling price above MRP is flagged.
    expect(byCode.get('SC-E')).toMatchObject({
      status: 'published',
      mrpPaise: 300_000,
      sellingPricePaise: 250_000,
      effectivePricePaise: 250_000,
    });
    expect(byCode.get('SC-F')?.status).toBe('unpublished');
    expect(byCode.get('SC-F')?.flags).toContain('selling price above mrp');

    expect(plan.report.counts.published).toBe(2);
    expect(plan.report.counts.unpublished).toBe(4);
    expect(plan.report.stock.nonBlankValuesIgnored).toBe(1);
  });

  it('merges duplicate codes into one product and keeps the last row', () => {
    const rows = [
      row({ code: 'SC-DUP', mrp: '1000' }),
      row({ code: 'SC-DUP', mrp: '2000', size: '200 x 200mm' }),
    ];
    const plan = buildImportPlan({
      rows,
      manifest: manifestFor(['SC-DUP']),
      categoryMapping,
      finishMapping,
    });
    expect(plan.products).toHaveLength(1);
    expect(plan.products[0]).toMatchObject({ code: 'SC-DUP', mrpPaise: 200_000, sizeLabel: '200 x 200mm' });
    expect(plan.report.duplicates.duplicateRowsMerged).toBe(1);
    expect(plan.report.duplicates.details[0]?.rowNumbers).toEqual([2, 3]);
  });

  it('rejects unmapped source categories instead of guessing', () => {
    expect(() =>
      buildImportPlan({
        rows: [row({ category: 'Unknown Future Category' })],
        manifest: manifestFor(['SC-1005-CP']),
        categoryMapping,
        finishMapping,
      }),
    ).toThrow(/not in data\/mappings\/categories.json/);
  });

  it('produces the measured counts for the real catalogue', () => {
    const plan = buildImportPlan({
      rows: realRows,
      manifest,
      categoryMapping,
      finishMapping,
      baselineRows,
    });
    expect(plan.products).toHaveLength(1280);
    expect(plan.report.counts).toMatchObject({
      inputRows: 1280,
      uniqueProducts: 1280,
      published: 919,
      unpublished: 361,
      withImage: 1268,
      missingImage: 12,
    });
    expect(plan.report.images).toMatchObject({
      hero: 242,
      cutout: 1026,
      lowRes: 1025,
      gte400: 243,
    });
    expect(plan.report.price).toMatchObject({
      withMrp: 1180,
      blankMrp: 100,
      withSellingPrice: 0,
      blankSellingMeansMrp: 1180,
    });
    expect(plan.report.baseline.baseline.published).toBe(903);
    expect(plan.report.baseline.delta.published).toBe(16);
    expect(plan.report.warnings).toEqual([]);
  });
});

describe('compareWithBaseline', () => {
  it('reports newly published and unpublished codes', () => {
    const plan = buildImportPlan({
      rows: [
        row({ code: 'SC-1', mrp: '1000', review_flags: '' }),
        row({ code: 'SC-2', mrp: '', review_flags: '' }),
      ],
      manifest: manifestFor(['SC-1', 'SC-2']),
      categoryMapping,
      finishMapping,
    });
    const comparison = compareWithBaseline(plan.products, [
      row({ code: 'SC-1', mrp: '', review_flags: '' }),
      row({ code: 'SC-2', mrp: '1000', review_flags: '' }),
    ]);
    expect(comparison.newlyPublished).toEqual(['SC-1']);
    expect(comparison.newlyUnpublished).toEqual(['SC-2']);
    expect(comparison.delta.published).toBe(0);
  });
});
