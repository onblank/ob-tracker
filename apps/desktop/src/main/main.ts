import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Tray,
} from 'electron';
import { writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  CompleteOnboarding,
  CreateManualTimeEntry,
  CreateClient,
  CreateProject,
  CreateTask,
  GetBootstrapState,
  GetDailyHistory,
  GetTimeReport,
  GetTrackerState,
  EditTimeEntry,
  MonitorActiveTimer,
  RestoreClient,
  RestoreProject,
  RestoreTask,
  SetClientArchived,
  SetProjectArchived,
  SetProjectStatus,
  SetTaskArchived,
  SetTaskStatus,
  StartTimer,
  StopTimer,
  SwitchTimer,
  UpdateClient,
  UpdateProject,
  UpdateTask,
  ToggleFavorite,
  SetBillingTerm,
  PreviewBilling,
} from '@obt/application';
import type {
  CompleteOnboardingInput,
  CreateClientInput,
  CreateProjectInput,
  CreateTaskInput,
  EditClientInput,
  PlanningEditInput,
  ToggleFavoriteInput,
  SetBillingTermInput,
  BillingPreviewInput,
  EntityArchiveInput,
  SetEntityStatusInput,
  StartTimerInput,
  ManualTimeEntryInput,
  EditTimeEntryInput,
  GetTimeReportInput,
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
} from '@obt/db-sqlite';
import { IPC } from '../shared/ipc';
import { serializeReportCsv } from '@obt/import-export';

class SystemClock implements Clock {
  public now(): Date {
    return new Date();
  }
  public monotonicMilliseconds(): number {
    return performance.now();
  }
}
class CryptoIdGenerator implements IdGenerator {
  public generate(): string {
    return randomUUID();
  }
}
class SystemTimeZoneProvider implements TimeZoneProvider {
  public current(): { readonly timeZone: string; readonly utcOffsetMinutes: number } {
    const now = new Date();
    return {
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      utcOffsetMinutes: -now.getTimezoneOffset(),
    };
  }
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;

function getMigrationsDirectory(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'migrations')
    : resolve(app.getAppPath(), '../../packages/db-sqlite/migrations');
}

function getTrayIconPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'tray-icon.png')
    : join(app.getAppPath(), 'build/tray-icon.png');
}

function showMainWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTray(): void {
  const icon = nativeImage.createFromPath(getTrayIconPath());
  tray = new Tray(icon);
  tray.setToolTip('OB-Tracker');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open OB-Tracker', click: showMainWindow },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.on('double-click', showMainWindow);
}

async function createWindow(): Promise<BrowserWindow> {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 980,
    minHeight: 640,
    show: false,
    backgroundColor: '#F7F8FC',
    title: 'OB-Tracker',
    webPreferences: {
      preload: join(app.getAppPath(), 'dist/preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  window.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      window.hide();
    }
  });
  window.once('ready-to-show', () => window.show());

  if (app.isPackaged) await window.loadFile(join(app.getAppPath(), 'dist/renderer/index.html'));
  else await window.loadURL('http://127.0.0.1:5173');

  return window;
}

async function start(): Promise<void> {
  await app.whenReady();

  const db = openDatabase(join(app.getPath('userData'), 'ob-tracker.sqlite'));
  migrateDatabase(db, getMigrationsDirectory());

  const workers = new SqliteWorkerRepository(db);
  const clients = new SqliteClientRepository(db);
  const projects = new SqliteProjectRepository(db);
  const tasks = new SqliteTaskRepository(db);
  const favorites = new SqliteFavoriteRepository(db);
  const billingTerms = new SqliteBillingTermRepository(db);
  const entries = new SqliteTimeEntryRepository(db);
  const settings = new SqliteSettingsRepository(db);
  const unitOfWork = new SqliteUnitOfWork(db);
  const clock = new SystemClock();
  const ids = new CryptoIdGenerator();
  const timeZone = new SystemTimeZoneProvider();
  const getBootstrapState = new GetBootstrapState(workers, settings);
  const completeOnboarding = new CompleteOnboarding(workers, settings, unitOfWork, clock, ids);
  const getTrackerState = new GetTrackerState(
    workers,
    clients,
    projects,
    tasks,
    favorites,
    billingTerms,
    entries,
    clock,
  );
  const getDailyHistory = new GetDailyHistory(workers, entries, timeZone);
  const getTimeReport = new GetTimeReport(
    workers,
    clients,
    projects,
    tasks,
    entries,
    billingTerms,
    timeZone,
  );
  const createClient = new CreateClient(clients, billingTerms, settings, unitOfWork, clock, ids);
  const createProject = new CreateProject(clients, projects, clock, ids);
  const createTask = new CreateTask(clients, projects, tasks, clock, ids);
  const updateClient = new UpdateClient(clients, clock);
  const updateProject = new UpdateProject(projects, clock);
  const updateTask = new UpdateTask(tasks, clock);
  const setBillingTerm = new SetBillingTerm(
    clients,
    projects,
    tasks,
    billingTerms,
    unitOfWork,
    clock,
    ids,
  );
  const previewBilling = new PreviewBilling(clients, projects, tasks, billingTerms);
  const toggleFavorite = new ToggleFavorite(
    workers,
    clients,
    projects,
    tasks,
    favorites,
    clock,
    ids,
  );
  const setClientArchived = new SetClientArchived(workers, clients, entries, clock);
  const restoreClient = new RestoreClient(clients, clock);
  const setProjectArchived = new SetProjectArchived(workers, projects, entries, clock);
  const restoreProject = new RestoreProject(clients, projects, clock);
  const setTaskArchived = new SetTaskArchived(workers, tasks, entries, clock);
  const restoreTask = new RestoreTask(clients, projects, tasks, clock);
  const setProjectStatus = new SetProjectStatus(workers, projects, entries, clock);
  const setTaskStatus = new SetTaskStatus(workers, clients, projects, tasks, entries, clock);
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
    timeZone,
    ids,
  );
  const stopTimer = new StopTimer(workers, entries, unitOfWork, clock, timeZone);
  const switchTimer = new SwitchTimer(startTimer);
  const timerMonitor = new MonitorActiveTimer(
    workers,
    entries,
    settings,
    unitOfWork,
    clock,
    timeZone,
  );
  timerMonitor.check();
  const timerMonitorHandle = setInterval(() => {
    try {
      timerMonitor.check();
    } catch (error) {
      console.error('Failed to monitor the active timer', error);
    }
  }, 5_000);
  const createManualTimeEntry = new CreateManualTimeEntry(
    workers,
    clients,
    projects,
    tasks,
    billingTerms,
    entries,
    settings,
    unitOfWork,
    clock,
    timeZone,
    ids,
  );
  const editTimeEntry = new EditTimeEntry(workers, entries, settings, unitOfWork, clock, timeZone);

  ipcMain.handle(IPC.bootstrapGet, () => getBootstrapState.execute());
  ipcMain.handle(IPC.onboardingComplete, (_event, input: unknown) =>
    completeOnboarding.execute(input as CompleteOnboardingInput),
  );
  ipcMain.handle(IPC.trackerGet, () => getTrackerState.execute());
  ipcMain.handle(IPC.historyGetDay, (_event, date: unknown) =>
    getDailyHistory.execute(date as string),
  );
  ipcMain.handle(IPC.reportGet, (_event, input: unknown) =>
    getTimeReport.execute(input as GetTimeReportInput),
  );
  ipcMain.handle(IPC.reportExportCsv, async (_event, input: unknown) => {
    const report = getTimeReport.execute(input as GetTimeReportInput);
    const csv = serializeReportCsv({
      entries: report.entries,
      fixedContracts: report.fixedContracts,
    });
    const options = {
      title: 'Export report CSV',
      defaultPath: join(
        app.getPath('downloads'),
        `ob-tracker-report-${report.startDate}-${report.endDate}.csv`,
      ),
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    };
    const result = mainWindow
      ? await dialog.showSaveDialog(mainWindow, options)
      : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return false;
    await writeFile(result.filePath, csv, 'utf8');
    return true;
  });
  ipcMain.handle(IPC.clientCreate, (_event, input: unknown) => {
    createClient.execute(input as CreateClientInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.projectCreate, (_event, input: unknown) => {
    createProject.execute(input as CreateProjectInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.taskCreate, (_event, input: unknown) => {
    createTask.execute(input as CreateTaskInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.clientUpdate, (_event, input: unknown) => {
    updateClient.execute(input as EditClientInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.clientArchive, (_event, input: unknown) => {
    setClientArchived.execute(input as EntityArchiveInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.clientRestore, (_event, input: unknown) => {
    restoreClient.execute(input as EntityArchiveInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.projectUpdate, (_event, input: unknown) => {
    updateProject.execute(input as PlanningEditInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.projectStatus, (_event, input: unknown) => {
    setProjectStatus.execute(input as SetEntityStatusInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.projectArchive, (_event, input: unknown) => {
    setProjectArchived.execute(input as EntityArchiveInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.projectRestore, (_event, input: unknown) => {
    restoreProject.execute(input as EntityArchiveInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.taskUpdate, (_event, input: unknown) => {
    updateTask.execute(input as PlanningEditInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.taskStatus, (_event, input: unknown) => {
    setTaskStatus.execute(input as SetEntityStatusInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.taskArchive, (_event, input: unknown) => {
    setTaskArchived.execute(input as EntityArchiveInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.taskRestore, (_event, input: unknown) => {
    restoreTask.execute(input as EntityArchiveInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.favoriteToggle, (_event, input: unknown) => {
    toggleFavorite.execute(input as ToggleFavoriteInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.billingSetTerm, (_event, input: unknown) => {
    setBillingTerm.execute(input as SetBillingTermInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.billingPreview, (_event, input: unknown) =>
    previewBilling.execute(input as BillingPreviewInput),
  );
  ipcMain.handle(IPC.timerStart, (_event, input: unknown) => {
    startTimer.execute(input as StartTimerInput);
    timerMonitor.check();
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.timerSwitch, (_event, input: unknown) => {
    switchTimer.execute(input as StartTimerInput);
    timerMonitor.check();
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.timerStop, () => {
    stopTimer.execute();
    timerMonitor.check();
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.timeEntryCreate, (_event, input: unknown) => {
    createManualTimeEntry.execute(input as ManualTimeEntryInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.timeEntryEdit, (_event, input: unknown) => {
    editTimeEntry.execute(input as EditTimeEntryInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.windowHide, () => mainWindow?.hide());

  mainWindow = await createWindow();
  createTray();

  const configuredShortcut = settings.get().globalShortcut;
  if (configuredShortcut) {
    const registered = globalShortcut.register(configuredShortcut, () => {
      if (!mainWindow) return;
      if (mainWindow.isVisible()) mainWindow.hide();
      else showMainWindow();
    });
    if (!registered) console.warn(`Global shortcut could not be registered: ${configuredShortcut}`);
  }

  app.on('activate', showMainWindow);
  app.on('before-quit', () => {
    isQuitting = true;
  });
  app.on('will-quit', () => {
    clearInterval(timerMonitorHandle);
    globalShortcut.unregisterAll();
    db.close();
  });
}

void start().catch((error: unknown) => {
  console.error('Failed to start OB-Tracker', error);
  app.quit();
});
