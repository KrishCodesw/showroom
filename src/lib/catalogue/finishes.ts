import finishMapping from '../../data/catalogue/finishes.json';

interface FinishEntry {
  label: string;
  swatch: string;
  aliases: string[];
}

const finishes = (finishMapping as { finishes: Record<string, FinishEntry> }).finishes;
const swatches = (finishMapping as { swatches: Record<string, string> }).swatches;

const byCode = new Map<string, FinishEntry>(Object.entries(finishes));
const aliasToCode = new Map<string, string>();

// Longest/most specific names first: labels win over aliases, and an alias
// already claimed by an earlier entry is never reassigned.
for (const [code, entry] of byCode) {
  const label = entry.label.toUpperCase();
  if (!aliasToCode.has(label)) aliasToCode.set(label, code);
}
for (const [code, entry] of byCode) {
  for (const alias of entry.aliases) {
    const key = alias.toUpperCase();
    if (!aliasToCode.has(key)) aliasToCode.set(key, code);
  }
}

export interface ResolvedFinish {
  /** Canonical swatch slug, e.g. "black-matt". Unknown finishes use "unspecified". */
  key: string;
  /** Canonical display label, e.g. "Black Matt". */
  label: string;
  swatch: string;
  hex: string;
  known: boolean;
}

/**
 * Map the messy imported finish codes and labels onto the 17 canonical
 * finishes in data/mappings/finishes.json.
 */
export function resolveFinish(finishCode: string | null | undefined, finishLabel: string | null | undefined): ResolvedFinish {
  let entry: FinishEntry | undefined;
  if (finishCode) entry = byCode.get(finishCode);
  if (!entry && finishLabel) {
    const code = aliasToCode.get(finishLabel.trim().toUpperCase());
    if (code) entry = byCode.get(code);
  }

  if (entry) {
    return {
      key: entry.swatch,
      label: entry.label,
      swatch: entry.swatch,
      hex: swatches[entry.swatch] ?? swatches.neutral ?? '#d8d2c7',
      known: true,
    };
  }

  return {
    key: 'unspecified',
    label: finishLabel?.trim() || 'Not specified',
    swatch: 'neutral',
    hex: swatches.neutral ?? '#d8d2c7',
    known: false,
  };
}

/** Canonical display label for a swatch key, e.g. "black-matt" → "Black Matt". */
export function finishLabelFor(key: string): string {
  for (const entry of byCode.values()) {
    if (entry.swatch === key) return entry.label;
  }
  return 'Not specified';
}

/** Canonical label for the "other / not specified" filter bucket. */
export const UNSPECIFIED_FINISH_LABEL = 'Other / not specified';
