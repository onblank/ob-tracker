import { mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CreateClient,
  CreateManualTimeEntry,
  CreateProject,
  CreateTask,
  UpdateClient,
  UpdateProject,
  UpdateTask,
  SetProjectStatus,
  SetTaskStatus,
  SetClientArchived,
  RestoreClient,
  SetProjectArchived,
  RestoreProject,
  SetTaskArchived,
  RestoreTask,
  ToggleFavorite,
  GetTrackerState,
  GetDailyHistory,
  GetTimeReport,
  EditTimeEntry,
  DeleteTimeEntry,
  MonitorActiveTimer,
  StartTimer,
  StopTimer,
  StopTimerAt,
  UpdateDesktopPreferences,
  UpdateBackupPreferences,
  SwitchTimer,
} from '@obt/application';
import type { Clock, IdGenerator, TimeZoneProvider } from '@obt/contracts';
import {
  migrateDatabase,
  openDatabase,
  SqliteBillingTermRepository,
  SqliteClientRepository,
  SqliteProjectRepository,
  SqliteFavoriteRepository,
  SqliteTaskRepository,
  SqliteSettingsRepository,
  SqliteTimeEntryRepository,
  SqliteUnitOfWork,
  SqliteWorkerRepository,
  SqliteBackupHistoryRepository,
  createSqliteBackup,
  cloneSqliteBackup,
  inspectSqliteBackup,
  installSqliteRestore,
  recoverInterruptedSqliteRestore,
  mergeLocalBackupHistory,
  SqlitePortableTransferRepository,
} from './index';

const roots: string[] = [];
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

function makeDb() {
  const dir = mkdtempSync(join(tmpdir(), 'obt-db-'));
  roots.push(dir);
  const db = openDatabase(join(dir, 'test.sqlite'));
  migrateDatabase(db, resolve(process.cwd(), 'packages/db-sqlite/migrations'));
  return db;
}

const ids = {
  worker: '00000000-0000-4000-8000-000000000001',
  client: '00000000-0000-4000-8000-000000000002',
  project: '00000000-0000-4000-8000-000000000003',
  task: '00000000-0000-4000-8000-000000000004',
};

function seedHierarchy(db: ReturnType<typeof makeDb>) {
  const now = '2026-09-15T10:00:00.000Z';
  db.prepare('INSERT INTO workers VALUES (?, ?, ?, ?, ?)').run(
    ids.worker,
    'Worker',
    null,
    now,
    now,
  );
  db.prepare(
    `INSERT INTO clients(id,name,description,color_hex,work_type,created_at,updated_at,archived_at) VALUES (?,?,?,?,?,?,?,?)`,
  ).run(ids.client, 'Client', '', null, 'billable', now, now, null);
  db.prepare(
    `INSERT INTO projects(id,client_id,name,description,status,color_hex,work_type_override,estimated_seconds,budget_amount_minor,budget_currency_code,created_at,updated_at,completed_at,archived_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    ids.project,
    ids.client,
    'Project',
    '',
    'in_progress',
    null,
    null,
    null,
    null,
    null,
    now,
    now,
    null,
    null,
  );
  db.prepare(
    `INSERT INTO tasks(id,project_id,name,description,status,color_hex,work_type_override,estimated_seconds,budget_amount_minor,budget_currency_code,created_at,updated_at,completed_at,archived_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    ids.task,
    ids.project,
    'Task',
    '',
    'in_progress',
    null,
    null,
    null,
    null,
    null,
    now,
    now,
    null,
    null,
  );
}

describe('SQLite schema', () => {
  it('runs every migration', () => {
    const db = makeDb();
    expect(
      (db.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get() as { count: number })
        .count,
    ).toBe(12);
    db.close();
  });

  it('rejects overlapping entries and permits touching intervals', () => {
    const db = makeDb();
    seedHierarchy(db);
    const insert = db.prepare(`INSERT INTO time_entries(
      id,worker_id,client_id,project_id,task_id,started_at,ended_at,started_timezone,started_utc_offset_minutes,ended_timezone,ended_utc_offset_minutes,note,source,stop_reason,work_type_snapshot,billing_model_snapshot,billing_term_id_snapshot,hourly_rate_minor_snapshot,currency_code_snapshot,rounding_mode_snapshot,rounding_increment_minutes_snapshot,raw_duration_seconds,rounded_duration_seconds,calculated_amount_minor,created_at,updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const row = (id: string, start: string, end: string) => [
      id,
      ids.worker,
      ids.client,
      ids.project,
      ids.task,
      start,
      end,
      'Europe/Madrid',
      120,
      'Europe/Madrid',
      120,
      '',
      'manual',
      'manual',
      'billable',
      'none',
      null,
      null,
      null,
      'none',
      1,
      3600,
      3600,
      0,
      start,
      start,
    ];
    insert.run(
      ...row(
        '00000000-0000-4000-8000-000000000010',
        '2026-09-15T10:00:00.000Z',
        '2026-09-15T11:00:00.000Z',
      ),
    );
    expect(() =>
      insert.run(
        ...row(
          '00000000-0000-4000-8000-000000000011',
          '2026-09-15T10:30:00.000Z',
          '2026-09-15T11:30:00.000Z',
        ),
      ),
    ).toThrow(/overlaps/);
    expect(() =>
      insert.run(
        ...row(
          '00000000-0000-4000-8000-000000000012',
          '2026-09-15T11:00:00.000Z',
          '2026-09-15T12:00:00.000Z',
        ),
      ),
    ).not.toThrow();
    db.close();
  });

  it('allows at most one active timer', () => {
    const db = makeDb();
    seedHierarchy(db);
    const sql = `INSERT INTO time_entries(id,worker_id,client_id,project_id,task_id,started_at,ended_at,started_timezone,started_utc_offset_minutes,ended_timezone,ended_utc_offset_minutes,note,source,stop_reason,work_type_snapshot,billing_model_snapshot,billing_term_id_snapshot,hourly_rate_minor_snapshot,currency_code_snapshot,rounding_mode_snapshot,rounding_increment_minutes_snapshot,raw_duration_seconds,rounded_duration_seconds,calculated_amount_minor,created_at,updated_at) VALUES (?,?,?,?,?, ?,NULL,?, ?,NULL,NULL,'','timer',NULL,'billable','none',NULL,NULL,NULL,'none',1,NULL,NULL,NULL,?,?)`;
    const insert = db.prepare(sql);
    insert.run(
      '00000000-0000-4000-8000-000000000020',
      ids.worker,
      ids.client,
      ids.project,
      ids.task,
      '2026-09-15T10:00:00.000Z',
      'Europe/Madrid',
      120,
      '2026-09-15T10:00:00.000Z',
      '2026-09-15T10:00:00.000Z',
    );
    expect(() =>
      insert.run(
        '00000000-0000-4000-8000-000000000021',
        ids.worker,
        ids.client,
        ids.project,
        ids.task,
        '2026-09-15T11:00:00.000Z',
        'Europe/Madrid',
        120,
        '2026-09-15T11:00:00.000Z',
        '2026-09-15T11:00:00.000Z',
      ),
    ).toThrow();
    db.close();
  });
});

describe('Client, Project and Task lifecycle', () => {
  it('edits, validates status and archive transitions, and restores parents before children', () => {
    const db = makeDb();
    seedHierarchy(db);
    const workers = new SqliteWorkerRepository(db);
    const clients = new SqliteClientRepository(db);
    const projects = new SqliteProjectRepository(db);
    const tasks = new SqliteTaskRepository(db);
    const favorites = new SqliteFavoriteRepository(db);
    const billingTerms = new SqliteBillingTermRepository(db);
    const entries = new SqliteTimeEntryRepository(db);
    const settings = new SqliteSettingsRepository(db);
    const unitOfWork = new SqliteUnitOfWork(db);
    const clock = new MutableClock(new Date('2026-09-15T10:00:00.000Z'));
    const generatedIds = new SequenceIds();

    const updateClient = new UpdateClient(clients, clock);
    const updateProject = new UpdateProject(projects, clock);
    const updateTask = new UpdateTask(tasks, clock);
    const setProjectStatus = new SetProjectStatus(workers, projects, entries, clock);
    const setTaskStatus = new SetTaskStatus(workers, clients, projects, tasks, entries, clock);
    const archiveClient = new SetClientArchived(workers, clients, entries, clock);
    const restoreClient = new RestoreClient(clients, clock);
    const archiveProject = new SetProjectArchived(workers, projects, entries, clock);
    const restoreProject = new RestoreProject(clients, projects, clock);
    const archiveTask = new SetTaskArchived(workers, tasks, entries, clock);
    const restoreTask = new RestoreTask(clients, projects, tasks, clock);
    const startTimer = new StartTimer(
      workers,
      clients,
      projects,
      tasks,
      billingTerms,
      entries,
      settings,
      unitOfWork,
      clock,
      fixedTimeZone,
      generatedIds,
    );
    const stopTimer = new StopTimer(workers, entries, unitOfWork, clock, fixedTimeZone);

    updateClient.execute({
      id: ids.client,
      name: 'Renamed client',
      description: 'Updated',
      workType: 'non_billable',
    });
    updateProject.execute({
      id: ids.project,
      name: 'Renamed project',
      description: 'Updated',
      estimatedSeconds: 7200,
      budgetAmountMinor: 12345,
      budgetCurrencyCode: 'EUR',
    });
    updateTask.execute({
      id: ids.task,
      name: 'Renamed task',
      description: 'Updated',
      estimatedSeconds: 3600,
      budgetAmountMinor: 5000,
      budgetCurrencyCode: 'EUR',
    });
    expect(clients.getById(ids.client)?.name).toBe('Renamed client');
    expect(projects.getById(ids.project)?.name).toBe('Renamed project');
    expect(tasks.getById(ids.task)?.name).toBe('Renamed task');
    expect(projects.getById(ids.project)).toMatchObject({
      estimatedSeconds: 7200,
      budgetAmountMinor: 12345,
      budgetCurrencyCode: 'EUR',
    });
    expect(tasks.getById(ids.task)).toMatchObject({
      estimatedSeconds: 3600,
      budgetAmountMinor: 5000,
      budgetCurrencyCode: 'EUR',
    });
    const toggleFavorite = new ToggleFavorite(
      workers,
      clients,
      projects,
      tasks,
      favorites,
      clock,
      generatedIds,
    );
    toggleFavorite.execute({ kind: 'project', entityId: ids.project });
    toggleFavorite.execute({ kind: 'task', entityId: ids.task });
    expect(favorites.listForWorker(ids.worker)).toHaveLength(2);
    toggleFavorite.execute({ kind: 'project', entityId: ids.project });
    expect(favorites.listForWorker(ids.worker)).toHaveLength(1);

    startTimer.execute({ projectId: ids.project, taskId: ids.task });
    expect(() => archiveClient.execute({ id: ids.client })).toThrow(/active timer/);
    expect(() => archiveProject.execute({ id: ids.project })).toThrow(/active timer/);
    expect(() => archiveTask.execute({ id: ids.task })).toThrow(/active timer/);
    expect(() => setTaskStatus.execute({ id: ids.task, status: 'completed' })).toThrow(
      /active timer/,
    );
    clock.set('2026-09-15T10:30:00.000Z');
    stopTimer.execute();

    setTaskStatus.execute({ id: ids.task, status: 'completed' });
    expect(() => startTimer.execute({ projectId: ids.project, taskId: ids.task })).toThrow(
      /completed task/,
    );
    setTaskStatus.execute({ id: ids.task, status: 'in_progress' });
    setProjectStatus.execute({ id: ids.project, status: 'completed' });
    expect(() => startTimer.execute({ projectId: ids.project, taskId: ids.task })).toThrow(
      /completed project/,
    );
    setProjectStatus.execute({ id: ids.project, status: 'in_progress' });
    startTimer.execute({ projectId: ids.project, taskId: ids.task });
    clock.set('2026-09-15T11:00:00.000Z');
    stopTimer.execute();

    setTaskStatus.execute({ id: ids.task, status: 'completed' });
    setProjectStatus.execute({ id: ids.project, status: 'completed' });
    const completedActuals = new GetTrackerState(
      workers,
      clients,
      projects,
      tasks,
      favorites,
      billingTerms,
      entries,
      clock,
    ).execute().workActuals;
    expect(completedActuals).toContainEqual({
      projectId: ids.project,
      taskId: ids.task,
      trackedSeconds: 3600,
    });

    archiveTask.execute({ id: ids.task });
    archiveProject.execute({ id: ids.project });
    archiveClient.execute({ id: ids.client });
    expect(() => restoreProject.execute({ id: ids.project })).toThrow(/client first/);
    expect(() => restoreTask.execute({ id: ids.task })).toThrow(/client first/);
    restoreClient.execute({ id: ids.client });
    restoreProject.execute({ id: ids.project });
    restoreTask.execute({ id: ids.task });
    expect(tasks.getById(ids.task)?.archivedAt).toBeNull();
    const archivedActuals = new GetTrackerState(
      workers,
      clients,
      projects,
      tasks,
      favorites,
      billingTerms,
      entries,
      clock,
    ).execute().workActuals;
    expect(archivedActuals).toEqual(completedActuals);
    db.close();
  });
});

class MutableClock implements Clock {
  private monotonic = 0;
  public constructor(private current: Date) {}
  public now(): Date {
    return new Date(this.current);
  }
  public monotonicMilliseconds(): number {
    return this.monotonic;
  }
  public set(value: string): void {
    this.current = new Date(value);
  }
  public setMonotonic(value: number): void {
    this.monotonic = value;
  }
}

class SequenceIds implements IdGenerator {
  private next = 100;
  public generate(): string {
    this.next += 1;
    return `00000000-0000-4000-8000-${this.next.toString().padStart(12, '0')}`;
  }
}

const fixedTimeZone: TimeZoneProvider = {
  current: () => ({ timeZone: 'Europe/Madrid', utcOffsetMinutes: 120 }),
};

describe('first tracked session', () => {
  it('persists the complete client, project and timer workflow', () => {
    const db = makeDb();
    const createdAt = '2026-09-15T08:00:00.000Z';
    db.prepare('INSERT INTO workers VALUES (?, ?, ?, ?, ?)').run(
      ids.worker,
      'Worker',
      null,
      createdAt,
      createdAt,
    );

    const workers = new SqliteWorkerRepository(db);
    const clients = new SqliteClientRepository(db);
    const projects = new SqliteProjectRepository(db);
    const tasks = new SqliteTaskRepository(db);
    const favorites = new SqliteFavoriteRepository(db);
    const billingTerms = new SqliteBillingTermRepository(db);
    const entries = new SqliteTimeEntryRepository(db);
    const settings = new SqliteSettingsRepository(db);
    const unitOfWork = new SqliteUnitOfWork(db);
    const clock = new MutableClock(new Date('2026-09-15T10:00:00.000Z'));
    const generatedIds = new SequenceIds();

    const createClient = new CreateClient(
      clients,
      billingTerms,
      settings,
      unitOfWork,
      clock,
      generatedIds,
    );
    const createProject = new CreateProject(clients, projects, clock, generatedIds);
    const startTimer = new StartTimer(
      workers,
      clients,
      projects,
      tasks,
      billingTerms,
      entries,
      settings,
      unitOfWork,
      clock,
      fixedTimeZone,
      generatedIds,
    );
    const stopTimer = new StopTimer(workers, entries, unitOfWork, clock, fixedTimeZone);

    const client = createClient.execute({ name: 'Acme' });
    const project = createProject.execute({ clientId: client.id, name: 'Launch' });
    const task = new CreateTask(clients, projects, tasks, clock, generatedIds).execute({
      projectId: project.id,
      name: 'Design kickoff',
    });
    startTimer.execute({ projectId: project.id, taskId: task.id, note: 'First session' });

    const recoveredState = new GetTrackerState(
      workers,
      clients,
      projects,
      tasks,
      favorites,
      billingTerms,
      entries,
      clock,
    ).execute();
    expect(recoveredState.activeEntry?.projectName).toBe('Launch');
    expect(recoveredState.activeEntry?.taskName).toBe('Design kickoff');
    expect(projects.getById(project.id)?.status).toBe('in_progress');
    expect(tasks.getById(task.id)?.status).toBe('in_progress');

    clock.set('2026-09-15T11:00:00.000Z');
    stopTimer.execute();
    const completedState = new GetTrackerState(
      workers,
      clients,
      projects,
      tasks,
      favorites,
      billingTerms,
      entries,
      clock,
    ).execute();
    expect(completedState.activeEntry).toBeNull();
    expect(completedState.todayEntries).toHaveLength(1);
    expect(completedState.todayEntries[0]?.rawDurationSeconds).toBe(3600);
    expect(completedState.recentEntries[0]).toMatchObject({
      projectName: 'Launch',
      taskName: 'Design kickoff',
    });
    expect(completedState.workActuals).toContainEqual({
      projectId: project.id,
      taskId: task.id,
      trackedSeconds: 3600,
    });
    clients.setArchivedAt(client.id, '2026-09-15T11:00:00.000Z', '2026-09-15T11:00:00.000Z');
    projects.setArchivedAt(project.id, '2026-09-15T11:00:00.000Z', '2026-09-15T11:00:00.000Z');
    tasks.setArchivedAt(task.id, '2026-09-15T11:00:00.000Z', '2026-09-15T11:00:00.000Z');
    const archivedHistory = new GetTrackerState(
      workers,
      clients,
      projects,
      tasks,
      favorites,
      billingTerms,
      entries,
      clock,
    ).execute();
    expect(archivedHistory.todayEntries[0]).toMatchObject({
      clientName: 'Acme',
      projectName: 'Launch',
      taskName: 'Design kickoff',
    });
    expect(archivedHistory.projects[0]?.archivedAt).not.toBeNull();
    expect(completedState.todayTotals).toEqual({
      trackedSeconds: 3600,
      billableSeconds: 3600,
      nonBillableSeconds: 0,
      learningSeconds: 0,
    });
    db.close();
  });
});

describe('manual time entries and corrections', () => {
  it('creates a validated manual entry and edits its interval without changing its snapshots', () => {
    const db = makeDb();
    const createdAt = '2026-09-15T08:00:00.000Z';
    db.prepare('INSERT INTO workers VALUES (?, ?, ?, ?, ?)').run(
      ids.worker,
      'Worker',
      null,
      createdAt,
      createdAt,
    );
    const workers = new SqliteWorkerRepository(db);
    const clients = new SqliteClientRepository(db);
    const projects = new SqliteProjectRepository(db);
    const tasks = new SqliteTaskRepository(db);
    const billingTerms = new SqliteBillingTermRepository(db);
    const entries = new SqliteTimeEntryRepository(db);
    const settings = new SqliteSettingsRepository(db);
    const unitOfWork = new SqliteUnitOfWork(db);
    const clock = new MutableClock(new Date('2026-09-15T12:00:00.000Z'));
    const generatedIds = new SequenceIds();
    const client = new CreateClient(
      clients,
      billingTerms,
      settings,
      unitOfWork,
      clock,
      generatedIds,
    ).execute({ name: 'Manual client' });
    const project = new CreateProject(clients, projects, clock, generatedIds).execute({
      clientId: client.id,
      name: 'Manual project',
    });
    const createManual = new CreateManualTimeEntry(
      workers,
      clients,
      projects,
      tasks,
      billingTerms,
      entries,
      settings,
      unitOfWork,
      clock,
      fixedTimeZone,
      generatedIds,
    );

    const created = createManual.execute({
      projectId: project.id,
      startedAt: '2026-09-15T09:00:00.000Z',
      endedAt: '2026-09-15T10:00:00.000Z',
      note: 'Initial note',
    });
    expect(created.source).toBe('manual');
    expect(created.rawDurationSeconds).toBe(3600);
    expect(projects.getById(project.id)?.status).toBe('in_progress');
    expect(entries.getById(ids.worker, created.id)).not.toBeNull();

    expect(() =>
      createManual.execute({
        projectId: project.id,
        startedAt: '2026-09-15T09:30:00.000Z',
        endedAt: '2026-09-15T10:30:00.000Z',
      }),
    ).toThrow(/overlaps/);
    expect(() =>
      createManual.execute({
        projectId: project.id,
        startedAt: '2026-09-15T11:00:00.000Z',
        endedAt: '2026-09-15T12:01:00.000Z',
      }),
    ).toThrow(/future/);

    createManual.execute({
      projectId: project.id,
      startedAt: '2026-09-15T10:00:00.000Z',
      endedAt: '2026-09-15T10:30:00.000Z',
    });

    const edit = new EditTimeEntry(workers, entries, settings, unitOfWork, clock, fixedTimeZone);
    expect(() =>
      edit.execute({
        id: created.id,
        startedAt: '2026-09-15T08:30:00.000Z',
        endedAt: '2026-09-15T10:15:00.000Z',
      }),
    ).toThrow(/overlaps/);
    edit.execute({
      id: created.id,
      startedAt: '2026-09-15T08:30:00.000Z',
      endedAt: '2026-09-15T10:00:00.000Z',
      note: 'Corrected note',
    });
    const updated = entries.getById(ids.worker, created.id);
    expect(updated?.note).toBe('Corrected note');
    expect(updated?.rawDurationSeconds).toBe(5400);
    expect(updated?.source).toBe('manual');
    expect(updated?.workTypeSnapshot).toBe(created.workTypeSnapshot);
    expect(updated?.billingModelSnapshot).toBe(created.billingModelSnapshot);
    expect(updated?.roundingModeSnapshot).toBe(created.roundingModeSnapshot);
    const deleteEntry = new DeleteTimeEntry(workers, entries, unitOfWork);
    deleteEntry.execute({ id: created.id });
    expect(entries.getById(ids.worker, created.id)).toBeNull();
    expect(() => deleteEntry.execute({ id: created.id })).toThrow(/completed time entry/);
    const startTimer = new StartTimer(
      workers,
      clients,
      projects,
      tasks,
      billingTerms,
      entries,
      settings,
      unitOfWork,
      clock,
      fixedTimeZone,
      generatedIds,
    );
    const active = startTimer.execute({ projectId: project.id, taskId: null });
    expect(() => deleteEntry.execute({ id: active.id })).toThrow(/completed time entry/);
    expect(entries.getActive(ids.worker)?.id).toBe(active.id);
    db.close();
  });
});

describe('timer switching and lifecycle recovery', () => {
  it('switches atomically, detects wall-clock drift and recovers the max-duration stop', () => {
    const db = makeDb();
    const createdAt = '2026-09-15T08:00:00.000Z';
    db.prepare('INSERT INTO workers VALUES (?, ?, ?, ?, ?)').run(
      ids.worker,
      'Worker',
      null,
      createdAt,
      createdAt,
    );
    const workers = new SqliteWorkerRepository(db);
    const clients = new SqliteClientRepository(db);
    const projects = new SqliteProjectRepository(db);
    const tasks = new SqliteTaskRepository(db);
    const billingTerms = new SqliteBillingTermRepository(db);
    const entries = new SqliteTimeEntryRepository(db);
    const settings = new SqliteSettingsRepository(db);
    const unitOfWork = new SqliteUnitOfWork(db);
    const clock = new MutableClock(new Date('2026-09-15T10:00:00.000Z'));
    const generatedIds = new SequenceIds();
    const client = new CreateClient(
      clients,
      billingTerms,
      settings,
      unitOfWork,
      clock,
      generatedIds,
    ).execute({ name: 'Timer client' });
    const firstProject = new CreateProject(clients, projects, clock, generatedIds).execute({
      clientId: client.id,
      name: 'First project',
    });
    const secondProject = new CreateProject(clients, projects, clock, generatedIds).execute({
      clientId: client.id,
      name: 'Second project',
    });
    const startTimer = new StartTimer(
      workers,
      clients,
      projects,
      tasks,
      billingTerms,
      entries,
      settings,
      unitOfWork,
      clock,
      fixedTimeZone,
      generatedIds,
    );
    const switchTimer = new SwitchTimer(startTimer);
    const first = startTimer.execute({ projectId: firstProject.id });
    expect(() =>
      switchTimer.execute({ projectId: '00000000-0000-4000-8000-999999999999' }),
    ).toThrow(/active project/);
    expect(entries.getActive(ids.worker)?.id).toBe(first.id);
    clock.set('2026-09-15T10:00:30.000Z');
    switchTimer.execute({ projectId: secondProject.id, note: 'Switched' });
    expect(entries.getById(ids.worker, first.id)?.stopReason).toBe('switch_task');
    expect(entries.getActive(ids.worker)?.projectId).toBe(secondProject.id);

    const monitor = new MonitorActiveTimer(
      workers,
      entries,
      settings,
      unitOfWork,
      clock,
      fixedTimeZone,
    );
    const secondEntryId = entries.getActive(ids.worker)!.id;
    expect(monitor.check()).toBe('active');
    clock.set('2026-09-15T10:01:30.000Z');
    clock.setMonotonic(60_000);
    expect(monitor.check()).toBe('active');
    clock.set('2026-09-15T11:01:30.000Z');
    clock.setMonotonic(65_000);
    expect(monitor.check()).toBe('clock_changed');
    const clockClosed = entries.getById(ids.worker, secondEntryId);
    expect(clockClosed?.stopReason).toBe('clock_change');
    expect(clockClosed?.endedAt).toBe('2026-09-15T10:01:30.000Z');

    const recoveredStart = startTimer.execute({ projectId: secondProject.id });
    const recoveryMonitor = new MonitorActiveTimer(
      workers,
      entries,
      settings,
      unitOfWork,
      clock,
      fixedTimeZone,
    );
    expect(recoveryMonitor.check()).toBe('active');
    clock.set('2026-09-16T13:01:30.000Z');
    expect(recoveryMonitor.check()).toBe('auto_stopped');
    const autoStopped = entries.getById(ids.worker, recoveredStart.id);
    expect(autoStopped?.stopReason).toBe('auto_stop');
    expect(autoStopped?.endedAt).toBe('2026-09-16T11:01:30.000Z');
    db.close();
  });
});

describe('daily history', () => {
  it('uses local calendar boundaries, start-date attribution and raw versus rounded totals', () => {
    const db = makeDb();
    const createdAt = '2026-09-14T08:00:00.000Z';
    db.prepare('INSERT INTO workers VALUES (?, ?, ?, ?, ?)').run(
      ids.worker,
      'Worker',
      null,
      createdAt,
      createdAt,
    );
    const workers = new SqliteWorkerRepository(db);
    const clients = new SqliteClientRepository(db);
    const projects = new SqliteProjectRepository(db);
    const tasks = new SqliteTaskRepository(db);
    const billingTerms = new SqliteBillingTermRepository(db);
    const entries = new SqliteTimeEntryRepository(db);
    const settings = new SqliteSettingsRepository(db);
    const unitOfWork = new SqliteUnitOfWork(db);
    settings.update({ ...settings.get(), roundingMode: 'up', roundingIncrementMinutes: 30 });
    const clock = new MutableClock(new Date('2026-09-15T12:00:00.000Z'));
    const generatedIds = new SequenceIds();
    const client = new CreateClient(
      clients,
      billingTerms,
      settings,
      unitOfWork,
      clock,
      generatedIds,
    ).execute({ name: 'History client' });
    const project = new CreateProject(clients, projects, clock, generatedIds).execute({
      clientId: client.id,
      name: 'History project',
    });
    const createManual = new CreateManualTimeEntry(
      workers,
      clients,
      projects,
      tasks,
      billingTerms,
      entries,
      settings,
      unitOfWork,
      clock,
      fixedTimeZone,
      generatedIds,
    );
    createManual.execute({
      projectId: project.id,
      startedAt: '2026-09-14T21:30:00.000Z',
      endedAt: '2026-09-14T22:30:00.000Z',
      note: 'Crosses local midnight',
    });
    createManual.execute({
      projectId: project.id,
      startedAt: '2026-09-14T22:30:00.000Z',
      endedAt: '2026-09-14T23:35:00.000Z',
      note: 'Next local day',
    });

    const history = new GetDailyHistory(workers, entries, fixedTimeZone);
    const firstDay = history.execute('2026-09-14');
    expect(firstDay.entries).toHaveLength(1);
    expect(firstDay.entries[0]?.note).toBe('Crosses local midnight');
    expect(history.execute('2026-09-15').entries).toHaveLength(1);
    expect(history.execute('2026-09-15').totals).toEqual({
      trackedSeconds: 3900,
      billableSeconds: 3900,
      nonBillableSeconds: 0,
      learningSeconds: 0,
      roundedSeconds: 5400,
    });

    createManual.execute({
      projectId: project.id,
      startedAt: '2026-03-28T22:30:00.000Z',
      endedAt: '2026-03-28T23:30:00.000Z',
      note: 'Before DST local day',
    });
    createManual.execute({
      projectId: project.id,
      startedAt: '2026-03-28T23:30:00.000Z',
      endedAt: '2026-03-29T00:30:00.000Z',
      note: 'DST local day start',
    });
    createManual.execute({
      projectId: project.id,
      startedAt: '2026-03-29T21:30:00.000Z',
      endedAt: '2026-03-29T21:59:59.000Z',
      note: 'DST local day end',
    });
    createManual.execute({
      projectId: project.id,
      startedAt: '2026-03-29T22:00:00.000Z',
      endedAt: '2026-03-29T22:30:00.000Z',
      note: 'At next local day boundary',
    });
    expect(history.execute('2026-03-28').entries.map((entry) => entry.note)).toEqual([
      'Before DST local day',
    ]);
    expect(history.execute('2026-03-29').entries.map((entry) => entry.note)).toEqual([
      'DST local day end',
      'DST local day start',
    ]);
    expect(history.execute('2026-03-30').entries.map((entry) => entry.note)).toEqual([
      'At next local day boundary',
    ]);
    expect(() => history.execute('2026-02-30')).toThrow(/valid calendar date/);
    db.close();
  });
});

describe('report periods and billing values', () => {
  it('keeps raw, rounded, hourly and fixed contract totals distinct for day, week and month', () => {
    const db = makeDb();
    seedHierarchy(db);
    const workers = new SqliteWorkerRepository(db);
    const clients = new SqliteClientRepository(db);
    const projects = new SqliteProjectRepository(db);
    const tasks = new SqliteTaskRepository(db);
    const entries = new SqliteTimeEntryRepository(db);
    const billingTerms = new SqliteBillingTermRepository(db);
    billingTerms.create({
      id: '00000000-0000-4000-8000-000000000005',
      clientId: null,
      projectId: ids.project,
      taskId: null,
      billingModel: 'fixed',
      hourlyRateMinor: null,
      fixedAmountMinor: 250000,
      currencyCode: 'EUR',
      effectiveFrom: '2026-09-01T00:00:00.000Z',
      effectiveTo: '2026-09-16T00:00:00.000Z',
      createdAt: '2026-09-01T00:00:00.000Z',
    });
    billingTerms.create({
      id: '00000000-0000-4000-8000-000000000009',
      clientId: null,
      projectId: ids.project,
      taskId: null,
      billingModel: 'fixed',
      hourlyRateMinor: null,
      fixedAmountMinor: 300000,
      currencyCode: 'EUR',
      effectiveFrom: '2026-09-16T00:00:00.000Z',
      effectiveTo: null,
      createdAt: '2026-09-16T00:00:00.000Z',
    });
    billingTerms.create({
      id: '00000000-0000-4000-8000-000000000006',
      clientId: null,
      projectId: null,
      taskId: ids.task,
      billingModel: 'hourly',
      hourlyRateMinor: 6000,
      fixedAmountMinor: null,
      currencyCode: 'EUR',
      effectiveFrom: '2026-09-01T00:00:00.000Z',
      effectiveTo: null,
      createdAt: '2026-09-01T00:00:00.000Z',
    });

    const baseEntry = {
      workerId: ids.worker,
      clientId: ids.client,
      projectId: ids.project,
      startedTimezone: 'Europe/Madrid',
      startedUtcOffsetMinutes: 120,
      endedTimezone: 'Europe/Madrid',
      endedUtcOffsetMinutes: 120,
      source: 'manual' as const,
      stopReason: 'manual' as const,
      workTypeSnapshot: 'billable' as const,
      roundingModeSnapshot: 'up' as const,
      roundingIncrementMinutesSnapshot: 15 as const,
    };
    entries.create({
      ...baseEntry,
      id: '00000000-0000-4000-8000-000000000007',
      taskId: ids.task,
      startedAt: '2026-09-15T09:00:00.000Z',
      endedAt: '2026-09-15T09:10:00.000Z',
      note: 'Hourly task',
      billingModelSnapshot: 'hourly',
      billingTermIdSnapshot: '00000000-0000-4000-8000-000000000006',
      hourlyRateMinorSnapshot: 6000,
      currencyCodeSnapshot: 'EUR',
      rawDurationSeconds: 600,
      roundedDurationSeconds: 900,
      calculatedAmountMinor: 1500,
      createdAt: '2026-09-15T09:00:00.000Z',
      updatedAt: '2026-09-15T09:10:00.000Z',
    });
    entries.create({
      ...baseEntry,
      id: '00000000-0000-4000-8000-000000000008',
      taskId: null,
      startedAt: '2026-09-16T09:00:00.000Z',
      endedAt: '2026-09-16T09:30:00.000Z',
      note: 'Project contract work',
      billingModelSnapshot: 'fixed',
      billingTermIdSnapshot: '00000000-0000-4000-8000-000000000009',
      hourlyRateMinorSnapshot: null,
      currencyCodeSnapshot: 'EUR',
      rawDurationSeconds: 1800,
      roundedDurationSeconds: 1800,
      calculatedAmountMinor: 0,
      createdAt: '2026-09-16T09:00:00.000Z',
      updatedAt: '2026-09-16T09:30:00.000Z',
    });

    const report = new GetTimeReport(
      workers,
      clients,
      projects,
      tasks,
      entries,
      billingTerms,
      fixedTimeZone,
    );
    expect(report.execute({ period: 'day', referenceDate: '2026-09-15' })).toMatchObject({
      startDate: '2026-09-15',
      endDate: '2026-09-15',
      entries: [{ note: 'Hourly task' }],
      totals: {
        trackedSeconds: 600,
        roundedSeconds: 900,
        billableSeconds: 600,
      },
      hourlyAmounts: [{ currencyCode: 'EUR', amountMinor: 1500 }],
      fixedContracts: [{ amountMinor: 250000, targetType: 'project' }],
    });
    expect(report.execute({ period: 'week', referenceDate: '2026-09-16' })).toMatchObject({
      startDate: '2026-09-14',
      endDate: '2026-09-20',
      entries: [{ note: 'Project contract work' }, { note: 'Hourly task' }],
      totals: {
        trackedSeconds: 2400,
        roundedSeconds: 2700,
        billableSeconds: 2400,
      },
      hourlyAmounts: [{ currencyCode: 'EUR', amountMinor: 1500 }],
      fixedContracts: [{ amountMinor: 300000, targetType: 'project' }],
    });
    expect(report.execute({ period: 'month', referenceDate: '2026-09-01' })).toMatchObject({
      startDate: '2026-09-01',
      endDate: '2026-09-30',
      totals: { trackedSeconds: 2400, roundedSeconds: 2700 },
      hourlyAmounts: [{ amountMinor: 1500 }],
      fixedContracts: [{ amountMinor: 300000 }],
    });
    db.close();
  });
});

describe('idle timer resolution', () => {
  it('closes the persisted active entry at the chosen idle boundary', () => {
    const db = makeDb();
    seedHierarchy(db);
    const workers = new SqliteWorkerRepository(db);
    const clients = new SqliteClientRepository(db);
    const projects = new SqliteProjectRepository(db);
    const tasks = new SqliteTaskRepository(db);
    const billingTerms = new SqliteBillingTermRepository(db);
    const entries = new SqliteTimeEntryRepository(db);
    const settings = new SqliteSettingsRepository(db);
    const unitOfWork = new SqliteUnitOfWork(db);
    const clock = new MutableClock(new Date('2026-09-15T10:00:00.000Z'));
    const preferences = new UpdateDesktopPreferences(settings).execute({
      idleDetectionEnabled: true,
      idleThresholdSeconds: 3_600,
      globalShortcut: null,
      minimizeToTray: false,
    });
    expect(preferences).toMatchObject({
      idleDetectionEnabled: true,
      idleThresholdSeconds: 3_600,
      globalShortcut: null,
      minimizeToTray: false,
    });
    expect(() =>
      new UpdateDesktopPreferences(settings).execute({
        idleDetectionEnabled: true,
        idleThresholdSeconds: 86_401,
        globalShortcut: null,
        minimizeToTray: false,
      }),
    ).toThrow();
    const generatedIds = new SequenceIds();
    const timer = new StartTimer(
      workers,
      clients,
      projects,
      tasks,
      billingTerms,
      entries,
      settings,
      unitOfWork,
      clock,
      fixedTimeZone,
      generatedIds,
    );
    const active = timer.execute({ projectId: ids.project });
    const stopAt = new StopTimerAt(workers, entries, unitOfWork, clock, fixedTimeZone);
    clock.set('2026-09-15T10:00:30.000Z');
    stopAt.execute({
      activeEntryId: active.id,
      endedAt: '2026-09-15T10:00:20.000Z',
    });

    expect(entries.getActive(ids.worker)).toBeNull();
    expect(entries.getById(ids.worker, active.id)).toMatchObject({
      endedAt: '2026-09-15T10:00:20.000Z',
      stopReason: 'idle_split',
      rawDurationSeconds: 20,
    });
    expect(() =>
      stopAt.execute({ activeEntryId: active.id, endedAt: '2026-09-15T10:00:25.000Z' }),
    ).toThrow(/timer changed/);

    clock.set('2026-09-15T10:01:00.000Z');
    const beforeSplit = timer.execute({ projectId: ids.project, taskId: ids.task });
    clock.set('2026-09-15T10:03:00.000Z');
    const afterSplit = timer.execute(
      { projectId: ids.project, taskId: ids.task, note: 'Resumed after idle' },
      { switchCurrent: true, closeCurrentAt: new Date('2026-09-15T10:01:30.000Z') },
    );
    expect(entries.getById(ids.worker, beforeSplit.id)).toMatchObject({
      endedAt: '2026-09-15T10:01:30.000Z',
      stopReason: 'idle_split',
    });
    expect(entries.getActive(ids.worker)).toMatchObject({
      id: afterSplit.id,
      startedAt: '2026-09-15T10:03:00.000Z',
      note: 'Resumed after idle',
    });
    db.close();
  });
});

describe('SQLite backups and restore', () => {
  it('creates a consistent verified snapshot and restores it without losing a pre-restore copy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'obt-backup-'));
    roots.push(dir);
    const livePath = join(dir, 'live.sqlite');
    const baselinePath = join(dir, 'baseline.sqlite');
    const rollbackPath = join(dir, 'pre-restore.sqlite');
    const stagedPath = join(dir, 'restore-stage.sqlite');
    const markerPath = join(dir, 'restore.json');
    const db = openDatabase(livePath);
    migrateDatabase(db, resolve(process.cwd(), 'packages/db-sqlite/migrations'));
    seedHierarchy(db);
    const baseline = await createSqliteBackup(db, baselinePath);
    expect(baseline.schemaVersion).toBeGreaterThan(0);

    db.prepare('UPDATE clients SET name = ? WHERE id = ?').run('Changed after backup', ids.client);
    await createSqliteBackup(db, rollbackPath);
    await cloneSqliteBackup(baselinePath, stagedPath);
    const inspection = await inspectSqliteBackup(stagedPath);
    expect(inspection.sizeBytes).toBeGreaterThan(0);
    db.close();

    await installSqliteRestore(livePath, stagedPath, rollbackPath, markerPath);
    const restored = openDatabase(livePath);
    expect(restored.prepare('SELECT name FROM clients WHERE id = ?').get(ids.client)).toEqual({
      name: 'Client',
    });
    expect(restored.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }]);
    restored.close();

    const rollback = openDatabase(rollbackPath);
    expect(rollback.prepare('SELECT name FROM clients WHERE id = ?').get(ids.client)).toEqual({
      name: 'Changed after backup',
    });
    rollback.close();
  });

  it('rejects invalid files and persists backup metadata locally', async () => {
    const db = makeDb();
    seedHierarchy(db);
    const directory = mkdtempSync(join(tmpdir(), 'obt-invalid-backup-'));
    roots.push(directory);
    const corruptPath = join(directory, 'broken.sqlite');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(corruptPath, 'not a sqlite database');
    await expect(inspectSqliteBackup(corruptPath)).rejects.toThrow();

    const history = new SqliteBackupHistoryRepository(db);
    const oldSnapshot = join(directory, 'old-snapshot.sqlite');
    await createSqliteBackup(db, oldSnapshot);
    const entry = {
      id: '00000000-0000-4000-8000-000000000099',
      createdAt: '2026-09-15T10:00:00.000Z',
      path: join(directory, 'backup.sqlite'),
      sizeBytes: 123,
      integrityStatus: 'ok' as const,
      schemaVersion: 1,
      appVersion: '0.2.0',
    };
    history.add(entry);
    expect(history.list()).toContainEqual(entry);
    mergeLocalBackupHistory(db, oldSnapshot);
    const mergedHistory = openDatabase(oldSnapshot);
    expect(new SqliteBackupHistoryRepository(mergedHistory).list()).toContainEqual(entry);
    mergedHistory.close();
    history.delete(entry.id);
    expect(history.list()).toEqual([]);

    const settings = new SqliteSettingsRepository(db);
    const updated = new UpdateBackupPreferences(settings).execute({
      backupReminderDays: 14,
      backupRetentionCount: 3,
      backupDirectory: directory,
    });
    expect(updated).toMatchObject({
      backupReminderDays: 14,
      backupRetentionCount: 3,
      backupDirectory: directory,
    });
    expect(() =>
      new UpdateBackupPreferences(settings).execute({
        backupReminderDays: 0,
        backupRetentionCount: 3,
        backupDirectory: directory,
      }),
    ).toThrow();
    db.close();
  });

  it('rolls back a restore interrupted between moving the live file and installing the staged copy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'obt-recovery-'));
    roots.push(dir);
    const livePath = join(dir, 'live.sqlite');
    const stagePath = join(dir, 'stage.sqlite');
    const rollbackPath = join(dir, 'rollback.sqlite');
    const markerPath = join(dir, 'restore.json');
    const live = openDatabase(livePath);
    migrateDatabase(live, resolve(process.cwd(), 'packages/db-sqlite/migrations'));
    seedHierarchy(live);
    await createSqliteBackup(live, stagePath);
    live.prepare('UPDATE clients SET name = ? WHERE id = ?').run('Current version', ids.client);
    await createSqliteBackup(live, rollbackPath);
    live.close();

    const stagedBytes = await readFile(stagePath);
    await writeFile(
      markerPath,
      JSON.stringify({ expectedSha256: createHash('sha256').update(stagedBytes).digest('hex') }),
    );
    await rename(livePath, `${livePath}.replaced`);
    const outcome = await recoverInterruptedSqliteRestore(
      livePath,
      stagePath,
      rollbackPath,
      markerPath,
    );
    expect(outcome).toBe('rolled_back');

    const recovered = openDatabase(livePath);
    expect(recovered.prepare('SELECT name FROM clients WHERE id = ?').get(ids.client)).toEqual({
      name: 'Current version',
    });
    recovered.close();
  });
});

describe('portable transfer repository', () => {
  it('imports shared records transactionally, skips equivalent IDs, and records archive idempotency locally', () => {
    const source = makeDb();
    seedHierarchy(source);
    const sourceTransfer = new SqlitePortableTransferRepository(source);
    const data = sourceTransfer.exportData();
    const targetDirectory = mkdtempSync(join(tmpdir(), 'obt-portable-import-'));
    roots.push(targetDirectory);
    const target = openDatabase(join(targetDirectory, 'target.sqlite'));
    migrateDatabase(target, resolve(process.cwd(), 'packages/db-sqlite/migrations'));
    const targetTransfer = new SqlitePortableTransferRepository(target);
    const metadata = {
      exportId: '00000000-0000-4000-8000-000000000099',
      schemaVersion: 1,
      archiveSha256: 'a'.repeat(64),
      sourceFilename: 'sample.obtracker',
    };
    expect(targetTransfer.importData(data, metadata)).toEqual({
      imported: 4,
      skipped: 0,
      alreadyImported: false,
    });
    expect(targetTransfer.exportData()).toEqual(data);
    expect(targetTransfer.importData(data, metadata)).toEqual({
      imported: 0,
      skipped: 4,
      alreadyImported: true,
    });
    expect(target.prepare('SELECT COUNT(*) AS count FROM favorites').get()).toEqual({ count: 0 });
    expect(new SqliteSettingsRepository(target).get().defaultCurrencyCode).toBe('EUR');
    target.close();
    source.close();
  });

  it('rejects a different worker and rolls back new rows when a later UUID conflicts', () => {
    const source = makeDb();
    seedHierarchy(source);
    const data = new SqlitePortableTransferRepository(source).exportData();
    const targetDirectory = mkdtempSync(join(tmpdir(), 'obt-portable-conflict-'));
    roots.push(targetDirectory);
    const target = openDatabase(join(targetDirectory, 'target.sqlite'));
    migrateDatabase(target, resolve(process.cwd(), 'packages/db-sqlite/migrations'));
    seedHierarchy(target);
    target.prepare('UPDATE clients SET name = ? WHERE id = ?').run('Conflicting name', ids.client);
    const targetTransfer = new SqlitePortableTransferRepository(target);
    const extraClient = {
      ...data.clients[0]!,
      id: '00000000-0000-4000-8000-000000000050',
      name: 'Would be rolled back',
    };
    expect(() =>
      targetTransfer.importData(
        { ...data, clients: [extraClient, ...data.clients] },
        {
          exportId: '00000000-0000-4000-8000-000000000098',
          schemaVersion: 1,
          archiveSha256: 'b'.repeat(64),
          sourceFilename: null,
        },
      ),
    ).toThrow(/Conflicting clients record/);
    expect(
      target.prepare('SELECT id FROM clients WHERE id = ?').get(extraClient.id),
    ).toBeUndefined();
    expect(target.prepare('SELECT COUNT(*) AS count FROM import_history').get()).toEqual({
      count: 0,
    });

    const differentWorker = {
      ...data,
      workers: [{ ...data.workers[0]!, id: '00000000-0000-4000-8000-000000000051' }],
    };
    expect(() =>
      targetTransfer.importData(differentWorker, {
        exportId: '00000000-0000-4000-8000-000000000097',
        schemaVersion: 1,
        archiveSha256: 'c'.repeat(64),
        sourceFilename: null,
      }),
    ).toThrow(/different Worker/);
    target.close();
    source.close();
  });
});
