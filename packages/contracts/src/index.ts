import type { AppSettings } from '@obt/settings';
import type {
  BillingModel,
  EntityStatus,
  RoundingIncrementMinutes,
  RoundingMode,
  WorkType,
} from '@obt/domain';

export interface Worker {
  readonly id: string;
  readonly displayName: string;
  readonly companyName: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface Client {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly colorHex: string | null;
  readonly workType: WorkType;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

export interface Project {
  readonly id: string;
  readonly clientId: string;
  readonly name: string;
  readonly description: string;
  readonly status: EntityStatus;
  readonly colorHex: string | null;
  readonly workTypeOverride: WorkType | null;
  readonly estimatedSeconds: number | null;
  readonly budgetAmountMinor: number | null;
  readonly budgetCurrencyCode: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
  readonly archivedAt: string | null;
}

export interface Favorite {
  readonly id: string;
  readonly kind: 'client' | 'project' | 'task';
  readonly entityId: string;
  readonly createdAt: string;
}

export interface WorkActual {
  readonly projectId: string;
  readonly taskId: string | null;
  readonly trackedSeconds: number;
}

export type ReportPeriod = 'day' | 'week' | 'month';

export interface ReportTotals {
  readonly trackedSeconds: number;
  readonly roundedSeconds: number;
  readonly billableSeconds: number;
  readonly nonBillableSeconds: number;
  readonly learningSeconds: number;
}

export interface ReportMoneyTotal {
  readonly currencyCode: string;
  readonly amountMinor: number;
}

export interface FixedContractReportItem {
  readonly termId: string;
  readonly targetType: 'project' | 'task';
  readonly targetName: string;
  readonly currencyCode: string;
  readonly amountMinor: number;
  readonly effectiveFrom: string;
}

export interface TimeReport {
  readonly period: ReportPeriod;
  readonly startDate: string;
  readonly endDate: string;
  readonly clientId: string | null;
  readonly entries: TimeEntryListItem[];
  readonly totals: ReportTotals;
  readonly hourlyAmounts: ReportMoneyTotal[];
  readonly fixedContracts: FixedContractReportItem[];
}

export interface Task {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly description: string;
  readonly status: EntityStatus;
  readonly colorHex: string | null;
  readonly workTypeOverride: WorkType | null;
  readonly estimatedSeconds: number | null;
  readonly budgetAmountMinor: number | null;
  readonly budgetCurrencyCode: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
  readonly archivedAt: string | null;
}

export interface BillingTerm {
  readonly id: string;
  readonly clientId: string | null;
  readonly projectId: string | null;
  readonly taskId: string | null;
  readonly billingModel: BillingModel;
  readonly hourlyRateMinor: number | null;
  readonly fixedAmountMinor: number | null;
  readonly currencyCode: string | null;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly createdAt: string;
}

export type BillingTargetKind = 'client' | 'project' | 'task';

export interface TimeEntry {
  readonly id: string;
  readonly workerId: string;
  readonly clientId: string;
  readonly projectId: string;
  readonly taskId: string | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly startedTimezone: string;
  readonly startedUtcOffsetMinutes: number;
  readonly endedTimezone: string | null;
  readonly endedUtcOffsetMinutes: number | null;
  readonly note: string;
  readonly source: 'timer' | 'manual';
  readonly stopReason:
    'manual' | 'switch_task' | 'auto_stop' | 'clock_change' | 'idle_split' | 'recovery' | null;
  readonly workTypeSnapshot: WorkType;
  readonly billingModelSnapshot: BillingModel;
  readonly billingTermIdSnapshot: string | null;
  readonly hourlyRateMinorSnapshot: number | null;
  readonly currencyCodeSnapshot: string | null;
  readonly roundingModeSnapshot: RoundingMode;
  readonly roundingIncrementMinutesSnapshot: RoundingIncrementMinutes;
  readonly rawDurationSeconds: number | null;
  readonly roundedDurationSeconds: number | null;
  readonly calculatedAmountMinor: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TimeEntryListItem extends TimeEntry {
  readonly clientName: string;
  readonly projectName: string;
  readonly taskName: string | null;
}

export interface PortableDataSet {
  readonly workers: readonly Worker[];
  readonly clients: readonly Client[];
  readonly projects: readonly Project[];
  readonly tasks: readonly Task[];
  readonly billingTerms: readonly BillingTerm[];
  readonly timeEntries: readonly TimeEntry[];
}

export interface PortableArchiveMetadata {
  readonly exportId: string;
  readonly schemaVersion: number;
  readonly archiveSha256: string;
  readonly sourceFilename: string | null;
}

export interface PortableImportResult {
  readonly imported: number;
  readonly skipped: number;
  readonly alreadyImported: boolean;
}

export interface PortableTransferRepository {
  exportData(): PortableDataSet;
  importData(data: PortableDataSet, metadata: PortableArchiveMetadata): PortableImportResult;
}

export interface PortableTransferCodec {
  serialize(
    data: PortableDataSet,
    metadata: {
      readonly exportId: string;
      readonly appVersion: string;
      readonly exportedAt: string;
    },
  ): Uint8Array;
  parse(bytes: Uint8Array): {
    readonly data: PortableDataSet;
    readonly metadata: PortableArchiveMetadata;
  };
}

export interface CloseTimeEntryInput {
  readonly id: string;
  readonly endedAt: string;
  readonly endedTimezone: string;
  readonly endedUtcOffsetMinutes: number;
  readonly stopReason: NonNullable<TimeEntry['stopReason']>;
  readonly rawDurationSeconds: number;
  readonly roundedDurationSeconds: number;
  readonly calculatedAmountMinor: number;
  readonly updatedAt: string;
}

export interface UpdateClosedTimeEntryInput {
  readonly id: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly startedTimezone: string;
  readonly startedUtcOffsetMinutes: number;
  readonly endedTimezone: string;
  readonly endedUtcOffsetMinutes: number;
  readonly note: string;
  readonly rawDurationSeconds: number;
  readonly roundedDurationSeconds: number;
  readonly calculatedAmountMinor: number;
  readonly updatedAt: string;
}

export interface WorkerRepository {
  getLocal(): Worker | null;
  create(input: Worker): void;
}
export interface ClientRepository {
  listAll(): Client[];
  listActive(): Client[];
  getById(id: string): Client | null;
  create(input: Client): void;
  update(input: Client): void;
  setArchivedAt(id: string, archivedAt: string | null, updatedAt: string): void;
}
export interface ProjectRepository {
  listAll(): Project[];
  listActive(): Project[];
  getById(id: string): Project | null;
  create(input: Project): void;
  update(input: Project): void;
  markInProgress(id: string, updatedAt: string): void;
  setStatus(id: string, status: EntityStatus, completedAt: string | null, updatedAt: string): void;
  setArchivedAt(id: string, archivedAt: string | null, updatedAt: string): void;
}
export interface TaskRepository {
  listAll(): Task[];
  listActive(): Task[];
  listActiveForProject(projectId: string): Task[];
  getById(id: string): Task | null;
  create(input: Task): void;
  update(input: Task): void;
  markInProgress(id: string, updatedAt: string): void;
  setStatus(id: string, status: EntityStatus, completedAt: string | null, updatedAt: string): void;
  setArchivedAt(id: string, archivedAt: string | null, updatedAt: string): void;
}
export interface FavoriteRepository {
  listForWorker(workerId: string): Favorite[];
  create(workerId: string, favorite: Favorite): void;
  delete(workerId: string, kind: Favorite['kind'], entityId: string): void;
}
export interface BillingTermRepository {
  listAll(): BillingTerm[];
  findEffectiveForClient(clientId: string, at: string): BillingTerm | null;
  findEffectiveForProject(projectId: string, at: string): BillingTerm | null;
  findEffectiveForTask(taskId: string, at: string): BillingTerm | null;
  create(input: BillingTerm): void;
  closeOpenTerm(id: string, effectiveTo: string): void;
}
export interface TimeEntryRepository {
  getActive(workerId: string): TimeEntryListItem | null;
  getById(workerId: string, id: string): TimeEntryListItem | null;
  create(input: TimeEntry): void;
  close(input: CloseTimeEntryInput): void;
  updateClosed(input: UpdateClosedTimeEntryInput): void;
  deleteClosed(workerId: string, id: string): void;
  hasOverlap(workerId: string, startedAt: string, endedAt: string, excludeId?: string): boolean;
  listSince(workerId: string, since: string): TimeEntryListItem[];
  listRecent(workerId: string, limit: number): TimeEntryListItem[];
  listWorkActuals(workerId: string): WorkActual[];
  listStartedBetween(
    workerId: string,
    startInclusive: string,
    endExclusive: string,
  ): TimeEntryListItem[];
}
export interface SettingsRepository {
  get(): AppSettings;
  update(settings: AppSettings): void;
}
export interface Clock {
  now(): Date;
  monotonicMilliseconds(): number;
}
export interface TimeZoneProvider {
  current(): { readonly timeZone: string; readonly utcOffsetMinutes: number };
}
export interface IdGenerator {
  generate(): string;
}
export interface UnitOfWork {
  transaction<T>(work: () => T): T;
}
