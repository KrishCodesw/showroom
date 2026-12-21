export type PriceParse = { kind: 'blank' } | { kind: 'valid'; paise: number } | { kind: 'invalid' };

/**
 * Parses a rupee amount from the catalogue CSV into integer paise.
 * Blank stays blank; anything that is not a positive amount with at most two
 * decimals is invalid and must not be guessed.
 */
export function parsePrice(raw: string | null | undefined): PriceParse {
  const original = (raw ?? '').trim();
  if (original === '') return { kind: 'blank' };

  const text = original.replace(/[₹,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return { kind: 'invalid' };

  const [whole = '0', fraction = ''] = text.split('.');
  const paise = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(paise) || paise <= 0) return { kind: 'invalid' };
  return { kind: 'valid', paise };
}

export function parseRupeesToPaise(raw: string | null | undefined): number | null {
  const result = parsePrice(raw);
  return result.kind === 'valid' ? result.paise : null;
}

export interface PricedVariant {
  mrpPaise: number | null;
  sellingPricePaise: number | null;
}

/**
 * Blank selling price means sell at MRP and show one price.
 * Never invents a discount.
 */
export function effectivePricePaise(variant: PricedVariant): number | null {
  if (variant.sellingPricePaise !== null) return variant.sellingPricePaise;
  return variant.mrpPaise;
}

/** True only when a real, lower selling price exists. */
export function hasDiscount(variant: PricedVariant): boolean {
  return (
    variant.sellingPricePaise !== null &&
    variant.mrpPaise !== null &&
    variant.sellingPricePaise < variant.mrpPaise
  );
}

/** Formats integer paise as rupees with Indian digit grouping, e.g. 1199000 -> ₹11,990. */
export function formatPaise(paise: number): string {
  const negative = paise < 0;
  const abs = Math.abs(Math.trunc(paise));
  const rupees = Math.floor(abs / 100);
  const remainder = abs % 100;
  const digits = String(rupees);

  let grouped: string;
  if (digits.length <= 3) {
    grouped = digits;
  } else {
    const lastThree = digits.slice(-3);
    const rest = digits.slice(0, -3);
    grouped = `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${lastThree}`;
  }

  const fraction = remainder === 0 ? '' : `.${String(remainder).padStart(2, '0')}`;
  return `${negative ? '-' : ''}₹${grouped}${fraction}`;
}
