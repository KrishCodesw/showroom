export const LOW_RES_FLAG = 'low-res photo';

/** Extra flags added by the importer when a price cannot be used. */
export const INVALID_PRICE_FLAG = 'invalid price';
export const INVALID_SELLING_PRICE_FLAG = 'invalid selling price';
export const SELLING_ABOVE_MRP_FLAG = 'selling price above mrp';

/** Splits `review_flags` from the catalogue CSV into normalized lowercase flags. */
export function parseFlags(raw: string | null | undefined): string[] {
  const seen = new Set<string>();
  for (const part of (raw ?? '').split(';')) {
    const flag = part.trim().toLowerCase().replace(/\s+/g, ' ');
    if (flag) seen.add(flag);
  }
  return [...seen];
}

export function joinFlags(flags: readonly string[]): string | null {
  const unique = [...new Set(flags.map((flag) => flag.trim().toLowerCase()).filter(Boolean))];
  return unique.length > 0 ? unique.join('; ') : null;
}

/** Flags that block publication. "low-res photo" alone does not. */
export function blockingFlags(flags: readonly string[]): string[] {
  return flags.filter((flag) => flag !== LOW_RES_FLAG);
}

export interface PublishCheckInput {
  flags: readonly string[];
  mrpPaise: number | null;
  sellingPricePaise: number | null;
}

export interface PublishDecision {
  published: boolean;
  /** Short human-readable reason used in the validation report. */
  reason: 'publishable' | 'blank price' | 'blocking flags';
  blockingFlags: string[];
}

/**
 * Publication rule (AGENTS.md section 3):
 * - a blank or unusable price keeps the product unpublished;
 * - any review flag other than "low-res photo" keeps it unpublished;
 * - "low-res photo" alone with a price is publishable.
 */
export function decidePublication(input: PublishCheckInput): PublishDecision {
  const blocking = blockingFlags(input.flags);
  if (input.mrpPaise === null) {
    return { published: false, reason: 'blank price', blockingFlags: blocking };
  }
  if (blocking.length > 0) {
    return { published: false, reason: 'blocking flags', blockingFlags: blocking };
  }
  return { published: true, reason: 'publishable', blockingFlags: [] };
}

export function isPublishable(input: PublishCheckInput): boolean {
  return decidePublication(input).published;
}
