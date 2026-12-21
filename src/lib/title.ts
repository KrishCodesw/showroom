export interface TitleParts {
  brand: string;
  category: string;
  finish?: string | null;
  size?: string | null;
  code: string;
}

/**
 * Approved title rule:
 * `{brand} {category}[, {finish}][, {size}] — {code}`
 * Missing parts are omitted. No invented marketing words.
 */
export function buildProductTitle(parts: TitleParts): string {
  const head = `${parts.brand.trim()} ${parts.category.trim()}`.trim();
  const extras = [parts.finish, parts.size]
    .map((value) => (value ?? '').trim())
    .filter((value) => value !== '');
  const withExtras = extras.length > 0 ? `${head}, ${extras.join(', ')}` : head;
  return `${withExtras} — ${parts.code.trim()}`;
}
