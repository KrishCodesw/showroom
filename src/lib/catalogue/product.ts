import type { CatalogueProduct } from './types';

/**
 * Derives the short product name shown on cards from the full title.
 *
 * Titles follow `{brand} {name}[, {finish}][, {size}] — {code}`, so removing
 * the brand prefix and the code suffix leaves the product name.
 */
export function displayName(title: string, brandName: string, code: string): string {
  let name = title.trim();
  const prefix = `${brandName} `;
  if (name.startsWith(prefix)) name = name.slice(prefix.length);
  const suffix = ` — ${code}`;
  if (name.endsWith(suffix)) name = name.slice(0, -suffix.length);
  return name;
}

export function formatVariantLine(product: Pick<CatalogueProduct, 'finishLabel' | 'finishCode' | 'sizeLabel'>): string {
  const parts: string[] = [];
  if (product.finishLabel) parts.push(product.finishLabel);
  else if (product.finishCode) parts.push(product.finishCode);
  if (product.sizeLabel) parts.push(product.sizeLabel);
  return parts.join(' · ');
}
