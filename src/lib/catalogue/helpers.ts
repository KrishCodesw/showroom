/**
 * Helpers for grouping products into finish families on product pages.
 *
 * A product code like `SC-9815-BLM` has base code `SC-9815` and finish `BLM`.
 * The last hyphen-separated segment is treated as a finish code when it is
 * 2–6 uppercase alphanumeric characters and the code has more than one segment.
 */

export function baseCode(code: string | undefined): string {
  if (!code) return '';
  const parts = code.split('-');
  const last = parts[parts.length - 1];
  if (parts.length > 1 && last && /^[A-Z0-9]{2,6}$/.test(last)) {
    return parts.slice(0, -1).join('-');
  }
  return code;
}

/** Finish-code suffix of a product code, or null when the code has no finish segment. */
export function finishSuffix(code: string | undefined): string | null {
  if (!code) return null;
  const parts = code.split('-');
  const last = parts[parts.length - 1];
  if (parts.length > 1 && last && /^[A-Z0-9]{2,6}$/.test(last)) {
    return last;
  }
  return null;
}

/**
 * Groups products by base code so a product page can show all finish variants
 * as swatches. Returns a map of base code → array of products.
 */
export function groupByFinishFamily(products: ExportProduct[]): Map<string, ExportProduct[]> {
  const map = new Map<string, ExportProduct[]>();
  for (const product of products) {
    const key = baseCode(product.code);
    const list = map.get(key) ?? [];
    list.push(product);
    map.set(key, list);
  }
  return map;
}

/** Find a product by slug in an array. */
export function findBySlug(products: ExportProduct[], slug: string | undefined): ExportProduct | undefined {
  if (!slug) return undefined;
  return products.find((product) => product.slug === slug);
}

/** Format paise as rupees with Indian grouping. Re-exported from money for page use. */
export { formatPaise } from '../money';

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
