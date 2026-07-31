import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';

/**
 * A small forward-only SQL migrator — the Flyway of this repo.
 *
 * Files are named `V<n>__<description>.sql` and applied in numeric order inside one transaction
 * each, recorded in `schema_migration` with a checksum. Editing an already-applied migration is a
 * hard error: in a system whose whole point is that the books are trustworthy, a schema that
 * silently differs between environments is not a class of bug worth tolerating.
 */
export interface MigrateOptions {
  connectionString: string;
  /** Directory of `V<n>__*.sql` files. */
  directory: string;
  /** Create and migrate inside this schema (the settlement-worker uses `settlement`). */
  schema?: string;
}

interface MigrationFile {
  version: number;
  name: string;
  path: string;
}

const FILE_PATTERN = /^V(\d+)__([A-Za-z0-9._-]+)\.sql$/;

export async function migrate(options: MigrateOptions): Promise<void> {
  const logger = new Logger('Migrator');
  const files = await discover(options.directory);
  if (files.length === 0) {
    logger.warn(`no migrations found in ${options.directory}`);
    return;
  }

  const client = new Client({ connectionString: options.connectionString });
  await client.connect();
  try {
    if (options.schema) {
      await client.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(options.schema)}`);
      await client.query(`SET search_path TO ${quoteIdent(options.schema)}, public`);
    }
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migration (
        version     INT         PRIMARY KEY,
        name        TEXT        NOT NULL,
        checksum    TEXT        NOT NULL,
        applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const applied = new Map<number, string>();
    const { rows } = await client.query<{ version: number; checksum: string }>(
      'SELECT version, checksum FROM schema_migration',
    );
    for (const row of rows) {
      applied.set(row.version, row.checksum);
    }

    for (const file of files) {
      const sql = await readFile(file.path, 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const previous = applied.get(file.version);

      if (previous !== undefined) {
        if (previous !== checksum) {
          throw new Error(
            `migration V${file.version} (${file.name}) has changed since it was applied ` +
              `(${previous.slice(0, 12)} → ${checksum.slice(0, 12)}). Add a new migration instead.`,
          );
        }
        continue;
      }

      logger.log(`applying V${file.version} — ${file.name}`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migration (version, name, checksum) VALUES ($1, $2, $3)',
          [file.version, file.name, checksum],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
    logger.log(`schema up to date (${files.length} migration(s))`);
  } finally {
    await client.end();
  }
}

async function discover(directory: string): Promise<MigrationFile[]> {
  const entries = await readdir(directory);
  const files: MigrationFile[] = [];
  for (const entry of entries) {
    const match = FILE_PATTERN.exec(entry);
    if (!match) {
      continue;
    }
    const [, version, name] = match;
    files.push({ version: Number(version), name: String(name), path: join(directory, entry) });
  }
  files.sort((a, b) => a.version - b.version);
  assertUniqueVersions(files);
  return files;
}

function assertUniqueVersions(files: readonly MigrationFile[]): void {
  for (let i = 1; i < files.length; i++) {
    const current = files[i];
    const previous = files[i - 1];
    if (current && previous && current.version === previous.version) {
      throw new Error(`duplicate migration version V${current.version}`);
    }
  }
}

/** Schema names come from config, never from a request — but quote them anyway. */
function quoteIdent(identifier: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error(`unsafe schema identifier: ${identifier}`);
  }
  return `"${identifier}"`;
}
