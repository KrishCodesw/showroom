import {
  decidePublication,
  INVALID_PRICE_FLAG,
  INVALID_SELLING_PRICE_FLAG,
  joinFlags,
  LOW_RES_FLAG,
  parseFlags,
  SELLING_ABOVE_MRP_FLAG,
} from '../flags';
import {
  resolveFinish,
  validateMappings,
  type CategoryMapping,
  type FinishMapping,
  type ResolvedFinish,
} from '../mappings';
import { parsePrice } from '../money';
import { normalizeCode, normalizeSize, productSlug, slugify } from '../slug';
import { buildProductTitle } from '../title';

export const SOURCE_COLUMNS = [
  'brand',
  'category',
  'code',
  'finish',
  'finish_code',
  'size',
  'mrp',
  'selling_price',
  'stock',
  'image_file',
  'image_width_px',
  'source_page',
  'review_flags',
] as const;

export type SourceColumn = (typeof SOURCE_COLUMNS)[number];
export type SourceCsvRow = Record<SourceColumn, string>;

export interface ManifestImage {
  code: string;
  file: string;
  width: number;
  height: number;
  kind: 'hero' | 'cutout' | 'gallery';
  source_page?: number;
  xref?: number | null;
}

export interface ImageManifest {
  generated_at?: string;
  pdf?: string;
  images: ManifestImage[];
}

export interface PlannedImage {
  file: string;
  r2Key: string;
  width: number;
  height: number;
  kind: 'hero' | 'cutout' | 'gallery';
  isLowRes: boolean;
  alt: string;
}

export interface PlannedProduct {
  rowNumber: number;
  brand: string;
  brandSlug: string;
  code: string;
  slug: string;
  title: string;
  categorySlug: string;
  categoryConfidence: string;
  sourceCategory: string;
  sourcePage: number | null;
  status: 'published' | 'unpublished';
  publishReason: 'publishable' | 'blank price' | 'blocking flags';
  flags: string[];
  blockingFlags: string[];
  reviewFlags: string | null;
  finish: ResolvedFinish;
  sizeLabel: string | null;
  sizeNormalized: string | null;
  mrpPaise: number | null;
  sellingPricePaise: number | null;
  effectivePricePaise: number | null;
  stockIgnored: boolean;
  image: PlannedImage | null;
}

export interface ImportPlan {
  brand: { name: string; slug: string };
  targets: CategoryMapping['targets'];
  products: PlannedProduct[];
  report: ImportValidationReport;
}

export interface BuildPlanOptions {
  rows: SourceCsvRow[];
  manifest: ImageManifest;
  categoryMapping: CategoryMapping;
  finishMapping: FinishMapping;
  brandName?: string;
  /** Width below which an image is considered low resolution. */
  lowResWidth?: number;
  /** Content hash used in the R2 key. Defaults to a hash of the file name. */
  hashImage?: (file: string) => string;
  source?: { file: string; hash: string };
  generatedAt?: string;
  /** Original baseline CSV rows, used only for the before/after comparison in the report. */
  baselineRows?: SourceCsvRow[];
}

export interface BaselineSummary {
  totalRows: number;
  published: number;
  unpublished: number;
  withImage: number;
  imagesGte400: number;
  imagesLt400: number;
  lowResPhotoFlag: number;
}

export interface BaselineComparison {
  baseline: BaselineSummary;
  current: BaselineSummary;
  delta: {
    published: number;
    unpublished: number;
    withImage: number;
    imagesGte400: number;
    imagesLt400: number;
    lowResPhotoFlag: number;
  };
  newlyPublished: string[];
  newlyUnpublished: string[];
  note: string;
}

export interface ImportValidationReport {
  generatedAt: string;
  source: { file: string; hash: string; brand: string };
  counts: {
    inputRows: number;
    uniqueProducts: number;
    duplicateRowsMerged: number;
    published: number;
    unpublished: number;
    withImage: number;
    missingImage: number;
  };
  publication: {
    published: number;
    publishedClean: number;
    publishedLowResOnly: number;
    unpublished: number;
    unpublishedBlankPrice: number;
    unpublishedBlankPriceOnly: number;
    unpublishedBlockingFlags: number;
    unpublishedBlankPriceAndFlags: number;
  };
  price: {
    withMrp: number;
    blankMrp: number;
    invalidMrp: number;
    withSellingPrice: number;
    blankSellingPrice: number;
    invalidSellingPrice: number;
    sellingAboveMrp: number;
    blankSellingMeansMrp: number;
  };
  images: {
    withImage: number;
    missingImage: number;
    hero: number;
    cutout: number;
    lowRes: number;
    gte400: number;
    minWidth: number | null;
    medianWidth: number | null;
    maxWidth: number | null;
    missingManifestEntries: number;
  };
  flags: Record<string, number>;
  flagCombinations: { flags: string; count: number }[];
  categories: {
    targets: Record<string, number>;
    confidence: Record<string, number>;
    mediumConfidence: { sourceCategory: string; slug: string; count: number; note: string }[];
  };
  finishes: {
    none: number;
    canonical: number;
    raw: number;
    conflict: number;
    conflicts: { code: string; rawFinish: string; finishCode: string; label: string }[];
  };
  stock: { nonBlankValuesIgnored: number };
  duplicates: {
    duplicateRowsMerged: number;
    details: { brand: string; code: string; rowNumbers: number[] }[];
  };
  warnings: string[];
  baseline: BaselineComparison;
}

function trim(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parsePage(raw: string): number | null {
  const value = Number.parseInt(raw.trim(), 10);
  return Number.isInteger(value) && value > 0 ? value : null;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? null;
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

export function summarizeBaselineRows(rows: readonly SourceCsvRow[]): BaselineSummary {
  let published = 0;
  let withImage = 0;
  let imagesGte400 = 0;
  let imagesLt400 = 0;
  let lowResPhotoFlag = 0;

  for (const row of rows) {
    const flags = parseFlags(row.review_flags);
    if (flags.includes(LOW_RES_FLAG)) lowResPhotoFlag += 1;
    const mrp = parsePrice(row.mrp);
    const mrpPaise = mrp.kind === 'valid' ? mrp.paise : null;
    if (decidePublication({ flags, mrpPaise, sellingPricePaise: null }).published) {
      published += 1;
    }
    if (row.image_file.trim() !== '') {
      withImage += 1;
      const width = Number.parseInt(row.image_width_px, 10);
      if (Number.isFinite(width) && width >= 400) imagesGte400 += 1;
      else imagesLt400 += 1;
    }
  }

  return {
    totalRows: rows.length,
    published,
    unpublished: rows.length - published,
    withImage,
    imagesGte400,
    imagesLt400,
    lowResPhotoFlag,
  };
}

export function compareWithBaseline(
  products: readonly PlannedProduct[],
  baselineRows: readonly SourceCsvRow[],
): BaselineComparison {
  const baseline = summarizeBaselineRows(baselineRows);
  const widths = products.flatMap((product) => (product.image ? [product.image.width] : []));
  const current: BaselineSummary = {
    totalRows: products.length,
    published: products.filter((product) => product.status === 'published').length,
    unpublished: products.filter((product) => product.status === 'unpublished').length,
    withImage: products.filter((product) => product.image !== null).length,
    imagesGte400: widths.filter((width) => width >= 400).length,
    imagesLt400: widths.filter((width) => width < 400).length,
    lowResPhotoFlag: products.filter((product) => product.flags.includes(LOW_RES_FLAG)).length,
  };

  const currentStatus = new Map(products.map((product) => [product.code, product.status]));
  const baselineStatus = new Map<string, 'published' | 'unpublished'>();
  for (const row of baselineRows) {
    const code = normalizeCode(row.code);
    const flags = parseFlags(row.review_flags);
    const mrp = parsePrice(row.mrp);
    const decision = decidePublication({
      flags,
      mrpPaise: mrp.kind === 'valid' ? mrp.paise : null,
      sellingPricePaise: null,
    });
    baselineStatus.set(code, decision.published ? 'published' : 'unpublished');
  }

  const newlyPublished: string[] = [];
  const newlyUnpublished: string[] = [];
  for (const [code, status] of currentStatus) {
    const before = baselineStatus.get(code);
    if (before === 'unpublished' && status === 'published') newlyPublished.push(code);
    if (before === 'published' && status === 'unpublished') newlyUnpublished.push(code);
  }

  return {
    baseline,
    current,
    delta: {
      published: current.published - baseline.published,
      unpublished: current.unpublished - baseline.unpublished,
      withImage: current.withImage - baseline.withImage,
      imagesGte400: current.imagesGte400 - baseline.imagesGte400,
      imagesLt400: current.imagesLt400 - baseline.imagesLt400,
      lowResPhotoFlag: current.lowResPhotoFlag - baseline.lowResPhotoFlag,
    },
    newlyPublished: newlyPublished.sort(),
    newlyUnpublished: newlyUnpublished.sort(),
    note: 'Deltas come from the improved PDF extraction (recovered/corrected photos and conflicting duplicate codes). See reports/extraction-report.json for the per-code explanation.',
  };
}

export function buildImportPlan(options: BuildPlanOptions): ImportPlan {
  const brandName = (options.brandName ?? 'SCUBA').trim() || 'SCUBA';
  const brandSlug = slugify(brandName);
  const lowResWidth = options.lowResWidth ?? 400;
  const hashImage = options.hashImage ?? ((file: string) => slugify(file.replace(/\.[^.]+$/, '')).slice(0, 24));
  const warnings: string[] = [];

  const mappingErrors = validateMappings(options.categoryMapping, options.finishMapping);
  if (mappingErrors.length > 0) {
    throw new Error(`Invalid mappings:\n- ${mappingErrors.join('\n- ')}`);
  }

  // Index the manifest and flag duplicate or invalid entries.
  const manifestByCode = new Map<string, ManifestImage>();
  for (const image of options.manifest.images ?? []) {
    const code = normalizeCode(image.code);
    if (!code) continue;
    if (manifestByCode.has(code)) {
      warnings.push(`Manifest lists code ${code} more than once; keeping the first entry`);
      continue;
    }
    manifestByCode.set(code, image);
  }

  // Duplicate rows for the same brand + code collapse into one product (last row wins).
  const grouped = new Map<string, { rowNumber: number; row: SourceCsvRow }[]>();
  options.rows.forEach((row, index) => {
    const brand = trim(row.brand) || brandName;
    const code = normalizeCode(trim(row.code));
    const key = `${brand.toLowerCase()}|${code}`;
    const list = grouped.get(key) ?? [];
    list.push({ rowNumber: index + 2, row });
    grouped.set(key, list);
  });

  const duplicateDetails: ImportValidationReport['duplicates']['details'] = [];
  const products: PlannedProduct[] = [];
  const slugOwners = new Map<string, string>();

  for (const entries of grouped.values()) {
    const last = entries[entries.length - 1]!;
    const row = last.row;
    const rowNumber = last.rowNumber;
    const brand = trim(row.brand) || brandName;
    const code = normalizeCode(trim(row.code));
    if (!code) {
      throw new Error(`Row ${rowNumber}: blank product code`);
    }
    if (entries.length > 1) {
      duplicateDetails.push({
        brand,
        code,
        rowNumbers: entries.map((entry) => entry.rowNumber),
      });
    }

    const sourceCategory = trim(row.category);
    const categoryEntry = options.categoryMapping.categories[sourceCategory];
    if (!categoryEntry) {
      throw new Error(
        `Row ${rowNumber} (${code}): source category "${sourceCategory}" is not in data/mappings/categories.json`,
      );
    }

    const flags = parseFlags(row.review_flags);

    const mrp = parsePrice(row.mrp);
    let mrpPaise: number | null = null;
    if (mrp.kind === 'valid') mrpPaise = mrp.paise;
    else if (mrp.kind === 'invalid') flags.push(INVALID_PRICE_FLAG);

    const selling = parsePrice(row.selling_price);
    let sellingPricePaise: number | null = null;
    if (selling.kind === 'valid') {
      sellingPricePaise = selling.paise;
      if (mrpPaise !== null && selling.paise > mrpPaise) {
        flags.push(SELLING_ABOVE_MRP_FLAG);
      }
    } else if (selling.kind === 'invalid') {
      flags.push(INVALID_SELLING_PRICE_FLAG);
    }

    const uniqueFlags = parseFlags(flags.join('; '));
    const decision = decidePublication({
      flags: uniqueFlags,
      mrpPaise,
      sellingPricePaise,
    });

    const finish = resolveFinish(row.finish, row.finish_code, options.finishMapping);
    const sizeLabel = trim(row.size) || null;
    const sizeNormalized = normalizeSize(row.size);
    const title = buildProductTitle({
      brand,
      category: sourceCategory,
      finish: finish.label,
      size: sizeLabel,
      code,
    });
    const slug = productSlug(brand, code);
    const owner = slugOwners.get(slug);
    if (owner) {
      throw new Error(`Slug collision: ${code} and ${owner} both produce "${slug}"`);
    }
    slugOwners.set(slug, code);

    let image: PlannedImage | null = null;
    const imageFile = trim(row.image_file);
    if (imageFile !== '') {
      const manifestImage = manifestByCode.get(code);
      if (!manifestImage) {
        warnings.push(`Row ${rowNumber} (${code}): image ${imageFile} is not in the manifest; imported without a photo`);
      } else {
        if (manifestImage.file !== imageFile) {
          warnings.push(
            `Row ${rowNumber} (${code}): CSV image ${imageFile} differs from manifest ${manifestImage.file}; using manifest`,
          );
        }
        const csvWidth = Number.parseInt(row.image_width_px, 10);
        if (Number.isFinite(csvWidth) && csvWidth !== manifestImage.width) {
          warnings.push(
            `Row ${rowNumber} (${code}): CSV width ${csvWidth} differs from manifest width ${manifestImage.width}; using manifest`,
          );
        }
        const width = Math.trunc(manifestImage.width);
        const height = Math.trunc(manifestImage.height);
        if (width > 0 && height > 0) {
          const extension = (manifestImage.file.match(/\.([a-z0-9]+)$/i)?.[1] ?? 'jpg').toLowerCase();
          image = {
            file: manifestImage.file,
            r2Key: `products/${brandSlug}/${slugify(code)}/${hashImage(manifestImage.file)}.${extension}`,
            width,
            height,
            kind: manifestImage.kind,
            isLowRes: width < lowResWidth,
            alt: title,
          };
        } else {
          warnings.push(`Row ${rowNumber} (${code}): manifest image has invalid dimensions`);
        }
      }
    }

    products.push({
      rowNumber,
      brand,
      brandSlug,
      code,
      slug,
      title,
      categorySlug: categoryEntry.slug,
      categoryConfidence: categoryEntry.confidence,
      sourceCategory,
      sourcePage: parsePage(row.source_page),
      status: decision.published ? 'published' : 'unpublished',
      publishReason: decision.reason,
      flags: uniqueFlags,
      blockingFlags: decision.blockingFlags,
      reviewFlags: joinFlags(uniqueFlags),
      finish,
      sizeLabel,
      sizeNormalized,
      mrpPaise,
      sellingPricePaise,
      effectivePricePaise: sellingPricePaise ?? mrpPaise,
      stockIgnored: trim(row.stock) !== '',
      image,
    });
  }

  products.sort((a, b) => a.code.localeCompare(b.code));

  // ---- validation report ----
  const flagCounts: Record<string, number> = {};
  const combinationCounts = new Map<string, number>();
  for (const product of products) {
    for (const flag of product.flags) {
      flagCounts[flag] = (flagCounts[flag] ?? 0) + 1;
    }
    const key = product.flags.length > 0 ? product.flags.join('; ') : '(no flags)';
    combinationCounts.set(key, (combinationCounts.get(key) ?? 0) + 1);
  }

  const widths = products.flatMap((product) => (product.image ? [product.image.width] : []));
  const published = products.filter((product) => product.status === 'published');
  const unpublished = products.filter((product) => product.status === 'unpublished');

  const categoryCounts: Record<string, number> = {};
  const confidenceCounts: Record<string, number> = {};
  const mediumByCategory = new Map<string, { slug: string; count: number; note: string }>();
  for (const product of products) {
    categoryCounts[product.categorySlug] = (categoryCounts[product.categorySlug] ?? 0) + 1;
    confidenceCounts[product.categoryConfidence] = (confidenceCounts[product.categoryConfidence] ?? 0) + 1;
    if (product.categoryConfidence !== 'high') {
      const existing = mediumByCategory.get(product.sourceCategory);
      const note = options.categoryMapping.categories[product.sourceCategory]?.note ?? '';
      if (existing) existing.count += 1;
      else mediumByCategory.set(product.sourceCategory, { slug: product.categorySlug, count: 1, note });
    }
  }

  const finishCounts = { none: 0, canonical: 0, raw: 0, conflict: 0 };
  const conflicts: ImportValidationReport['finishes']['conflicts'] = [];
  for (const product of products) {
    finishCounts[product.finish.status] += 1;
    if (product.finish.status === 'conflict') {
      conflicts.push({
        code: product.code,
        rawFinish: product.finish.label ?? '',
        finishCode: product.finish.code ?? '',
        label: product.finish.label ?? '',
      });
    }
  }

  const baseline = compareWithBaseline(products, options.baselineRows ?? []);

  const report: ImportValidationReport = {
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    source: {
      file: options.source?.file ?? '',
      hash: options.source?.hash ?? '',
      brand: brandName,
    },
    counts: {
      inputRows: options.rows.length,
      uniqueProducts: products.length,
      duplicateRowsMerged: duplicateDetails.length,
      published: published.length,
      unpublished: unpublished.length,
      withImage: products.filter((product) => product.image !== null).length,
      missingImage: products.filter((product) => product.image === null).length,
    },
    publication: {
      published: published.length,
      publishedClean: published.filter((product) => product.flags.length === 0).length,
      publishedLowResOnly: published.filter(
        (product) => product.flags.length > 0 && product.flags.every((flag) => flag === LOW_RES_FLAG),
      ).length,
      unpublished: unpublished.length,
      unpublishedBlankPrice: unpublished.filter((product) => product.mrpPaise === null).length,
      unpublishedBlankPriceOnly: unpublished.filter(
        (product) => product.mrpPaise === null && product.blockingFlags.length === 0,
      ).length,
      unpublishedBlockingFlags: unpublished.filter(
        (product) => product.mrpPaise !== null && product.blockingFlags.length > 0,
      ).length,
      unpublishedBlankPriceAndFlags: unpublished.filter(
        (product) => product.mrpPaise === null && product.blockingFlags.length > 0,
      ).length,
    },
    price: {
      withMrp: products.filter((product) => product.mrpPaise !== null).length,
      blankMrp: products.filter((product) => product.mrpPaise === null && !product.flags.includes(INVALID_PRICE_FLAG)).length,
      invalidMrp: products.filter((product) => product.flags.includes(INVALID_PRICE_FLAG)).length,
      withSellingPrice: products.filter((product) => product.sellingPricePaise !== null).length,
      blankSellingPrice: products.filter((product) => product.sellingPricePaise === null).length,
      invalidSellingPrice: products.filter((product) => product.flags.includes(INVALID_SELLING_PRICE_FLAG)).length,
      sellingAboveMrp: products.filter((product) => product.flags.includes(SELLING_ABOVE_MRP_FLAG)).length,
      blankSellingMeansMrp: products.filter(
        (product) => product.sellingPricePaise === null && product.mrpPaise !== null,
      ).length,
    },
    images: {
      withImage: products.filter((product) => product.image !== null).length,
      missingImage: products.filter((product) => product.image === null).length,
      hero: products.filter((product) => product.image?.kind === 'hero').length,
      cutout: products.filter((product) => product.image?.kind === 'cutout').length,
      lowRes: widths.filter((width) => width < lowResWidth).length,
      gte400: widths.filter((width) => width >= lowResWidth).length,
      minWidth: widths.length > 0 ? Math.min(...widths) : null,
      medianWidth: median(widths),
      maxWidth: widths.length > 0 ? Math.max(...widths) : null,
      missingManifestEntries: warnings.filter((warning) => warning.includes('not in the manifest')).length,
    },
    flags: flagCounts,
    flagCombinations: [...combinationCounts.entries()]
      .map(([flags, count]) => ({ flags, count }))
      .sort((a, b) => b.count - a.count || a.flags.localeCompare(b.flags)),
    categories: {
      targets: categoryCounts,
      confidence: confidenceCounts,
      mediumConfidence: [...mediumByCategory.entries()]
        .map(([sourceCategory, info]) => ({ sourceCategory, ...info }))
        .sort((a, b) => b.count - a.count || a.sourceCategory.localeCompare(b.sourceCategory)),
    },
    finishes: {
      ...finishCounts,
      conflicts: conflicts.sort((a, b) => a.code.localeCompare(b.code)),
    },
    stock: {
      nonBlankValuesIgnored: products.filter((product) => product.stockIgnored).length,
    },
    duplicates: {
      duplicateRowsMerged: duplicateDetails.length,
      details: duplicateDetails,
    },
    warnings,
    baseline,
  };

  return {
    brand: { name: brandName, slug: brandSlug },
    targets: options.categoryMapping.targets,
    products,
    report,
  };
}
