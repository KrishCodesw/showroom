export interface CategoryTarget {
  slug: string;
  name: string;
  sortOrder: number;
}

export interface CategoryMappingEntry {
  slug: string;
  confidence: string;
  note?: string;
}

export interface CategoryMapping {
  version: number;
  targets: CategoryTarget[];
  categories: Record<string, CategoryMappingEntry>;
}

export interface FinishEntry {
  label: string;
  swatch: string;
  aliases: string[];
}

export interface FinishMapping {
  version: number;
  neutralSwatch: string;
  swatches: Record<string, string>;
  finishes: Record<string, FinishEntry>;
}

export type FinishStatus = 'none' | 'canonical' | 'raw' | 'conflict';

export interface ResolvedFinish {
  label: string | null;
  code: string | null;
  swatch: string;
  status: FinishStatus;
}

function clean(value: string | null | undefined): string {
  return (value ?? '').trim().replace(/\s+/g, ' ');
}

function upper(value: string): string {
  return value.toUpperCase();
}

export function validateMappings(
  categoryMapping: CategoryMapping,
  finishMapping: FinishMapping,
): string[] {
  const errors: string[] = [];
  const targetSlugs = new Set(categoryMapping.targets.map((target) => target.slug));
  if (targetSlugs.size !== categoryMapping.targets.length) {
    errors.push('Category mapping has duplicate target slugs');
  }
  for (const [source, entry] of Object.entries(categoryMapping.categories)) {
    if (!targetSlugs.has(entry.slug)) {
      errors.push(`Category "${source}" maps to unknown target "${entry.slug}"`);
    }
  }
  if (!finishMapping.swatches[finishMapping.neutralSwatch]) {
    errors.push(`Finish mapping neutral swatch "${finishMapping.neutralSwatch}" is not defined`);
  }
  for (const [code, entry] of Object.entries(finishMapping.finishes)) {
    if (!entry.label.trim()) errors.push(`Finish "${code}" has no label`);
    if (!finishMapping.swatches[entry.swatch]) {
      errors.push(`Finish "${code}" uses unknown swatch "${entry.swatch}"`);
    }
  }
  return errors;
}

/**
 * Resolves the display label, code and swatch token for a row's finish.
 * Rules:
 * - A known code with matching (or blank) finish text gets its canonical label.
 * - If the raw finish text contradicts the code, keep the raw text and use the
 *   neutral swatch; never guess which one is right.
 * - Unknown codes stay as raw codes with the neutral swatch.
 * - A raw finish text without a known code may still match a canonical label.
 */
export function resolveFinish(
  rawFinish: string | null | undefined,
  rawCode: string | null | undefined,
  mapping: FinishMapping,
): ResolvedFinish {
  const finishText = clean(rawFinish);
  const code = upper(clean(rawCode)) || null;
  const neutral = mapping.neutralSwatch;
  const entry = code ? mapping.finishes[code] : undefined;

  if (entry) {
    if (!finishText) {
      return { label: entry.label, code, swatch: entry.swatch, status: 'canonical' };
    }
    const rawUpper = upper(finishText);
    const accepted = new Set([upper(entry.label), ...entry.aliases.map(upper)]);
    if (accepted.has(rawUpper)) {
      return { label: entry.label, code, swatch: entry.swatch, status: 'canonical' };
    }
    return { label: finishText, code, swatch: neutral, status: 'conflict' };
  }

  if (finishText) {
    const rawUpper = upper(finishText);
    let matched: FinishEntry | undefined;
    // Exact canonical label matches win over alias matches.
    for (const candidate of Object.values(mapping.finishes)) {
      if (upper(candidate.label) === rawUpper) {
        matched = candidate;
        break;
      }
    }
    if (!matched) {
      for (const candidate of Object.values(mapping.finishes)) {
        if (candidate.aliases.some((alias) => upper(alias) === rawUpper)) {
          matched = candidate;
          break;
        }
      }
    }
    if (matched) {
      return { label: matched.label, code, swatch: matched.swatch, status: 'canonical' };
    }
    return { label: finishText, code, swatch: neutral, status: 'raw' };
  }

  if (code) {
    return { label: code, code, swatch: neutral, status: 'raw' };
  }

  return { label: null, code: null, swatch: neutral, status: 'none' };
}

export function swatchColor(mapping: FinishMapping, token: string): string {
  return mapping.swatches[token] ?? mapping.swatches[mapping.neutralSwatch] ?? '#d8d2c7';
}
