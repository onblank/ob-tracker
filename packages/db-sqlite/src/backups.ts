import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { SqliteDatabase } from './index';

export interface SqliteBackupInspection {
  readonly sizeBytes: number;
  readonly schemaVersion: number;
}

export interface BackupHistoryEntry {
  readonly id: string;
  readonly createdAt: string;
  readonly path: string;
  readonly sizeBytes: number | null;
  readonly integrityStatus: 'ok' | 'failed' | 'unknown';
  readonly schemaVersion: number;
  readonly appVersion: string;
}

export async function inspectSqliteBackup(filename: string): Promise<SqliteBackupInspection> {
  const info = await stat(filename);
  if (!info.isFile() || info.size === 0) throw new Error('The backup file is empty or invalid.');
  const backup = new Database(filename, { readonly: true, fileMustExist: true });
  try {
    const integrity = backup.pragma('integrity_check') as Array<{ integrity_check: string }>;
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok')
      throw new Error('SQLite integrity check failed for this backup.');
    const tables = backup
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const tableNames = new Set(tables.map(({ name }) => name));
    for (const required of [
      'schema_migrations',
      'workers',
      'clients',
      'projects',
      'tasks',
      'billing_terms',
      'time_entries',
      'favorites',
      'app_settings',
      'backup_history',
    ]) {
      if (!tableNames.has(required))
        throw new Error(`The backup is missing the ${required} table.`);
    }
    const migration = backup
      .prepare('SELECT MAX(version) AS version FROM schema_migrations')
      .get() as { version: number | null };
    if (!migration.version || migration.version < 1)
      throw new Error('The backup has no supported database schema version.');
    return { sizeBytes: info.size, schemaVersion: migration.version };
  } finally {
    backup.close();
  }
}

export async function createSqliteBackup(
  source: SqliteDatabase,
  destination: string,
): Promise<SqliteBackupInspection> {
  await mkdir(dirname(destination), { recursive: true });
  const temporary = `${destination}.partial`;
  await rm(temporary, { force: true });
  try {
    await source.backup(temporary);
    const inspection = await inspectSqliteBackup(temporary);
    await rename(temporary, destination);
    return inspection;
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function cloneSqliteBackup(
  sourcePath: string,
  destination: string,
): Promise<SqliteBackupInspection> {
  const source = new Database(sourcePath, { readonly: true, fileMustExist: true });
  try {
    const inspection = await createSqliteBackup(source, destination);
    return inspection;
  } finally {
    source.close();
  }
}

export function mergeLocalBackupHistory(source: SqliteDatabase, targetPath: string): void {
  const target = new Database(targetPath, { fileMustExist: true });
  try {
    const entries = source
      .prepare(
        `SELECT id, created_at, path, size_bytes, integrity_status, schema_version, app_version
         FROM backup_history`,
      )
      .all() as Array<{
      id: string;
      created_at: string;
      path: string;
      size_bytes: number | null;
      integrity_status: 'ok' | 'failed' | 'unknown';
      schema_version: number;
      app_version: string;
    }>;
    const insert = target.prepare(
      `INSERT OR IGNORE INTO backup_history
       (id, created_at, path, size_bytes, integrity_status, schema_version, app_version)
       VALUES (@id, @created_at, @path, @size_bytes, @integrity_status, @schema_version, @app_version)`,
    );
    target.transaction(() => {
      for (const entry of entries) insert.run(entry);
    })();
  } finally {
    target.close();
  }
}

interface RestoreMarker {
  readonly expectedSha256: string;
}

async function sha256(filename: string): Promise<string> {
  const contents = await readFile(filename);
  return createHash('sha256').update(contents).digest('hex');
}

export async function installSqliteRestore(
  livePath: string,
  stagedPath: string,
  rollbackPath: string,
  markerPath: string,
): Promise<void> {
  await inspectSqliteBackup(stagedPath);
  await inspectSqliteBackup(rollbackPath);
  const marker: RestoreMarker = { expectedSha256: await sha256(stagedPath) };
  const displacedPath = `${livePath}.replaced`;
  await writeFile(`${markerPath}.partial`, JSON.stringify(marker), { mode: 0o600 });
  await rename(`${markerPath}.partial`, markerPath);
  try {
    await rm(displacedPath, { force: true });
    await rename(livePath, displacedPath);
    await rename(stagedPath, livePath);
    await inspectSqliteBackup(livePath);
    await rm(displacedPath, { force: true });
    await rm(markerPath, { force: true });
  } catch (error) {
    await rm(livePath, { force: true });
    try {
      const recoveryPath = `${livePath}.recovery`;
      await cloneSqliteBackup(rollbackPath, recoveryPath);
      await rename(recoveryPath, livePath);
      await rm(displacedPath, { force: true });
      await rm(markerPath, { force: true });
    } catch (rollbackError) {
      throw new Error('Restore failed and automatic rollback also failed.', {
        cause: rollbackError,
      });
    }
    throw error;
  }
}

export async function recoverInterruptedSqliteRestore(
  livePath: string,
  stagedPath: string,
  rollbackPath: string,
  markerPath: string,
): Promise<'none' | 'completed' | 'rolled_back'> {
  let marker: RestoreMarker;
  try {
    marker = JSON.parse(await readFile(markerPath, 'utf8')) as RestoreMarker;
    if (!/^[a-f0-9]{64}$/.test(marker.expectedSha256)) throw new Error('Invalid restore marker.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'none';
    try {
      await inspectSqliteBackup(rollbackPath);
      const recoveryPath = `${livePath}.recovery`;
      await cloneSqliteBackup(rollbackPath, recoveryPath);
      await rm(livePath, { force: true });
      await rename(recoveryPath, livePath);
      await rm(`${livePath}.replaced`, { force: true });
      await rm(stagedPath, { force: true });
      await rm(markerPath, { force: true });
      return 'rolled_back';
    } catch (rollbackError) {
      throw new Error('The interrupted restore marker is invalid and rollback failed.', {
        cause: rollbackError,
      });
    }
  }

  const displacedPath = `${livePath}.replaced`;
  try {
    if ((await sha256(livePath)) === marker.expectedSha256) {
      await inspectSqliteBackup(livePath);
      await rm(displacedPath, { force: true });
      await rm(stagedPath, { force: true });
      await rm(markerPath, { force: true });
      return 'completed';
    }
  } catch {
    // A missing or incomplete live file is recovered from the rollback copy below.
  }

  await inspectSqliteBackup(rollbackPath);
  const recoveryPath = `${livePath}.recovery`;
  await cloneSqliteBackup(rollbackPath, recoveryPath);
  await rm(livePath, { force: true });
  await rename(recoveryPath, livePath);
  await rm(displacedPath, { force: true });
  await rm(stagedPath, { force: true });
  await rm(markerPath, { force: true });
  return 'rolled_back';
}

export class SqliteBackupHistoryRepository {
  public constructor(private readonly db: SqliteDatabase) {}

  public list(): BackupHistoryEntry[] {
    const rows = this.db
      .prepare(
        `SELECT id, created_at, path, size_bytes, integrity_status, schema_version, app_version
         FROM backup_history ORDER BY created_at DESC`,
      )
      .all() as Array<{
      id: string;
      created_at: string;
      path: string;
      size_bytes: number | null;
      integrity_status: BackupHistoryEntry['integrityStatus'];
      schema_version: number;
      app_version: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      path: row.path,
      sizeBytes: row.size_bytes,
      integrityStatus: row.integrity_status,
      schemaVersion: row.schema_version,
      appVersion: row.app_version,
    }));
  }

  public add(entry: BackupHistoryEntry): void {
    this.db
      .prepare(
        `INSERT INTO backup_history
         (id, created_at, path, size_bytes, integrity_status, schema_version, app_version)
         VALUES (@id, @createdAt, @path, @sizeBytes, @integrityStatus, @schemaVersion, @appVersion)`,
      )
      .run(entry);
  }

  public delete(id: string): void {
    this.db.prepare('DELETE FROM backup_history WHERE id = ?').run(id);
  }
}
