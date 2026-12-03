import { z } from 'zod';
import {
  calculateClosedTimeEntry,
  autoStopAt,
  assertEntityStatusTransition,
  resolveEntryBillingTerm,
  resolveWorkType,
  shouldAutoStop,
  validateManualEntryInterval,
} from '@obt/domain';
import type {
  BillingTerm,
  BillingTermRepository,
  BillingTargetKind,
  CloseTimeEntryInput,
  Client,
  ClientRepository,
  Favorite,
  FavoriteRepository,
  Clock,
  IdGenerator,
  Project,
  ProjectRepository,
  SettingsRepository,
  TimeEntry,
  TimeEntryListItem,
  TimeEntryRepository,
  TimeZoneProvider,
  Task,
  TaskRepository,
  WorkActual,
  ReportPeriod,
  TimeReport,
  UnitOfWork,
  WorkerRepository,
} from '@obt/contracts';
import type { BillingTermView } from '@obt/domain';

const createClientSchema = z.object({
  name: z.string().trim().min(1).max(180),
  description: z.string().trim().max(2_000).default(''),
});

const createProjectSchema = z.object({
  clientId: z.string().uuid(),
  name: z.string().trim().min(1).max(180),
  description: z.string().trim().max(2_000).default(''),
});
const createTaskSchema = z.object({
  projectId: z.string().uuid(),
  name: z.string().trim().min(1).max(180),
  description: z.string().trim().max(2_000).default(''),
});
const entityEditSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(180),
  description: z.string().trim().max(2_000).default(''),
});
const clientEditSchema = entityEditSchema.extend({
  workType: z.enum(['billable', 'non_billable', 'learning']),
});
const planningEditSchema = entityEditSchema
  .extend({
    estimatedSeconds: z.number().int().positive().nullable().default(null),
    budgetAmountMinor: z.number().int().nonnegative().nullable().default(null),
    budgetCurrencyCode: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullable()
      .default(null),
    workTypeOverride: z.enum(['billable', 'non_billable', 'learning']).nullable().default(null),
  })
  .refine((input) => (input.budgetAmountMinor === null) === (input.budgetCurrencyCode === null), {
    message: 'Budget amount and currency must be set or cleared together.',
    path: ['budgetCurrencyCode'],
  });
const entityStatusSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(['not_started', 'in_progress', 'completed']),
});
const entityArchiveSchema = z.object({ id: z.string().uuid() });

const startTimerSchema = z.object({
  projectId: z.string().uuid(),
  taskId: z.string().uuid().nullable().default(null),
  note: z.string().trim().max(2_000).default(''),
});
const manualTimeEntrySchema = z.object({
  projectId: z.string().uuid(),
  taskId: z.string().uuid().nullable().default(null),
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
const deleteTimeEntrySchema = z.object({ id: z.string().uuid() });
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
export type CreateTaskInput = z.input<typeof createTaskSchema>;
export type EditEntityInput = z.input<typeof entityEditSchema>;
export type EditClientInput = z.input<typeof clientEditSchema>;
export type PlanningEditInput = z.input<typeof planningEditSchema>;
export type SetEntityStatusInput = z.input<typeof entityStatusSchema>;
export type EntityArchiveInput = z.input<typeof entityArchiveSchema>;
export type StartTimerInput = z.input<typeof startTimerSchema>;
export type ManualTimeEntryInput = z.input<typeof manualTimeEntrySchema>;
export type EditTimeEntryInput = z.input<typeof editTimeEntrySchema>;
export type DeleteTimeEntryInput = z.input<typeof deleteTimeEntrySchema>;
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
  readonly tasks: Task[];
  readonly favorites: Favorite[];
  readonly recentEntries: TimeEntryListItem[];
  readonly workActuals: WorkActual[];
  readonly billingTerms: BillingTerm[];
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
    private readonly tasks: TaskRepository,
    private readonly favorites: FavoriteRepository,
    private readonly billingTerms: BillingTermRepository,
    private readonly entries: TimeEntryRepository,
    private readonly clock: Clock,
  ) {}

  public execute(): TrackerState {
    const worker = this.workers.getLocal();
    if (!worker) throw new Error('Complete onboarding before using the tracker.');
    const todayEntries = this.entries.listSince(worker.id, localStartOfDay(this.clock.now()));
    return {
      clients: this.clients.listAll(),
      projects: this.projects.listAll(),
      tasks: this.tasks.listAll(),
      favorites: this.favorites.listForWorker(worker.id),
      recentEntries: this.entries.listRecent(worker.id, 30),
      workActuals: this.entries.listWorkActuals(worker.id),
      billingTerms: this.billingTerms.listAll(),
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

const reportInputSchema = z.object({
  period: z.enum(['day', 'week', 'month']),
  referenceDate: localDateSchema,
  clientId: z.string().uuid().nullable().default(null),
});
export type GetTimeReportInput = z.input<typeof reportInputSchema>;

function periodDates(period: ReportPeriod, referenceDate: string): { start: string; end: string } {
  const [year, month, day] = referenceDate.split('-').map(Number);
  const reference = new Date(Date.UTC(year!, month! - 1, day!));
  if (period === 'day') return { start: referenceDate, end: addCalendarDays(referenceDate, 1) };
  if (period === 'week') {
    const daysFromMonday = (reference.getUTCDay() + 6) % 7;
    const start = addCalendarDays(referenceDate, -daysFromMonday);
    return { start, end: addCalendarDays(start, 7) };
  }
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  const end =
    month === 12 ? `${year! + 1}-01-01` : `${year}-${String(month! + 1).padStart(2, '0')}-01`;
  return { start, end };
}

export class GetTimeReport {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly clients: ClientRepository,
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly entries: TimeEntryRepository,
    private readonly billingTerms: BillingTermRepository,
    private readonly timeZone: TimeZoneProvider,
  ) {}

  public execute(rawInput: GetTimeReportInput): TimeReport {
    const input = reportInputSchema.parse(rawInput);
    const worker = this.workers.getLocal();
    if (!worker) throw new Error('Complete onboarding before viewing reports.');
    if (input.clientId && !this.clients.getById(input.clientId))
      throw new Error('Choose a valid client for the report.');

    const { start, end } = periodDates(input.period, input.referenceDate);
    const zone = this.timeZone.current().timeZone;
    const startInclusive = instantForLocalMidnight(start, zone).toISOString();
    const endExclusive = instantForLocalMidnight(end, zone).toISOString();
    const entries = this.entries
      .listStartedBetween(worker.id, startInclusive, endExclusive)
      .filter((entry) => input.clientId === null || entry.clientId === input.clientId);

    const hourlyByCurrency = new Map<string, number>();
    const latestProjectTerms = new Map<string, { at: string; term: BillingTerm | null }>();
    const latestTaskTerms = new Map<string, { at: string; term: BillingTerm | null }>();
    let trackedSeconds = 0;
    let roundedSeconds = 0;
    let billableSeconds = 0;
    let nonBillableSeconds = 0;
    let learningSeconds = 0;

    for (const entry of entries) {
      const rawSeconds = entry.rawDurationSeconds ?? 0;
      trackedSeconds += rawSeconds;
      roundedSeconds += entry.roundedDurationSeconds ?? 0;
      if (entry.workTypeSnapshot === 'billable') billableSeconds += rawSeconds;
      if (entry.workTypeSnapshot === 'non_billable') nonBillableSeconds += rawSeconds;
      if (entry.workTypeSnapshot === 'learning') learningSeconds += rawSeconds;
      if (entry.billingModelSnapshot === 'hourly' && entry.currencyCodeSnapshot) {
        hourlyByCurrency.set(
          entry.currencyCodeSnapshot,
          (hourlyByCurrency.get(entry.currencyCodeSnapshot) ?? 0) +
            (entry.calculatedAmountMinor ?? 0),
        );
      }

      const projectTerm = this.billingTerms.findEffectiveForProject(
        entry.projectId,
        entry.startedAt,
      );
      const previousProject = latestProjectTerms.get(entry.projectId);
      if (!previousProject || entry.startedAt > previousProject.at)
        latestProjectTerms.set(entry.projectId, { at: entry.startedAt, term: projectTerm });
      if (entry.taskId) {
        const taskTerm = this.billingTerms.findEffectiveForTask(entry.taskId, entry.startedAt);
        const previousTask = latestTaskTerms.get(entry.taskId);
        if (!previousTask || entry.startedAt > previousTask.at)
          latestTaskTerms.set(entry.taskId, { at: entry.startedAt, term: taskTerm });
      }
    }

    const fixedContracts: TimeReport['fixedContracts'] = [];
    for (const [projectId, latest] of latestProjectTerms) {
      const term = latest.term;
      if (
        !term ||
        term.billingModel !== 'fixed' ||
        term.fixedAmountMinor === null ||
        !term.currencyCode
      )
        continue;
      const project = this.projects.getById(projectId);
      const client = project ? this.clients.getById(project.clientId) : null;
      if (!project || !client) continue;
      fixedContracts.push({
        termId: term.id,
        targetType: 'project',
        targetName: `${client.name} · ${project.name}`,
        currencyCode: term.currencyCode,
        amountMinor: term.fixedAmountMinor,
        effectiveFrom: term.effectiveFrom,
      });
    }
    for (const [taskId, latest] of latestTaskTerms) {
      const term = latest.term;
      if (
        !term ||
        term.billingModel !== 'fixed' ||
        term.fixedAmountMinor === null ||
        !term.currencyCode
      )
        continue;
      const task = this.tasks.getById(taskId);
      const project = task ? this.projects.getById(task.projectId) : null;
      const client = project ? this.clients.getById(project.clientId) : null;
      if (!task || !project || !client) continue;
      fixedContracts.push({
        termId: term.id,
        targetType: 'task',
        targetName: `${client.name} · ${project.name} · ${task.name}`,
        currencyCode: term.currencyCode,
        amountMinor: term.fixedAmountMinor,
        effectiveFrom: term.effectiveFrom,
      });
    }

    return {
      period: input.period,
      startDate: start,
      endDate: addCalendarDays(end, -1),
      clientId: input.clientId,
      entries,
      totals: {
        trackedSeconds,
        roundedSeconds,
        billableSeconds,
        nonBillableSeconds,
        learningSeconds,
      },
      hourlyAmounts: [...hourlyByCurrency].map(([currencyCode, amountMinor]) => ({
        currencyCode,
        amountMinor,
      })),
      fixedContracts: fixedContracts.sort((left, right) =>
        left.targetName.localeCompare(right.targetName),
      ),
    };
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
      estimatedSeconds: null,
      budgetAmountMinor: null,
      budgetCurrencyCode: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      archivedAt: null,
    };
    this.projects.create(project);
    return project;
  }
}

export class CreateTask {
  public constructor(
    private readonly clients: ClientRepository,
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  public execute(rawInput: CreateTaskInput): Task {
    const input = createTaskSchema.parse(rawInput);
    const project = this.projects.getById(input.projectId);
    if (!project || project.archivedAt !== null) throw new Error('Choose an active project.');
    if (project.status === 'completed')
      throw new Error('Reopen the completed project before adding tasks.');
    const client = this.clients.getById(project.clientId);
    if (!client || client.archivedAt !== null)
      throw new Error('Restore the project client before adding tasks.');
    const now = this.clock.now().toISOString();
    const task: Task = {
      id: this.ids.generate(),
      projectId: project.id,
      name: input.name,
      description: input.description,
      status: 'not_started',
      colorHex: null,
      workTypeOverride: null,
      estimatedSeconds: null,
      budgetAmountMinor: null,
      budgetCurrencyCode: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      archivedAt: null,
    };
    this.tasks.create(task);
    return task;
  }
}

export class UpdateClient {
  public constructor(
    private readonly clients: ClientRepository,
    private readonly clock: Clock,
  ) {}

  public execute(rawInput: EditClientInput): void {
    const input = clientEditSchema.parse(rawInput);
    const client = this.clients.getById(input.id);
    if (!client) throw new Error('Choose a client to edit.');
    this.clients.update({
      ...client,
      name: input.name,
      description: input.description,
      workType: input.workType,
      updatedAt: this.clock.now().toISOString(),
    });
  }
}

export class UpdateProject {
  public constructor(
    private readonly projects: ProjectRepository,
    private readonly clock: Clock,
  ) {}

  public execute(rawInput: PlanningEditInput): void {
    const input = planningEditSchema.parse(rawInput);
    const project = this.projects.getById(input.id);
    if (!project) throw new Error('Choose a project to edit.');
    this.projects.update({
      ...project,
      name: input.name,
      description: input.description,
      estimatedSeconds: input.estimatedSeconds,
      budgetAmountMinor: input.budgetAmountMinor,
      budgetCurrencyCode: input.budgetCurrencyCode,
      workTypeOverride: input.workTypeOverride,
      updatedAt: this.clock.now().toISOString(),
    });
  }
}

export class UpdateTask {
  public constructor(
    private readonly tasks: TaskRepository,
    private readonly clock: Clock,
  ) {}

  public execute(rawInput: PlanningEditInput): void {
    const input = planningEditSchema.parse(rawInput);
    const task = this.tasks.getById(input.id);
    if (!task) throw new Error('Choose a task to edit.');
    this.tasks.update({
      ...task,
      name: input.name,
      description: input.description,
      estimatedSeconds: input.estimatedSeconds,
      budgetAmountMinor: input.budgetAmountMinor,
      budgetCurrencyCode: input.budgetCurrencyCode,
      workTypeOverride: input.workTypeOverride,
      updatedAt: this.clock.now().toISOString(),
    });
  }
}

export class SetProjectStatus {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly projects: ProjectRepository,
    private readonly entries: TimeEntryRepository,
    private readonly clock: Clock,
  ) {}

  public execute(rawInput: SetEntityStatusInput): void {
    const input = entityStatusSchema.parse(rawInput);
    const project = this.projects.getById(input.id);
    if (!project || project.archivedAt !== null) throw new Error('Choose an active project.');
    assertEntityStatusTransition(project.status, input.status);
    if (input.status === 'completed') {
      const worker = this.workers.getLocal();
      const active = worker ? this.entries.getActive(worker.id) : null;
      if (active?.projectId === project.id)
        throw new Error('Stop the active timer before completing this project.');
    }
    const now = this.clock.now().toISOString();
    this.projects.setStatus(
      project.id,
      input.status,
      input.status === 'completed' ? now : null,
      now,
    );
  }
}

export class SetTaskStatus {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly clients: ClientRepository,
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly entries: TimeEntryRepository,
    private readonly clock: Clock,
  ) {}

  public execute(rawInput: SetEntityStatusInput): void {
    const input = entityStatusSchema.parse(rawInput);
    const task = this.tasks.getById(input.id);
    if (!task || task.archivedAt !== null) throw new Error('Choose an active task.');
    const project = this.projects.getById(task.projectId);
    const client = project ? this.clients.getById(project.clientId) : null;
    if (
      !project ||
      project.archivedAt !== null ||
      project.status === 'completed' ||
      !client ||
      client.archivedAt !== null
    )
      throw new Error('Restore the task project and client before changing task status.');
    assertEntityStatusTransition(task.status, input.status);
    if (input.status === 'completed') {
      const worker = this.workers.getLocal();
      const active = worker ? this.entries.getActive(worker.id) : null;
      if (active?.taskId === task.id)
        throw new Error('Stop the active timer before completing this task.');
    }
    const now = this.clock.now().toISOString();
    this.tasks.setStatus(task.id, input.status, input.status === 'completed' ? now : null, now);
  }
}

export class SetClientArchived {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly clients: ClientRepository,
    private readonly entries: TimeEntryRepository,
    private readonly clock: Clock,
  ) {}

  public execute(rawInput: EntityArchiveInput): void {
    const input = entityArchiveSchema.parse(rawInput);
    const client = this.clients.getById(input.id);
    if (!client) throw new Error('Choose a client to archive.');
    if (client.archivedAt !== null) return;
    const worker = this.workers.getLocal();
    if (worker && this.entries.getActive(worker.id)?.clientId === client.id)
      throw new Error('Stop the active timer before archiving this client.');
    const now = this.clock.now().toISOString();
    this.clients.setArchivedAt(client.id, now, now);
  }
}

export class RestoreClient {
  public constructor(
    private readonly clients: ClientRepository,
    private readonly clock: Clock,
  ) {}
  public execute(rawInput: EntityArchiveInput): void {
    const input = entityArchiveSchema.parse(rawInput);
    const client = this.clients.getById(input.id);
    if (!client) throw new Error('Choose a client to restore.');
    if (client.archivedAt === null) return;
    this.clients.setArchivedAt(client.id, null, this.clock.now().toISOString());
  }
}

export class SetProjectArchived {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly projects: ProjectRepository,
    private readonly entries: TimeEntryRepository,
    private readonly clock: Clock,
  ) {}
  public execute(rawInput: EntityArchiveInput): void {
    const input = entityArchiveSchema.parse(rawInput);
    const project = this.projects.getById(input.id);
    if (!project) throw new Error('Choose a project to archive.');
    if (project.archivedAt !== null) return;
    const worker = this.workers.getLocal();
    if (worker && this.entries.getActive(worker.id)?.projectId === project.id)
      throw new Error('Stop the active timer before archiving this project.');
    const now = this.clock.now().toISOString();
    this.projects.setArchivedAt(project.id, now, now);
  }
}

export class RestoreProject {
  public constructor(
    private readonly clients: ClientRepository,
    private readonly projects: ProjectRepository,
    private readonly clock: Clock,
  ) {}
  public execute(rawInput: EntityArchiveInput): void {
    const input = entityArchiveSchema.parse(rawInput);
    const project = this.projects.getById(input.id);
    if (!project) throw new Error('Choose a project to restore.');
    const client = this.clients.getById(project.clientId);
    if (!client || client.archivedAt !== null) throw new Error('Restore the project client first.');
    const now = this.clock.now().toISOString();
    this.projects.setArchivedAt(project.id, null, now);
  }
}

export class SetTaskArchived {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly tasks: TaskRepository,
    private readonly entries: TimeEntryRepository,
    private readonly clock: Clock,
  ) {}
  public execute(rawInput: EntityArchiveInput): void {
    const input = entityArchiveSchema.parse(rawInput);
    const task = this.tasks.getById(input.id);
    if (!task) throw new Error('Choose a task to archive.');
    if (task.archivedAt !== null) return;
    const worker = this.workers.getLocal();
    if (worker && this.entries.getActive(worker.id)?.taskId === task.id)
      throw new Error('Stop the active timer before archiving this task.');
    const now = this.clock.now().toISOString();
    this.tasks.setArchivedAt(task.id, now, now);
  }
}

export class RestoreTask {
  public constructor(
    private readonly clients: ClientRepository,
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly clock: Clock,
  ) {}
  public execute(rawInput: EntityArchiveInput): void {
    const input = entityArchiveSchema.parse(rawInput);
    const task = this.tasks.getById(input.id);
    if (!task) throw new Error('Choose a task to restore.');
    const project = this.projects.getById(task.projectId);
    const client = project ? this.clients.getById(project.clientId) : null;
    if (!project || project.archivedAt !== null || !client || client.archivedAt !== null)
      throw new Error('Restore the task project and client first.');
    this.tasks.setArchivedAt(task.id, null, this.clock.now().toISOString());
  }
}

const toggleFavoriteSchema = z.object({
  kind: z.enum(['client', 'project', 'task']),
  entityId: z.string().uuid(),
});
export type ToggleFavoriteInput = z.input<typeof toggleFavoriteSchema>;

export class ToggleFavorite {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly clients: ClientRepository,
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly favorites: FavoriteRepository,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  public execute(rawInput: ToggleFavoriteInput): void {
    const input = toggleFavoriteSchema.parse(rawInput);
    const worker = this.workers.getLocal();
    if (!worker) throw new Error('Complete onboarding before managing favorites.');
    const exists =
      input.kind === 'client'
        ? this.clients.getById(input.entityId)
        : input.kind === 'project'
          ? this.projects.getById(input.entityId)
          : this.tasks.getById(input.entityId);
    if (!exists) throw new Error('Choose an existing item to favorite.');
    const current = this.favorites
      .listForWorker(worker.id)
      .find((favorite) => favorite.kind === input.kind && favorite.entityId === input.entityId);
    if (current) {
      this.favorites.delete(worker.id, input.kind, input.entityId);
      return;
    }
    this.favorites.create(worker.id, {
      id: this.ids.generate(),
      kind: input.kind,
      entityId: input.entityId,
      createdAt: this.clock.now().toISOString(),
    });
  }
}

const billingTermSchema = z
  .object({
    kind: z.enum(['client', 'project', 'task']),
    entityId: z.string().uuid(),
    billingModel: z.enum(['inherit', 'none', 'hourly', 'fixed']),
    hourlyRateMinor: z.number().int().nonnegative().nullable().default(null),
    fixedAmountMinor: z.number().int().nonnegative().nullable().default(null),
    currencyCode: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullable()
      .default(null),
    effectiveFrom: z.string().datetime({ offset: true }),
  })
  .refine(
    (input) => {
      if (input.billingModel === 'inherit' || input.billingModel === 'none')
        return (
          input.hourlyRateMinor === null &&
          input.fixedAmountMinor === null &&
          input.currencyCode === null
        );
      if (input.billingModel === 'hourly')
        return (
          input.hourlyRateMinor !== null &&
          input.fixedAmountMinor === null &&
          input.currencyCode !== null
        );
      return (
        input.hourlyRateMinor === null &&
        input.fixedAmountMinor !== null &&
        input.currencyCode !== null
      );
    },
    { message: 'Billing values must match the selected model.' },
  );
export type SetBillingTermInput = z.input<typeof billingTermSchema>;

export class SetBillingTerm {
  public constructor(
    private readonly clients: ClientRepository,
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly billingTerms: BillingTermRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  public execute(rawInput: SetBillingTermInput): void {
    const input = billingTermSchema.parse(rawInput);
    if (
      input.kind === 'client' &&
      (input.billingModel === 'fixed' || input.billingModel === 'inherit')
    )
      throw new Error('Clients support none or hourly billing, not fixed or inherited billing.');
    if (
      input.kind !== 'client' &&
      input.billingModel === 'inherit' &&
      (input.hourlyRateMinor !== null ||
        input.fixedAmountMinor !== null ||
        input.currencyCode !== null)
    )
      throw new Error('Inherited billing cannot include its own amount or currency.');

    if (input.kind === 'client') {
      const client = this.clients.getById(input.entityId);
      if (!client || client.archivedAt !== null) throw new Error('Choose an active client.');
    } else if (input.kind === 'project') {
      const project = this.projects.getById(input.entityId);
      const client = project ? this.clients.getById(project.clientId) : null;
      if (!project || project.archivedAt !== null || !client || client.archivedAt !== null)
        throw new Error('Choose a project under an active client.');
    } else {
      const task = this.tasks.getById(input.entityId);
      const project = task ? this.projects.getById(task.projectId) : null;
      const client = project ? this.clients.getById(project.clientId) : null;
      if (
        !task ||
        task.archivedAt !== null ||
        !project ||
        project.archivedAt !== null ||
        !client ||
        client.archivedAt !== null
      )
        throw new Error('Choose a task under an active project and client.');
    }

    const effectiveFrom = new Date(input.effectiveFrom).toISOString();
    if (new Date(effectiveFrom).getTime() < this.clock.now().getTime())
      throw new Error('Billing changes cannot be backdated.');
    const targetMatches = (term: BillingTerm) =>
      input.kind === 'client'
        ? term.clientId === input.entityId
        : input.kind === 'project'
          ? term.projectId === input.entityId
          : term.taskId === input.entityId;
    const terms = this.billingTerms.listAll().filter(targetMatches);
    const openTerm = terms.find((term) => term.effectiveTo === null);
    if (openTerm && new Date(effectiveFrom).getTime() <= new Date(openTerm.effectiveFrom).getTime())
      throw new Error('Choose an effective date after the current term begins.');
    const newest = terms[0];
    if (
      !openTerm &&
      newest &&
      new Date(effectiveFrom).getTime() <= new Date(newest.effectiveFrom).getTime()
    )
      throw new Error('Choose an effective date after the most recent billing term begins.');

    const now = this.clock.now().toISOString();
    this.unitOfWork.transaction(() => {
      if (openTerm) this.billingTerms.closeOpenTerm(openTerm.id, effectiveFrom);
      if (input.billingModel === 'inherit') return;
      this.billingTerms.create({
        id: this.ids.generate(),
        clientId: input.kind === 'client' ? input.entityId : null,
        projectId: input.kind === 'project' ? input.entityId : null,
        taskId: input.kind === 'task' ? input.entityId : null,
        billingModel: input.billingModel,
        hourlyRateMinor: input.billingModel === 'hourly' ? input.hourlyRateMinor : null,
        fixedAmountMinor: input.billingModel === 'fixed' ? input.fixedAmountMinor : null,
        currencyCode: input.billingModel === 'none' ? null : input.currencyCode,
        effectiveFrom,
        effectiveTo: null,
        createdAt: now,
      });
    });
  }
}

const billingPreviewSchema = z.object({
  clientId: z.string().uuid(),
  projectId: z.string().uuid().nullable().default(null),
  taskId: z.string().uuid().nullable().default(null),
  at: z.string().datetime({ offset: true }),
});
export type BillingPreviewInput = z.input<typeof billingPreviewSchema>;
export interface BillingPreview {
  readonly workType: Client['workType'];
  readonly workTypeSource: BillingTargetKind;
  readonly billingTerm: BillingTermView | null;
  readonly billingSource: BillingTargetKind | 'none';
}

export class PreviewBilling {
  public constructor(
    private readonly clients: ClientRepository,
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly billingTerms: BillingTermRepository,
  ) {}

  public execute(rawInput: BillingPreviewInput): BillingPreview {
    const input = billingPreviewSchema.parse(rawInput);
    const client = this.clients.getById(input.clientId);
    if (!client) throw new Error('Choose a client for the billing preview.');
    const project = input.projectId ? this.projects.getById(input.projectId) : null;
    if (input.projectId && (!project || project.clientId !== client.id))
      throw new Error('The selected project does not belong to this client.');
    const task = input.taskId ? this.tasks.getById(input.taskId) : null;
    if (input.taskId && (!task || !project || task.projectId !== project.id))
      throw new Error('The selected task does not belong to this project.');
    const at = new Date(input.at).toISOString();
    const clientTerm = this.billingTerms.findEffectiveForClient(client.id, at);
    const projectTerm = project ? this.billingTerms.findEffectiveForProject(project.id, at) : null;
    const taskTerm = task ? this.billingTerms.findEffectiveForTask(task.id, at) : null;
    const billingTerm = resolveEntryBillingTerm({
      client: clientTerm,
      project: projectTerm,
      task: taskTerm,
    });
    return {
      workType: resolveWorkType({
        client: client.workType,
        project: project?.workTypeOverride ?? null,
        task: task?.workTypeOverride ?? null,
      }),
      workTypeSource: task?.workTypeOverride
        ? 'task'
        : project?.workTypeOverride
          ? 'project'
          : 'client',
      billingTerm,
      billingSource: taskTerm ? 'task' : projectTerm ? 'project' : clientTerm ? 'client' : 'none',
    };
  }
}

export class StartTimer {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly clients: ClientRepository,
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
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
    options: { readonly switchCurrent?: boolean; readonly closeCurrentAt?: Date } = {},
  ): TimeEntry {
    const input = startTimerSchema.parse(rawInput);
    const worker = this.workers.getLocal();
    if (!worker) throw new Error('Complete onboarding before starting a timer.');
    const active = this.entries.getActive(worker.id);
    if (active && !options.switchCurrent)
      throw new Error('Stop the current timer before starting another.');
    if (options.closeCurrentAt && !active) throw new Error('There is no active timer to split.');
    const project = this.projects.getById(input.projectId);
    if (!project || project.archivedAt !== null) throw new Error('Choose an active project.');
    if (project.status === 'completed')
      throw new Error('Reopen the completed project before tracking time.');
    const client = this.clients.getById(project.clientId);
    if (!client || client.archivedAt !== null)
      throw new Error('The project client is archived or unavailable.');
    const task = input.taskId ? this.tasks.getById(input.taskId) : null;
    if (input.taskId && (!task || task.projectId !== project.id || task.archivedAt !== null))
      throw new Error('Choose an active task belonging to the selected project.');
    if (task?.status === 'completed')
      throw new Error('Reopen the completed task before tracking time.');

    const nowDate = this.clock.now();
    const now = nowDate.toISOString();
    if (options.closeCurrentAt) {
      if (
        options.closeCurrentAt.getTime() <= new Date(active!.startedAt).getTime() ||
        options.closeCurrentAt.getTime() > nowDate.getTime()
      )
        throw new Error('The idle boundary must fall within the active timer.');
    }
    const zone = this.timeZone.current();
    const settings = this.settings.get();
    const clientTerm = this.billingTerms.findEffectiveForClient(client.id, now);
    const projectTerm = this.billingTerms.findEffectiveForProject(project.id, now);
    const taskTerm = task ? this.billingTerms.findEffectiveForTask(task.id, now) : null;
    const effectiveTerm = resolveEntryBillingTerm({
      client: clientTerm,
      project: projectTerm,
      task: taskTerm,
    });
    const billingModel = effectiveTerm?.billingModel ?? 'none';
    const entry: TimeEntry = {
      id: this.ids.generate(),
      workerId: worker.id,
      clientId: client.id,
      projectId: project.id,
      taskId: task?.id ?? null,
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
        task: task?.workTypeOverride ?? null,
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
      if (active) {
        this.entries.close(
          closeEntryInput(
            active,
            options.closeCurrentAt ?? nowDate,
            this.timeZone,
            options.closeCurrentAt ? 'idle_split' : 'switch_task',
          ),
        );
      }
      this.entries.create(entry);
      if (project.status === 'not_started') this.projects.markInProgress(project.id, now);
      if (task?.status === 'not_started') this.tasks.markInProgress(task.id, now);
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

const stopTimerAtSchema = z.object({
  activeEntryId: z.string().uuid(),
  endedAt: z.string().datetime({ offset: true }),
});
export type StopTimerAtInput = z.input<typeof stopTimerAtSchema>;

export class StopTimerAt {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly entries: TimeEntryRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock,
    private readonly timeZone: TimeZoneProvider,
  ) {}

  public execute(rawInput: StopTimerAtInput): void {
    const input = stopTimerAtSchema.parse(rawInput);
    const worker = this.workers.getLocal();
    if (!worker) throw new Error('Complete onboarding before resolving idle time.');
    const active = this.entries.getActive(worker.id);
    if (!active || active.id !== input.activeEntryId)
      throw new Error('The timer changed before idle time could be resolved.');
    const endedAt = new Date(input.endedAt);
    const now = this.clock.now();
    if (endedAt.getTime() <= new Date(active.startedAt).getTime())
      throw new Error('Idle time must end after the active timer started.');
    if (endedAt.getTime() > now.getTime()) throw new Error('Idle time cannot end in the future.');
    this.unitOfWork.transaction(() =>
      this.entries.close(closeEntryInput(active, endedAt, this.timeZone, 'idle_split')),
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

  public check(
    options: { readonly suppressClockDrift?: boolean } = {},
  ): 'inactive' | 'active' | 'auto_stopped' | 'clock_changed' {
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

    if (!options.suppressClockDrift && this.previousSample) {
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
    private readonly tasks: TaskRepository,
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
    const task = input.taskId ? this.tasks.getById(input.taskId) : null;
    if (input.taskId && (!task || task.projectId !== project.id || task.archivedAt !== null))
      throw new Error('Choose an active task belonging to the selected project.');
    if (task?.status === 'completed')
      throw new Error('Reopen the completed task before tracking time.');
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
      task: task ? this.billingTerms.findEffectiveForTask(task.id, startedAt) : null,
    });
    const billingModel = effectiveTerm?.billingModel ?? 'none';
    const calculated = calculateClosedTimeEntry({
      startedAtMs: started.getTime(),
      endedAtMs: ended.getTime(),
      workType: resolveWorkType({
        client: client.workType,
        project: project.workTypeOverride,
        task: task?.workTypeOverride ?? null,
      }),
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
      taskId: task?.id ?? null,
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
        task: task?.workTypeOverride ?? null,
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
      if (task?.status === 'not_started') this.tasks.markInProgress(task.id, createdAt);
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

export class DeleteTimeEntry {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly entries: TimeEntryRepository,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  public execute(rawInput: DeleteTimeEntryInput): void {
    const input = deleteTimeEntrySchema.parse(rawInput);
    const worker = this.workers.getLocal();
    if (!worker) throw new Error('Complete onboarding before deleting time entries.');
    const existing = this.entries.getById(worker.id, input.id);
    if (!existing || !existing.endedAt) throw new Error('Choose a completed time entry to delete.');
    this.unitOfWork.transaction(() => this.entries.deleteClosed(worker.id, existing.id));
  }
}
