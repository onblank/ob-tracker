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
const planningEditSchema = entityEditSchema
  .extend({
    estimatedSeconds: z.number().int().positive().nullable().default(null),
    budgetAmountMinor: z.number().int().nonnegative().nullable().default(null),
    budgetCurrencyCode: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullable()
      .default(null),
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
export type PlanningEditInput = z.input<typeof planningEditSchema>;
export type SetEntityStatusInput = z.input<typeof entityStatusSchema>;
export type EntityArchiveInput = z.input<typeof entityArchiveSchema>;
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
  readonly tasks: Task[];
  readonly favorites: Favorite[];
  readonly recentEntries: TimeEntryListItem[];
  readonly workActuals: WorkActual[];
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

  public execute(rawInput: EditEntityInput): void {
    const input = entityEditSchema.parse(rawInput);
    const client = this.clients.getById(input.id);
    if (!client) throw new Error('Choose a client to edit.');
    this.clients.update({
      ...client,
      name: input.name,
      description: input.description,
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
    const task = input.taskId ? this.tasks.getById(input.taskId) : null;
    if (input.taskId && (!task || task.projectId !== project.id || task.archivedAt !== null))
      throw new Error('Choose an active task belonging to the selected project.');
    if (task?.status === 'completed')
      throw new Error('Reopen the completed task before tracking time.');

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
      if (active)
        this.entries.close(closeEntryInput(active, new Date(now), this.timeZone, 'switch_task'));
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
      task: null,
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
