import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { schema } from './schema';

export type Db = PgDatabase<any, typeof schema>;

export interface Database {
  db: Db;
  driver: 'pg' | 'pglite';
  close(): Promise<void>;
}

export interface DatabaseOptions {
  databaseUrl?: string;
  /** directory, or `memory://` for an in-memory database */
  pgliteDir: string;
  migrationsDir?: string;
  log?: (msg: string) => void;
}

/** Locates the drizzle migrations folder in dev (src/db) and in the bundled build (dist). */
export function findMigrationsDir(explicit?: string): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    explicit,
    process.env.MIGRATIONS_DIR,
    resolve(here, '../drizzle'),
    resolve(here, '../../drizzle'),
    resolve(process.cwd(), 'drizzle'),
    resolve(process.cwd(), 'apps/server/drizzle'),
  ].filter((c): c is string => !!c);
  for (const c of candidates) {
    if (existsSync(resolve(c, 'meta/_journal.json'))) return c;
  }
  throw new Error(`Could not find drizzle migrations folder (tried ${candidates.join(', ')})`);
}

export async function openDatabase(opts: DatabaseOptions): Promise<Database> {
  const migrationsFolder = findMigrationsDir(opts.migrationsDir);
  if (opts.databaseUrl) {
    const { default: pg } = await import('pg');
    const { drizzle } = await import('drizzle-orm/node-postgres');
    const { migrate } = await import('drizzle-orm/node-postgres/migrator');
    const pool = new pg.Pool({ connectionString: opts.databaseUrl, max: 10 });
    const db = drizzle(pool, { schema });
    await migrateWithRetry(() => migrate(db, { migrationsFolder }), opts.log);
    return { db: db as unknown as Db, driver: 'pg', close: () => pool.end() };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const { migrate } = await import('drizzle-orm/pglite/migrator');
  const memory = opts.pgliteDir === 'memory://' || opts.pgliteDir === ':memory:';
  if (!memory) mkdirSync(opts.pgliteDir, { recursive: true });
  const client = memory ? new PGlite() : new PGlite(resolve(opts.pgliteDir));
  await client.waitReady;
  const db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder });
  opts.log?.(`Using PGlite database ${memory ? '(in-memory)' : `at ${resolve(opts.pgliteDir)}`}`);
  return { db: db as unknown as Db, driver: 'pglite', close: () => client.close() };
}

/** Postgres may still be starting when the app container boots. */
async function migrateWithRetry(run: () => Promise<void>, log?: (msg: string) => void): Promise<void> {
  let attempt = 0;
  for (;;) {
    try {
      await run();
      return;
    } catch (err) {
      const code = (err as { code?: string }).code;
      const retryable = code === 'ECONNREFUSED' || code === '57P03' || code === 'ENOTFOUND' || code === 'EAI_AGAIN';
      if (!retryable || attempt >= 30) throw err;
      attempt++;
      log?.(`Database not ready (${code}), retrying in 2s…`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}
