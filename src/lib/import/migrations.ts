import type { D1Database } from '@cloudflare/workers-types';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Reads Drizzle SQL migrations in filename order and splits them into statements. */
export function loadMigrationStatements(migrationsDir: string): string[] {
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  const statements: string[] = [];
  for (const file of files) {
    const sql = readFileSync(join(migrationsDir, file), 'utf8');
    for (const chunk of sql.split(/-->\s*statement-breakpoint/)) {
      const statement = chunk.trim();
      if (statement) statements.push(statement);
    }
  }
  return statements;
}

/** Applies all migration statements directly. Used by tests on a fresh local D1. */
export async function applyMigrations(
  db: D1Database,
  migrationsDir = 'migrations',
): Promise<void> {
  for (const statement of loadMigrationStatements(migrationsDir)) {
    await db.prepare(statement).run();
  }
}
