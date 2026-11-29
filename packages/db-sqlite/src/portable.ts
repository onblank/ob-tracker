import { randomUUID } from 'node:crypto';
import type {
  BillingTerm,
  Client,
  PortableArchiveMetadata,
  PortableDataSet,
  PortableImportResult,
  PortableTransferRepository,
  Project,
  Task,
  TimeEntry,
  Worker,
} from '@obt/contracts';
import type { SqliteDatabase } from './index';

type SharedRow = Record<string, string | number | null>;

function toSqlName(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

function toSqlRow(row: object): SharedRow {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [toSqlName(key), value as string | number | null]),
  );
}

const portableTables = {
  workers: ['id', 'display_name', 'company_name', 'created_at', 'updated_at'],
  clients: [
    'id',
    'name',
    'description',
    'color_hex',
    'work_type',
    'created_at',
    'updated_at',
    'archived_at',
  ],
  projects: [
    'id',
    'client_id',
    'name',
    'description',
    'status',
    'color_hex',
    'work_type_override',
    'estimated_seconds',
    'budget_amount_minor',
    'budget_currency_code',
    'created_at',
    'updated_at',
    'completed_at',
    'archived_at',
  ],
  tasks: [
    'id',
    'project_id',
    'name',
    'description',
    'status',
    'color_hex',
    'work_type_override',
    'estimated_seconds',
    'budget_amount_minor',
    'budget_currency_code',
    'created_at',
    'updated_at',
    'completed_at',
    'archived_at',
  ],
  billing_terms: [
    'id',
    'client_id',
    'project_id',
    'task_id',
    'billing_model',
    'hourly_rate_minor',
    'fixed_amount_minor',
    'currency_code',
    'effective_from',
    'effective_to',
    'created_at',
  ],
  time_entries: [
    'id',
    'worker_id',
    'client_id',
    'project_id',
    'task_id',
    'started_at',
    'ended_at',
    'started_timezone',
    'started_utc_offset_minutes',
    'ended_timezone',
    'ended_utc_offset_minutes',
    'note',
    'source',
    'stop_reason',
    'work_type_snapshot',
    'billing_model_snapshot',
    'billing_term_id_snapshot',
    'hourly_rate_minor_snapshot',
    'currency_code_snapshot',
    'rounding_mode_snapshot',
    'rounding_increment_minutes_snapshot',
    'raw_duration_seconds',
    'rounded_duration_seconds',
    'calculated_amount_minor',
    'created_at',
    'updated_at',
  ],
} as const;

export class SqlitePortableTransferRepository implements PortableTransferRepository {
  public constructor(private readonly db: SqliteDatabase) {}

  public exportData(): PortableDataSet {
    return {
      workers: this.db
        .prepare(
          'SELECT id, display_name AS displayName, company_name AS companyName, created_at AS createdAt, updated_at AS updatedAt FROM workers ORDER BY created_at, id',
        )
        .all() as Worker[],
      clients: this.db
        .prepare(
          'SELECT id, name, description, color_hex AS colorHex, work_type AS workType, created_at AS createdAt, updated_at AS updatedAt, archived_at AS archivedAt FROM clients ORDER BY created_at, id',
        )
        .all() as Client[],
      projects: this.db
        .prepare(
          'SELECT id, client_id AS clientId, name, description, status, color_hex AS colorHex, work_type_override AS workTypeOverride, estimated_seconds AS estimatedSeconds, budget_amount_minor AS budgetAmountMinor, budget_currency_code AS budgetCurrencyCode, created_at AS createdAt, updated_at AS updatedAt, completed_at AS completedAt, archived_at AS archivedAt FROM projects ORDER BY created_at, id',
        )
        .all() as Project[],
      tasks: this.db
        .prepare(
          'SELECT id, project_id AS projectId, name, description, status, color_hex AS colorHex, work_type_override AS workTypeOverride, estimated_seconds AS estimatedSeconds, budget_amount_minor AS budgetAmountMinor, budget_currency_code AS budgetCurrencyCode, created_at AS createdAt, updated_at AS updatedAt, completed_at AS completedAt, archived_at AS archivedAt FROM tasks ORDER BY created_at, id',
        )
        .all() as Task[],
      billingTerms: this.db
        .prepare(
          'SELECT id, client_id AS clientId, project_id AS projectId, task_id AS taskId, billing_model AS billingModel, hourly_rate_minor AS hourlyRateMinor, fixed_amount_minor AS fixedAmountMinor, currency_code AS currencyCode, effective_from AS effectiveFrom, effective_to AS effectiveTo, created_at AS createdAt FROM billing_terms ORDER BY effective_from, id',
        )
        .all() as BillingTerm[],
      timeEntries: this.db
        .prepare(
          'SELECT id, worker_id AS workerId, client_id AS clientId, project_id AS projectId, task_id AS taskId, started_at AS startedAt, ended_at AS endedAt, started_timezone AS startedTimezone, started_utc_offset_minutes AS startedUtcOffsetMinutes, ended_timezone AS endedTimezone, ended_utc_offset_minutes AS endedUtcOffsetMinutes, note, source, stop_reason AS stopReason, work_type_snapshot AS workTypeSnapshot, billing_model_snapshot AS billingModelSnapshot, billing_term_id_snapshot AS billingTermIdSnapshot, hourly_rate_minor_snapshot AS hourlyRateMinorSnapshot, currency_code_snapshot AS currencyCodeSnapshot, rounding_mode_snapshot AS roundingModeSnapshot, rounding_increment_minutes_snapshot AS roundingIncrementMinutesSnapshot, raw_duration_seconds AS rawDurationSeconds, rounded_duration_seconds AS roundedDurationSeconds, calculated_amount_minor AS calculatedAmountMinor, created_at AS createdAt, updated_at AS updatedAt FROM time_entries ORDER BY started_at, id',
        )
        .all() as TimeEntry[],
    };
  }

  public importData(
    data: PortableDataSet,
    metadata: PortableArchiveMetadata,
  ): PortableImportResult {
    return this.db.transaction(() => {
      const byHash = this.db
        .prepare('SELECT export_id FROM import_history WHERE file_hash_sha256 = ?')
        .get(metadata.archiveSha256) as { export_id: string } | undefined;
      if (byHash) {
        if (byHash.export_id !== metadata.exportId)
          throw new Error('This archive hash is already associated with a different export ID.');
        return { imported: 0, skipped: this.recordCount(data), alreadyImported: true };
      }
      const byExportId = this.db
        .prepare('SELECT file_hash_sha256 FROM import_history WHERE export_id = ?')
        .get(metadata.exportId) as { file_hash_sha256: string } | undefined;
      if (byExportId)
        throw new Error('This export ID was previously imported with different contents.');

      const localWorkers = this.db.prepare('SELECT id FROM workers').all() as Array<{ id: string }>;
      const incomingWorker = data.workers[0];
      if (!incomingWorker || data.workers.length !== 1)
        throw new Error('Import requires exactly one Worker.');
      if (localWorkers.some(({ id }) => id !== incomingWorker.id))
        throw new Error('This archive belongs to a different Worker.');

      let imported = 0;
      let skipped = 0;
      const addRows = (table: keyof typeof portableTables, rows: readonly object[]) => {
        const result = this.applyRows(table, rows);
        imported += result.imported;
        skipped += result.skipped;
      };
      addRows('workers', data.workers);
      addRows('clients', data.clients);
      addRows('projects', data.projects);
      addRows('tasks', data.tasks);
      addRows('billing_terms', data.billingTerms);
      addRows('time_entries', data.timeEntries);
      this.db
        .prepare(
          `INSERT INTO import_history(id, export_id, imported_at, schema_version, file_hash_sha256, source_filename)
         VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          metadata.exportId,
          new Date().toISOString(),
          metadata.schemaVersion,
          metadata.archiveSha256,
          metadata.sourceFilename,
        );
      return { imported, skipped, alreadyImported: false };
    })();
  }

  private recordCount(data: PortableDataSet): number {
    return (
      data.workers.length +
      data.clients.length +
      data.projects.length +
      data.tasks.length +
      data.billingTerms.length +
      data.timeEntries.length
    );
  }

  private applyRows(
    table: keyof typeof portableTables,
    rows: readonly object[],
  ): { imported: number; skipped: number } {
    const columns = portableTables[table] as readonly string[];
    const columnList = columns.join(', ');
    const placeholders = columns.map((column) => `@${column}`).join(', ');
    const select = this.db.prepare(`SELECT ${columnList} FROM ${table} WHERE id = ?`);
    const insert = this.db.prepare(`INSERT INTO ${table}(${columnList}) VALUES (${placeholders})`);
    let imported = 0;
    let skipped = 0;
    for (const input of rows) {
      const row = toSqlRow(input);
      const existing = select.get(row.id) as SharedRow | undefined;
      if (existing) {
        if (columns.some((column) => existing[column] !== row[column]))
          throw new Error(`Conflicting ${table} record for ID ${row.id}.`);
        skipped += 1;
      } else {
        insert.run(row);
        imported += 1;
      }
    }
    return { imported, skipped };
  }
}
