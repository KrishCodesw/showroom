import type { D1Database } from '@cloudflare/workers-types';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import { parseCsvObjects } from '../src/lib/import/csv';
import {
  buildImportPlan,
  SOURCE_COLUMNS,
  type ImageManifest,
  type ImportValidationReport,
  type SourceCsvRow,
} from '../src/lib/import/plan';
import { attachImportReport, runImport, type ImportRunStats } from '../src/lib/import/run';
import type { CategoryMapping, FinishMapping } from '../src/lib/mappings';

interface CliOptions {
  csv: string;
  manifest: string;
  images: string;
  baseline: string;
  mappings: string;
  report: string;
  dryRun: boolean;
  skipMigrate: boolean;
  brand: string;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    csv: 'data/raw/scuba_all_products.csv',
    manifest: 'data/raw/image_manifest.json',
    images: 'data/raw/images',
    baseline: 'data/baseline/scuba_all_products.csv',
    mappings: 'data/mappings',
    report: 'reports/import-report.json',
    dryRun: false,
    skipMigrate: false,
    brand: 'SCUBA',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const next = (): string => {
      const value = argv[i + 1];
      if (!value) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return value;
    };
    switch (arg) {
      case '--csv':
        options.csv = next();
        break;
      case '--manifest':
        options.manifest = next();
        break;
      case '--images':
        options.images = next();
        break;
      case '--baseline':
        options.baseline = next();
        break;
      case '--mappings':
        options.mappings = next();
        break;
      case '--report':
        options.report = next();
        break;
      case '--brand':
        options.brand = next();
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--skip-migrate':
        options.skipMigrate = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function readSourceRows(path: string): { rows: SourceCsvRow[]; hash: string } {
  const raw = readFileSync(path);
  const parsed = parseCsvObjects(raw.toString('utf8'));
  const rows = parsed.map((row, index) => {
    for (const column of SOURCE_COLUMNS) {
      if (!(column in row)) {
        throw new Error(`${path}: row ${index + 2} is missing column "${column}"`);
      }
    }
    const typed = {} as SourceCsvRow;
    for (const column of SOURCE_COLUMNS) typed[column] = row[column] ?? '';
    return typed;
  });
  return { rows, hash: sha256(raw) };
}

function applyLocalMigrations(): void {
  const wranglerBin = resolve('node_modules/wrangler/bin/wrangler.js');
  execFileSync(
    process.execPath,
    [wranglerBin, 'd1', 'migrations', 'apply', 'DB', '--local'],
    { stdio: 'inherit' },
  );
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  const categoryMapping = readJson<CategoryMapping>(join(options.mappings, 'categories.json'));
  const finishMapping = readJson<FinishMapping>(join(options.mappings, 'finishes.json'));
  const manifest = readJson<ImageManifest>(options.manifest);
  const { rows, hash: sourceHash } = readSourceRows(options.csv);
  const baselineRows = existsSync(options.baseline) ? readSourceRows(options.baseline).rows : [];

  // Verify every referenced image exists before touching the database.
  const missingFiles = new Set<string>();
  const hashCache = new Map<string, string>();
  for (const row of rows) {
    const file = row.image_file.trim();
    if (!file) continue;
    const fullPath = resolve(options.images, file);
    if (!existsSync(fullPath)) {
      missingFiles.add(file);
      continue;
    }
    if (!hashCache.has(file)) {
      hashCache.set(file, sha256(readFileSync(fullPath)).slice(0, 16));
    }
  }
  if (missingFiles.size > 0) {
    throw new Error(
      `Image files listed in the CSV are missing from ${options.images}: ${[...missingFiles].sort().join(', ')}`,
    );
  }

  const plan = buildImportPlan({
    rows,
    manifest,
    categoryMapping,
    finishMapping,
    baselineRows,
    brandName: options.brand,
    hashImage: (file) => hashCache.get(file) ?? sha256(file).slice(0, 16),
    source: { file: options.csv, hash: sourceHash },
  });

  const report = plan.report;
  const printSummary = (stats?: ImportRunStats): void => {
    const c = report.counts;
    console.log(
      `${options.dryRun ? 'DRY RUN' : 'IMPORT'}: rows=${c.inputRows} products=${c.uniqueProducts} inserted=${stats?.inserted ?? 0} updated=${stats?.updated ?? 0} unchanged=${stats?.unchanged ?? 0} stale=${stats?.staleInDatabase ?? 0}`,
    );
    console.log(
      `published=${c.published} unpublished=${c.unpublished} | images=${c.withImage} (hero=${report.images.hero} cutout=${report.images.cutout} low-res=${report.images.lowRes}) missing=${c.missingImage}`,
    );
    console.log(
      `flags: ${Object.entries(report.flags)
        .sort((a, b) => b[1] - a[1])
        .map(([flag, n]) => `${flag}=${n}`)
        .join(', ')}`,
    );
    console.log(
      `baseline: published ${report.baseline.baseline.published} -> ${report.baseline.current.published} (${report.baseline.delta.published >= 0 ? '+' : ''}${report.baseline.delta.published}); newly published ${report.baseline.newlyPublished.length}; newly unpublished ${report.baseline.newlyUnpublished.length}; warnings=${report.warnings.length}`,
    );
    console.log(`report: ${options.report}`);
  };

  const writeReport = (extra: Record<string, unknown>): void => {
    const output = { ...report, ...extra };
    mkdirSync(dirname(options.report), { recursive: true });
    writeFileSync(options.report, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  };

  if (options.dryRun) {
    writeReport({ database: null });
    printSummary();
    return;
  }

  if (!options.skipMigrate) {
    applyLocalMigrations();
  }

  const proxy = await getPlatformProxy<{ DB: D1Database }>({ configPath: 'wrangler.jsonc' });
  try {
    const db = proxy.env.DB;
    const result = await runImport(db, plan, {
      sourceFile: options.csv,
      sourceHash,
    });
    const fullReport: ImportValidationReport & {
      database: ImportRunStats & { runId: number };
    } = {
      ...report,
      database: { runId: result.runId, ...result.stats },
    };
    await attachImportReport(db, result.runId, fullReport);
    writeReport({ database: fullReport.database });
    printSummary(result.stats);
  } finally {
    await proxy.dispose();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
