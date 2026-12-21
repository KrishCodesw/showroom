/** Lowercase ASCII slug: letters and digits joined by single hyphens. */
export function slugify(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Stable product slug: `{brand}-{code}`, e.g. `scuba-sc-1004-rg-brg`. */
export function productSlug(brand: string, code: string): string {
  return slugify(`${brand}-${code}`);
}

/** Canonical product code: uppercase, single spaces collapsed, no spaces around hyphens. */
export function normalizeCode(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .replace(/\s*-\s*/g, '-');
}

/**
 * Search-tolerant form of a code: "sc 1102", "SC-1102" and "sc1102" all become
 * "SC1102". Used for matching search queries against product codes.
 */
export function compactCode(raw: string): string {
  return normalizeCode(raw).replace(/[^A-Z0-9]/g, '');
}

/**
 * Normalizes size text for filtering and grouping. Display keeps the original
 * `size_label`; this form is only for comparisons.
 */
export function normalizeSize(raw: string | null | undefined): string | null {
  const text = (raw ?? '').normalize('NFKC').trim().toLowerCase();
  if (!text) return null;

  return text
    .replace(/[”"″’’']/g, 'in')
    .replace(/\s*\*\s*/g, 'x')
    .replace(/\s*x\s*/g, 'x')
    .replace(/\s*(mm|cm|in)\b/g, '$1')
    .replace(/\s*\|\s*/g, ' | ')
    .replace(/\s+/g, ' ')
    .trim();
}
