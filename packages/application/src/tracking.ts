import { z } from 'zod';
import {
  calculateClosedTimeEntry,
  autoStopAt,
  resolveEntryBillingTerm,
  resolveWorkType,
  shouldAutoStop,
  validateManualEntryInterval,
} from '@obt/domain';
import type {
  BillingTerm,
  BillingTermRepository,
  CloseTimeEntryInput,
  Client,
  ClientRepository,
  Clock,
  IdGenerator,
  Project,
  ProjectRepository,
  SettingsRepository,
  TimeEntry,
  TimeEntryListItem,
  TimeEntryRepository,
  TimeZoneProvider,
  UnitOfWork,
  WorkerRepository,
} from '@obt/contracts';

const createClientSchema = z.object({
  name: z.string().trim().min(1).max(180),
  description: z.string().trim().max(2_000).default(''),
});

const createProjectSchema = z.object({
  clientId: z.string().uuid(),
  name: z.string().trim().min(1).max(180),
  description: z.string().trim().max(2_000).default(''),
});

const startTimerSchema = z.object({
  projectId: z.string().uuid(),
  note: z.string().trim().max(2_000).default(''),
});
const manualTimeEntrySchema = z.object({
  projectId: z.string().uuid(),
  startedAt: z.string().datetime({ offset: true }),
  endedAt: z.string().datetime({ offset: true }),
  note: z.string().trim().max(2_000).default(''),
});
const editTimeEntrySchema = z.object({
  id: z.string().uuid(),
  startedAt: z.string().datetime({ offset: true }),
  endedAt: z.string().datetime({ offset: true }),
  note: z.string().trim().max(2_000).default(''),
});
const localDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const [year, month, day] = value.split('-').map(Number);
    const parsed = new Date(Date.UTC(year!, month! - 1, day!));
    return (
      parsed.getUTCFullYear() === year &&
      parsed.getUTCMonth() === month! - 1 &&
      parsed.getUTCDate() === day
    );
  }, 'Choose a valid calendar date.');

export type CreateClientInput = z.input<typeof createClientSchema>;
export type CreateProjectInput = z.input<typeof createProjectSchema>;
export type StartTimerInput = z.input<typeof startTimerSchema>;
export type ManualTimeEntryInput = z.input<typeof manualTimeEntrySchema>;
export type EditTimeEntryInput = z.input<typeof editTimeEntrySchema>;
export type GetDailyHistoryInput = z.input<typeof localDateSchema>;

export interface TodayTotals {
  readonly trackedSeconds: number;
  readonly billableSeconds: number;
  readonly nonBillableSeconds: number;
  readonly learningSeconds: number;
}

export interface TrackerState {
  readonly clients: Client[];
  readonly projects: Project[];
  readonly activeEntry: TimeEntryListItem | null;
  readonly todayEntries: TimeEntryListItem[];
  readonly todayTotals: TodayTotals;
}

export interface DailyHistory {
  readonly date: string;
  readonly entries: TimeEntryListItem[];
  readonly totals: TodayTotals & { readonly roundedSeconds: number };
}

function localStartOfDay(date: Date): string {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  return start.toISOString();
}

function calculateTodayTotals(entries: TimeEntryListItem[]): TodayTotals {
  return entries.reduce<TodayTotals>(
    (totals, entry) => {
      const seconds = entry.rawDurationSeconds ?? 0;
      return {
        trackedSeconds: totals.trackedSeconds + seconds,
        billableSeconds:
          totals.billableSeconds + (entry.workTypeSnapshot === 'billable' ? seconds : 0),
        nonBillableSeconds:
          totals.nonBillableSeconds + (entry.workTypeSnapshot === 'non_billable' ? seconds : 0),
        learningSeconds:
          totals.learningSeconds + (entry.workTypeSnapshot === 'learning' ? seconds : 0),
      };
    },
    { trackedSeconds: 0, billableSeconds: 0, nonBillableSeconds: 0, learningSeconds: 0 },
  );
}

function closeEntryInput(
  active: TimeEntry,
  endedAt: Date,
  timeZone: TimeZoneProvider,
  stopReason: NonNullable<TimeEntry['stopReason']>,
): CloseTimeEntryInput {
  const calculated = calculateClosedTimeEntry({
    startedAtMs: new Date(active.startedAt).getTime(),
    endedAtMs: endedAt.getTime(),
    workType: active.workTypeSnapshot,
    billingModel: active.billingModelSnapshot,
    hourlyRateMinor: active.hourlyRateMinorSnapshot,
    currencyCode: active.currencyCodeSnapshot,
    roundingMode: active.roundingModeSnapshot,
    roundingIncrementMinutes: active.roundingIncrementMinutesSnapshot,
  });
  const zone = timeZone.current().timeZone;
  const endedAtIso = endedAt.toISOString();
  return {
    id: active.id,
    endedAt: endedAtIso,
    endedTimezone: zone,
    endedUtcOffsetMinutes: offsetAt(endedAt, zone),
    stopReason,
    ...calculated,
    updatedAt: endedAtIso,
  };
}

export class GetTrackerState {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly clients: ClientRepository,
    private readonly projects: ProjectRepository,
    private readonly entries: TimeEntryRepository,
    private readonly clock: Clock,
  ) {}

  public execute(): TrackerState {
    const worker = this.workers.getLocal();
    if (!worker) throw new Error('Complete onboarding before using the tracker.');
    const todayEntries = this.entries.listSince(worker.id, localStartOfDay(this.clock.now()));
    return {
      clients: this.clients.listActive(),
      projects: this.projects.listActive(),
      activeEntry: this.entries.getActive(worker.id),
      todayEntries,
      todayTotals: calculateTodayTotals(todayEntries),
    };
  }
}

function addCalendarDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const next = new Date(Date.UTC(year!, month! - 1, day! + days));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
}

function instantForLocalMidnight(date: string, timeZone: string): Date {
  const [year, month, day] = date.split('-').map(Number);
  const wallClockUtc = Date.UTC(year!, month! - 1, day!);
  let instantMs = wallClockUtc;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const next = wallClockUtc - offsetAt(new Date(instantMs), timeZone) * 60_000;
    if (next === instantMs) break;
    instantMs = next;
  }
  return new Date(instantMs);
}

function calculateDailyTotals(entries: TimeEntryListItem[]): DailyHistory['totals'] {
  const totals = calculateTodayTotals(entries);
  return {
    ...totals,
    roundedSeconds: entries.reduce((sum, entry) => sum + (entry.roundedDurationSeconds ?? 0), 0),
  };
}

export class GetDailyHistory {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly entries: TimeEntryRepository,
    private readonly timeZone: TimeZoneProvider,
  ) {}

  public execute(rawInput: GetDailyHistoryInput): DailyHistory {
    const date = localDateSchema.parse(rawInput);
    const worker = this.workers.getLocal();
    if (!worker) throw new Error('Complete onboarding before viewing time history.');
    const zone = this.timeZone.current().timeZone;
    const startInclusive = instantForLocalMidnight(date, zone).toISOString();
    const endExclusive = instantForLocalMidnight(addCalendarDays(date, 1), zone).toISOString();
    const entries = this.entries.listStartedBetween(worker.id, startInclusive, endExclusive);
    return { date, entries, totals: calculateDailyTotals(entries) };
  }
}

export class CreateClient {
  public constructor(
    private readonly clients: ClientRepository,
    private readonly billingTerms: BillingTermRepository,
    private readonly settings: SettingsRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  public execute(rawInput: CreateClientInput): Client {
    const input = createClientSchema.parse(rawInput);
    const now = this.clock.now().toISOString();
    const settings = this.settings.get();
    const client: Client = {
      id: this.ids.generate(),
      name: input.name,
      description: input.description,
      colorHex: null,
      workType: settings.defaultWorkType,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    };

    return this.unitOfWork.transaction(() => {
      this.clients.create(client);
      const canUseHourlyDefault =
        settings.defaultBillingModel === 'hourly' && settings.defaultHourlyRateMinor !== null;
      const billingTerm: BillingTerm = {
        id: this.ids.generate(),
        clientId: client.id,
        projectId: null,
        taskId: null,
        billingModel: canUseHourlyDefault ? 'hourly' : 'none',
        hourlyRateMinor: canUseHourlyDefault ? settings.defaultHourlyRateMinor : null,
        fixedAmountMinor: null,
        currencyCode: canUseHourlyDefault ? settings.defaultCurrencyCode : null,
        effectiveFrom: now,
        effectiveTo: null,
        createdAt: now,
      };
      this.billingTerms.create(billingTerm);
      return client;
    });
  }
}

export class CreateProject {
  public constructor(
    private readonly clients: ClientRepository,
    private readonly projects: ProjectRepository,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  public execute(rawInput: CreateProjectInput): Project {
    const input = createProjectSchema.parse(rawInput);
    const client = this.clients.getById(input.clientId);
    if (!client || client.archivedAt !== null) throw new Error('Choose an active client.');
    const now = this.clock.now().toISOString();
    const project: Project = {
      id: this.ids.generate(),
      clientId: client.id,
      name: input.name,
      description: input.description,
      status: 'not_started',
      colorHex: null,
      workTypeOverride: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      archivedAt: null,
    };
    this.projects.create(project);
    return project;
  }
}

export class StartTimer {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly clients: ClientRepository,
    private readonly projects: ProjectRepository,
    private readonly billingTerms: BillingTermRepository,
    private readonly entries: TimeEntryRepository,
    private readonly settings: SettingsRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock,
    private readonly timeZone: TimeZoneProvider,
    private readonly ids: IdGenerator,
  ) {}

  public execute(
    rawInput: StartTimerInput,
    options: { readonly switchCurrent?: boolean } = {},
  ): TimeEntry {
    const input = startTimerSchema.parse(rawInput);
    const worker = this.workers.getLocal();
    if (!worker) throw new Error('Complete onboarding before starting a timer.');
    const active = this.entries.getActive(worker.id);
    if (active && !options.switchCurrent)
      throw new Error('Stop the current timer before starting another.');
    const project = this.projects.getById(input.projectId);
    if (!project || project.archivedAt !== null) throw new Error('Choose an active project.');
    if (project.status === 'completed')
      throw new Error('Reopen the completed project before tracking time.');
    const client = this.clients.getById(project.clientId);
    if (!client || client.archivedAt !== null)
      throw new Error('The project client is archived or unavailable.');

    const now = this.clock.now().toISOString();
    const zone = this.timeZone.current();
    const settings = this.settings.get();
    const clientTerm = this.billingTerms.findEffectiveForClient(client.id, now);
    const projectTerm = this.billingTerms.findEffectiveForProject(project.id, now);
    const effectiveTerm = resolveEntryBillingTerm({
      client: clientTerm,
      project: projectTerm,
      task: null,
    });
    const billingModel = effectiveTerm?.billingModel ?? 'none';
    const entry: TimeEntry = {
      id: this.ids.generate(),
      workerId: worker.id,
      clientId: client.id,
      projectId: project.id,
      taskId: null,
      startedAt: now,
      endedAt: null,
      startedTimezone: zone.timeZone,
      startedUtcOffsetMinutes: zone.utcOffsetMinutes,
      endedTimezone: null,
      endedUtcOffsetMinutes: null,
      note: input.note,
      source: 'timer',
      stopReason: null,
      workTypeSnapshot: resolveWorkType({
        client: client.workType,
        project: project.workTypeOverride,
      }),
      billingModelSnapshot: billingModel,
      billingTermIdSnapshot: effectiveTerm?.id ?? null,
      hourlyRateMinorSnapshot:
        billingModel === 'hourly' ? (effectiveTerm?.hourlyRateMinor ?? null) : null,
      currencyCodeSnapshot: billingModel === 'none' ? null : (effectiveTerm?.currencyCode ?? null),
      roundingModeSnapshot: settings.roundingMode,
      roundingIncrementMinutesSnapshot: settings.roundingIncrementMinutes,
      rawDurationSeconds: null,
      roundedDurationSeconds: null,
      calculatedAmountMinor: null,
      createdAt: now,
      updatedAt: now,
    };

    return this.unitOfWork.transaction(() => {
      if (active)
        this.entries.close(closeEntryInput(active, new Date(now), this.timeZone, 'switch_task'));
      this.entries.create(entry);
      if (project.status === 'not_started') this.projects.markInProgress(project.id, now);
      return entry;
    });
  }
}

export class SwitchTimer {
  public constructor(private readonly startTimer: StartTimer) {}

  public execute(rawInput: StartTimerInput): TimeEntry {
    return this.startTimer.execute(rawInput, { switchCurrent: true });
  }
}

export class StopTimer {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly entries: TimeEntryRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock,
    private readonly timeZone: TimeZoneProvider,
  ) {}

  public execute(): void {
    const worker = this.workers.getLocal();
    if (!worker) throw new Error('Complete onboarding before stopping a timer.');
    const active = this.entries.getActive(worker.id);
    if (!active) throw new Error('There is no active timer to stop.');
    const endedAt = this.clock.now();
    this.unitOfWork.transaction(() =>
      this.entries.close(closeEntryInput(active, endedAt, this.timeZone, 'manual')),
    );
  }
}

export class MonitorActiveTimer {
  private previousSample: { readonly wallMs: number; readonly monotonicMs: number } | null = null;

  public constructor(
    private readonly workers: WorkerRepository,
    private readonly entries: TimeEntryRepository,
    private readonly settings: SettingsRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock,
    private readonly timeZone: TimeZoneProvider,
  ) {}

  public check(): 'inactive' | 'active' | 'auto_stopped' | 'clock_changed' {
    const now = this.clock.now();
    const monotonicMs = this.clock.monotonicMilliseconds();
    const worker = this.workers.getLocal();
    const active = worker ? this.entries.getActive(worker.id) : null;
    if (!active) {
      this.previousSample = { wallMs: now.getTime(), monotonicMs };
      return 'inactive';
    }

    const settings = this.settings.get();
    const startedAtMs = new Date(active.startedAt).getTime();
    if (
      settings.autoStopEnabled &&
      shouldAutoStop({
        startedAtMs,
        nowMs: now.getTime(),
        maxDurationSeconds: settings.autoStopSeconds,
      })
    ) {
      const stopAt = new Date(autoStopAt(startedAtMs, settings.autoStopSeconds));
      this.unitOfWork.transaction(() =>
        this.entries.close(closeEntryInput(active, stopAt, this.timeZone, 'auto_stop')),
      );
      this.previousSample = { wallMs: now.getTime(), monotonicMs };
      return 'auto_stopped';
    }

    if (this.previousSample) {
      const wallElapsedMs = now.getTime() - this.previousSample.wallMs;
      const monotonicElapsedMs = monotonicMs - this.previousSample.monotonicMs;
      const driftMs = wallElapsedMs - monotonicElapsedMs;
      if (Math.abs(driftMs) > 5_000 && this.previousSample.wallMs > startedAtMs) {
        const trustedEnd = new Date(this.previousSample.wallMs);
        this.unitOfWork.transaction(() =>
          this.entries.close(closeEntryInput(active, trustedEnd, this.timeZone, 'clock_change')),
        );
        this.previousSample = { wallMs: now.getTime(), monotonicMs };
        return 'clock_changed';
      }
    }

    this.previousSample = { wallMs: now.getTime(), monotonicMs };
    return 'active';
  }
}

function offsetAt(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const wallClockUtc = Date.UTC(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day),
    Number(values.hour),
    Number(values.minute),
    Number(values.second),
  );
  return Math.round((wallClockUtc - Math.floor(date.getTime() / 1000) * 1000) / 60_000);
}

function validateEntryTimes(input: {
  startedAt: string;
  endedAt: string;
  now: Date;
  maxDurationSeconds: number;
}): { started: Date; ended: Date } {
  const started = new Date(input.startedAt);
  const ended = new Date(input.endedAt);
  validateManualEntryInterval({
    startedAtMs: started.getTime(),
    endedAtMs: ended.getTime(),
    nowMs: input.now.getTime(),
    maxDurationSeconds: input.maxDurationSeconds,
  });
  return { started, ended };
}

export class CreateManualTimeEntry {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly clients: ClientRepository,
    private readonly projects: ProjectRepository,
    private readonly billingTerms: BillingTermRepository,
    private readonly entries: TimeEntryRepository,
    private readonly settings: SettingsRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock,
    private readonly timeZone: TimeZoneProvider,
    private readonly ids: IdGenerator,
  ) {}

  public execute(rawInput: ManualTimeEntryInput): TimeEntry {
    const input = manualTimeEntrySchema.parse(rawInput);
    const worker = this.workers.getLocal();
    if (!worker) throw new Error('Complete onboarding before adding time entries.');
    if (this.entries.getActive(worker.id))
      throw new Error('Stop the current timer before adding time.');
    const project = this.projects.getById(input.projectId);
    if (!project || project.archivedAt !== null) throw new Error('Choose an active project.');
    if (project.status === 'completed')
      throw new Error('Reopen the completed project before tracking time.');
    const client = this.clients.getById(project.clientId);
    if (!client || client.archivedAt !== null)
      throw new Error('The project client is archived or unavailable.');
    const settings = this.settings.get();
    const now = this.clock.now();
    const { started, ended } = validateEntryTimes({
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      now,
      maxDurationSeconds: settings.autoStopSeconds,
    });
    if (this.entries.hasOverlap(worker.id, started.toISOString(), ended.toISOString()))
      throw new Error('Time entry overlaps an existing entry.');

    const startedAt = started.toISOString();
    const endedAt = ended.toISOString();
    const effectiveTerm = resolveEntryBillingTerm({
      client: this.billingTerms.findEffectiveForClient(client.id, startedAt),
      project: this.billingTerms.findEffectiveForProject(project.id, startedAt),
      task: null,
    });
    const billingModel = effectiveTerm?.billingModel ?? 'none';
    const calculated = calculateClosedTimeEntry({
      startedAtMs: started.getTime(),
      endedAtMs: ended.getTime(),
      workType: resolveWorkType({ client: client.workType, project: project.workTypeOverride }),
      billingModel,
      hourlyRateMinor: billingModel === 'hourly' ? (effectiveTerm?.hourlyRateMinor ?? null) : null,
      currencyCode: billingModel === 'none' ? null : (effectiveTerm?.currencyCode ?? null),
      roundingMode: settings.roundingMode,
      roundingIncrementMinutes: settings.roundingIncrementMinutes,
    });
    const zone = this.timeZone.current().timeZone;
    const createdAt = now.toISOString();
    const entry: TimeEntry = {
      id: this.ids.generate(),
      workerId: worker.id,
      clientId: client.id,
      projectId: project.id,
      taskId: null,
      startedAt,
      endedAt,
      startedTimezone: zone,
      startedUtcOffsetMinutes: offsetAt(started, zone),
      endedTimezone: zone,
      endedUtcOffsetMinutes: offsetAt(ended, zone),
      note: input.note,
      source: 'manual',
      stopReason: 'manual',
      workTypeSnapshot: resolveWorkType({
        client: client.workType,
        project: project.workTypeOverride,
      }),
      billingModelSnapshot: billingModel,
      billingTermIdSnapshot: effectiveTerm?.id ?? null,
      hourlyRateMinorSnapshot:
        billingModel === 'hourly' ? (effectiveTerm?.hourlyRateMinor ?? null) : null,
      currencyCodeSnapshot: billingModel === 'none' ? null : (effectiveTerm?.currencyCode ?? null),
      roundingModeSnapshot: settings.roundingMode,
      roundingIncrementMinutesSnapshot: settings.roundingIncrementMinutes,
      ...calculated,
      createdAt,
      updatedAt: createdAt,
    };
    return this.unitOfWork.transaction(() => {
      this.entries.create(entry);
      if (project.status === 'not_started') this.projects.markInProgress(project.id, createdAt);
      return entry;
    });
  }
}

export class EditTimeEntry {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly entries: TimeEntryRepository,
    private readonly settings: SettingsRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock,
    private readonly timeZone: TimeZoneProvider,
  ) {}

  public execute(rawInput: EditTimeEntryInput): void {
    const input = editTimeEntrySchema.parse(rawInput);
    const worker = this.workers.getLocal();
    if (!worker) throw new Error('Complete onboarding before editing time entries.');
    const existing = this.entries.getById(worker.id, input.id);
    if (!existing || !existing.endedAt) throw new Error('Choose a completed time entry to edit.');
    const now = this.clock.now();
    const settings = this.settings.get();
    const { started, ended } = validateEntryTimes({
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      now,
      maxDurationSeconds: settings.autoStopSeconds,
    });
    if (this.entries.hasOverlap(worker.id, started.toISOString(), ended.toISOString(), existing.id))
      throw new Error('Time entry overlaps an existing entry.');
    const calculated = calculateClosedTimeEntry({
      startedAtMs: started.getTime(),
      endedAtMs: ended.getTime(),
      workType: existing.workTypeSnapshot,
      billingModel: existing.billingModelSnapshot,
      hourlyRateMinor: existing.hourlyRateMinorSnapshot,
      currencyCode: existing.currencyCodeSnapshot,
      roundingMode: existing.roundingModeSnapshot,
      roundingIncrementMinutes: existing.roundingIncrementMinutesSnapshot,
    });
    const zone = this.timeZone.current().timeZone;
    this.unitOfWork.transaction(() =>
      this.entries.updateClosed({
        id: existing.id,
        startedAt: started.toISOString(),
        endedAt: ended.toISOString(),
        startedTimezone: zone,
        startedUtcOffsetMinutes: offsetAt(started, zone),
        endedTimezone: zone,
        endedUtcOffsetMinutes: offsetAt(ended, zone),
        note: input.note,
        ...calculated,
        updatedAt: now.toISOString(),
      }),
    );
  }
}
