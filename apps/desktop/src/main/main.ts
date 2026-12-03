import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  powerMonitor,
  Tray,
} from 'electron';
import type { MessageBoxOptions, OpenDialogOptions, SaveDialogOptions } from 'electron';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, extname, join, resolve } from 'node:path';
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
  DeleteTimeEntry,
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
  StopTimerAt,
  UpdateDesktopPreferences,
  UpdateBackupPreferences,
  ExportPortableData,
  ImportPortableData,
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
  DeleteTimeEntryInput,
  GetTimeReportInput,
  UpdateDesktopPreferencesInput,
  UpdateBackupPreferencesInput,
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
} from '@obt/db-sqlite';
import { IPC } from '../shared/ipc';
import { serializeReportCsv } from '@obt/import-export';
import { NativeObtrackerCodec } from '@obt/import-export/native';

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
const pendingPortableArchivePaths: string[] = [];
let portableArchiveImportHandler: ((filePath: string) => Promise<void>) | null = null;
let portableArchiveDrain: Promise<void> | null = null;

function enqueuePortableArchive(filePath: string): void {
  if (extname(filePath).toLowerCase() !== '.obtracker') return;
  const normalizedPath = resolve(filePath);
  if (!pendingPortableArchivePaths.includes(normalizedPath))
    pendingPortableArchivePaths.push(normalizedPath);
  drainPortableArchivePaths();
}

function drainPortableArchivePaths(): Promise<void> {
  if (!portableArchiveImportHandler) return Promise.resolve();
  if (portableArchiveDrain) return portableArchiveDrain;
  const drain = (async () => {
    while (pendingPortableArchivePaths.length > 0) {
      const filePath = pendingPortableArchivePaths.shift();
      if (!filePath) continue;
      try {
        await portableArchiveImportHandler?.(filePath);
      } catch (error) {
        await showAppMessageBox({
          type: 'error',
          title: 'Could not import portable data',
          message:
            error instanceof Error ? error.message : 'The selected archive could not be imported.',
        });
      }
    }
  })();
  const scheduledDrain = drain.finally(() => {
    portableArchiveDrain = null;
    if (pendingPortableArchivePaths.length > 0) void drainPortableArchivePaths();
  });
  portableArchiveDrain = scheduledDrain;
  return scheduledDrain;
}

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  enqueuePortableArchive(filePath);
});

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (hasSingleInstanceLock) {
  const initialArchivePath = process.argv
    .slice(1)
    .find((argument) => extname(argument).toLowerCase() === '.obtracker');
  if (initialArchivePath) enqueuePortableArchive(initialArchivePath);
  app.on('second-instance', (_event, commandLine) => {
    const archivePath = commandLine.find(
      (argument) => extname(argument).toLowerCase() === '.obtracker',
    );
    if (archivePath) enqueuePortableArchive(archivePath);
    showMainWindow();
  });
} else {
  app.quit();
}

function getMigrationsDirectory(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'migrations')
    : resolve(app.getAppPath(), '../../packages/db-sqlite/migrations');
}

function getTrayIconPath(): string {
  const filename = process.platform === 'darwin' ? 'tray-icon-template.png' : 'tray-icon.png';
  return app.isPackaged
    ? join(process.resourcesPath, filename)
    : join(app.getAppPath(), 'build', filename);
}

function showMainWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function openTimerView(): void {
  showMainWindow();
  mainWindow?.webContents.send(IPC.navigationOpenTimer);
}

function sendTimerStateChanged(): void {
  mainWindow?.webContents.send(IPC.timerStateChanged);
}

function showAppMessageBox(options: MessageBoxOptions) {
  return mainWindow ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options);
}

function registerGlobalShortcut(shortcut: string | null, onTrigger: () => void): string | null {
  globalShortcut.unregisterAll();
  if (!shortcut) return null;
  try {
    return globalShortcut.register(shortcut, onTrigger)
      ? null
      : 'The shortcut is already in use or is not supported by the operating system.';
  } catch (error) {
    return error instanceof Error ? error.message : 'The shortcut is invalid or unavailable.';
  }
}

function createTray(hasActiveTimer: () => boolean, stopActiveTimer: () => void): () => void {
  const icon = nativeImage.createFromPath(getTrayIconPath());
  if (icon.isEmpty()) throw new Error(`Could not load tray icon: ${getTrayIconPath()}`);
  if (process.platform === 'darwin') icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip('OB-Tracker');
  const updateMenu = () =>
    tray?.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open Timer', click: openTimerView },
        { label: 'Stop active timer', enabled: hasActiveTimer(), click: stopActiveTimer },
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
  updateMenu();
  tray.on('double-click', showMainWindow);
  return updateMenu;
}

async function createWindow(shouldMinimizeToTray: () => boolean): Promise<BrowserWindow> {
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
    if (isQuitting) return;
    if (shouldMinimizeToTray()) {
      event.preventDefault();
      window.hide();
    } else {
      isQuitting = true;
      app.quit();
    }
  });
  window.once('ready-to-show', () => window.show());

  if (app.isPackaged) await window.loadFile(join(app.getAppPath(), 'dist/renderer/index.html'));
  else await window.loadURL('http://127.0.0.1:5173');

  return window;
}

async function start(): Promise<void> {
  await app.whenReady();

  const userDataDirectory = app.getPath('userData');
  const databasePath = join(userDataDirectory, 'ob-tracker.sqlite');
  const restoreStagePath = join(userDataDirectory, '.ob-tracker-restore-stage.sqlite');
  const restoreMarkerPath = join(userDataDirectory, '.ob-tracker-restore.json');
  const restoreRollbackPath = join(userDataDirectory, '.ob-tracker-restore-rollback.sqlite');
  const interruptedRestore = await recoverInterruptedSqliteRestore(
    databasePath,
    restoreStagePath,
    restoreRollbackPath,
    restoreMarkerPath,
  );
  if (interruptedRestore === 'none') {
    await rm(restoreStagePath, { force: true });
    await rm(restoreRollbackPath, { force: true });
    await rm(`${restoreMarkerPath}.partial`, { force: true });
  } else {
    await rm(restoreRollbackPath, { force: true });
  }
  const db = openDatabase(databasePath);
  let databaseOpen = true;
  migrateDatabase(db, getMigrationsDirectory());

  const workers = new SqliteWorkerRepository(db);
  const clients = new SqliteClientRepository(db);
  const projects = new SqliteProjectRepository(db);
  const tasks = new SqliteTaskRepository(db);
  const favorites = new SqliteFavoriteRepository(db);
  const billingTerms = new SqliteBillingTermRepository(db);
  const entries = new SqliteTimeEntryRepository(db);
  const settings = new SqliteSettingsRepository(db);
  const backupHistory = new SqliteBackupHistoryRepository(db);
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
  const deleteTimeEntry = new DeleteTimeEntry(workers, entries, unitOfWork);
  const stopTimerAt = new StopTimerAt(workers, entries, unitOfWork, clock, timeZone);
  const updateDesktopPreferences = new UpdateDesktopPreferences(settings);
  const updateBackupPreferences = new UpdateBackupPreferences(settings);
  const portableTransferRepository = new SqlitePortableTransferRepository(db);
  const portableCodec = new NativeObtrackerCodec();
  const exportPortableData = new ExportPortableData(
    portableTransferRepository,
    portableCodec,
    clock,
    ids,
    app.getVersion(),
  );
  const importPortableData = new ImportPortableData(portableTransferRepository, portableCodec);

  async function importPortableArchive(sourceFilename: string) {
    const fileInfo = await stat(sourceFilename);
    if (!fileInfo.isFile() || fileInfo.size > 250 * 1024 * 1024)
      throw new Error('The selected archive is not a regular file or exceeds 250 MB.');
    const bytes = await readFile(sourceFilename);
    const preview = importPortableData.preview(bytes);
    const confirmOptions = {
      type: 'question' as const,
      title: 'Import portable data?',
      message: `Import ${preview.recordCount} shared records from ${basename(sourceFilename)}?`,
      detail: `Worker: ${preview.workerName}. Identical IDs are skipped. Conflicting IDs, a different Worker, damaged data, or overlaps abort the entire import. Local settings, favorites and backup history are not imported.`,
      buttons: ['Cancel', 'Import records'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    const confirmation = mainWindow
      ? await dialog.showMessageBox(mainWindow, confirmOptions)
      : await dialog.showMessageBox(confirmOptions);
    if (confirmation.response !== 1) return null;
    const result = importPortableData.execute(bytes, basename(sourceFilename));
    return { ...result, filename: basename(sourceFilename) };
  }

  portableArchiveImportHandler = async (filePath) => {
    const result = await importPortableArchive(filePath);
    if (result && mainWindow) mainWindow.webContents.send(IPC.portableImportComplete);
  };
  await drainPortableArchivePaths();

  async function createBackup(kind: 'regular' | 'pre-restore' = 'regular') {
    const preferences = settings.get();
    const directory = resolve(preferences.backupDirectory ?? join(userDataDirectory, 'backups'));
    await mkdir(directory, { recursive: true });
    const prefix = kind === 'regular' ? 'ob-tracker' : 'pre-restore';
    const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
    const filename = `${prefix}-${stamp}-${randomUUID()}.sqlite`;
    const filePath = join(directory, filename);
    const inspection = await createSqliteBackup(db, filePath);
    const record = {
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      path: filePath,
      sizeBytes: inspection.sizeBytes,
      integrityStatus: 'ok' as const,
      schemaVersion: inspection.schemaVersion,
      appVersion: app.getVersion(),
    };
    try {
      backupHistory.add(record);
    } catch (error) {
      await rm(filePath, { force: true });
      throw error;
    }

    if (kind === 'regular') {
      const matching = backupHistory
        .list()
        .filter(
          (entry) =>
            resolve(dirname(entry.path)) === directory &&
            basename(entry.path).startsWith('ob-tracker-'),
        );
      for (const entry of matching.slice(preferences.backupRetentionCount)) {
        await rm(entry.path, { force: true });
        backupHistory.delete(entry.id);
      }
    } else {
      const previousSafetyCopies = backupHistory
        .list()
        .filter(
          (entry) =>
            resolve(dirname(entry.path)) === directory &&
            basename(entry.path).startsWith('pre-restore-') &&
            entry.id !== record.id,
        );
      for (const entry of previousSafetyCopies) {
        await rm(entry.path, { force: true });
        backupHistory.delete(entry.id);
      }
    }
    return { ...record, filename };
  }

  async function backupReminderDue(): Promise<boolean> {
    if (!workers.getLocal()) return false;
    const preferences = settings.get();
    if (
      preferences.backupReminderSnoozedUntil &&
      Date.parse(preferences.backupReminderSnoozedUntil) > Date.now()
    )
      return false;
    for (const entry of backupHistory.list()) {
      if (entry.integrityStatus !== 'ok') continue;
      try {
        await inspectSqliteBackup(entry.path);
        return (
          Date.now() - Date.parse(entry.createdAt) >= preferences.backupReminderDays * 86_400_000
        );
      } catch {
        // A missing or damaged file does not satisfy the local backup reminder.
      }
    }
    return true;
  }

  function snoozeBackupReminder(): void {
    const until = new Date(Date.now() + 86_400_000).toISOString();
    settings.update({ ...settings.get(), backupReminderSnoozedUntil: until });
  }

  async function promptBackupReminder(): Promise<void> {
    if (!(await backupReminderDue())) return;
    const result = await showAppMessageBox({
      type: 'question',
      title: 'Create a local backup',
      message: 'It is time to protect your OB-Tracker data.',
      detail: `Your backup reminder interval is ${settings.get().backupReminderDays} days. Backups remain on this device or in the folder you selected.`,
      buttons: ['Create backup', 'Remind me tomorrow'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (result.response === 0) {
      try {
        const backup = await createBackup();
        settings.update({ ...settings.get(), backupReminderSnoozedUntil: null });
        await showAppMessageBox({
          type: 'info',
          title: 'Backup created',
          message: backup.filename,
          detail: `Integrity check passed. ${backup.sizeBytes.toLocaleString()} bytes saved.`,
        });
      } catch (error) {
        await showAppMessageBox({
          type: 'error',
          title: 'Backup failed',
          message: error instanceof Error ? error.message : 'OB-Tracker could not create a backup.',
        });
      }
    } else {
      snoozeBackupReminder();
    }
  }

  let idleEpisode: { readonly entryId: string; readonly idleStartedAt: Date } | null = null;
  let idleDialogOpen = false;
  let suspendedAt: Date | null = null;

  function activeEntry() {
    const worker = workers.getLocal();
    return worker ? entries.getActive(worker.id) : null;
  }

  function hasActiveTimer(): boolean {
    return activeEntry() !== null;
  }

  function stopActiveTimer(): void {
    if (!hasActiveTimer()) return;
    try {
      stopTimer.execute();
      timerMonitor.check({ suppressClockDrift: true });
      sendTimerStateChanged();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to stop the timer.';
      void showAppMessageBox({
        type: 'error',
        title: 'Timer could not be stopped',
        message,
      });
    }
  }

  function onGlobalShortcut(): void {
    if (hasActiveTimer()) stopActiveTimer();
    else openTimerView();
  }

  function checkIdle(): boolean {
    const active = activeEntry();
    const preferences = settings.get();
    if (!active || !preferences.idleDetectionEnabled) {
      idleEpisode = null;
      return false;
    }
    if (idleEpisode && idleEpisode.entryId !== active.id) idleEpisode = null;

    const idleSeconds = powerMonitor.getSystemIdleTime();
    if (!idleEpisode && idleSeconds >= preferences.idleThresholdSeconds) {
      const inferredIdleStart = clock.now().getTime() - idleSeconds * 1_000;
      const earliestValidEnd = new Date(active.startedAt).getTime() + 1;
      idleEpisode = {
        entryId: active.id,
        idleStartedAt: new Date(Math.max(inferredIdleStart, earliestValidEnd)),
      };
    }
    if (!idleEpisode) return false;
    if (idleDialogOpen || idleSeconds >= preferences.idleThresholdSeconds) return true;

    const episode = idleEpisode;
    idleDialogOpen = true;
    showMainWindow();
    void showAppMessageBox({
      type: 'question',
      title: 'Resolve idle time',
      message: 'OB-Tracker detected a long idle period while your timer was running.',
      detail: `The timer started at ${new Date(active.startedAt).toLocaleString()}. Choose whether to keep the time after ${episode.idleStartedAt.toLocaleString()}.`,
      buttons: ['End at idle start', 'Remove idle gap and continue', 'Keep all time'],
      defaultId: 2,
      cancelId: 2,
      noLink: true,
    })
      .then(({ response }) => {
        const current = activeEntry();
        if (response === 0 && current?.id === episode.entryId) {
          stopTimerAt.execute({
            activeEntryId: episode.entryId,
            endedAt: episode.idleStartedAt.toISOString(),
          });
          sendTimerStateChanged();
        } else if (response === 1 && current?.id === episode.entryId) {
          startTimer.execute(
            {
              projectId: current.projectId,
              taskId: current.taskId,
              note: current.note,
            },
            { switchCurrent: true, closeCurrentAt: episode.idleStartedAt },
          );
          sendTimerStateChanged();
        } else {
          const result = timerMonitor.check({ suppressClockDrift: true });
          if (result === 'auto_stopped' || result === 'clock_changed') sendTimerStateChanged();
        }
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : 'Idle time could not be resolved.';
        void showAppMessageBox({
          type: 'error',
          title: 'Idle resolution failed',
          message,
        });
      })
      .finally(() => {
        idleDialogOpen = false;
        idleEpisode = null;
      });
    return true;
  }

  const onSystemSuspend = () => {
    if (activeEntry()) suspendedAt = clock.now();
  };
  const onSystemResume = () => {
    try {
      const resumedAt = clock.now();
      const active = activeEntry();
      const preferences = settings.get();
      if (
        suspendedAt &&
        active &&
        preferences.idleDetectionEnabled &&
        resumedAt.getTime() - suspendedAt.getTime() >= preferences.idleThresholdSeconds * 1_000
      ) {
        idleEpisode = { entryId: active.id, idleStartedAt: suspendedAt };
      }
      suspendedAt = null;
      const result = timerMonitor.check({ suppressClockDrift: true });
      if (result === 'auto_stopped' || result === 'clock_changed') sendTimerStateChanged();
      checkIdle();
    } catch (error) {
      suspendedAt = null;
      console.error('Failed to handle system resume', error);
      void showAppMessageBox({
        type: 'error',
        title: 'Timer recovery failed',
        message:
          error instanceof Error ? error.message : 'The timer could not be checked after resume.',
      });
    }
  };
  powerMonitor.on('suspend', onSystemSuspend);
  powerMonitor.on('resume', onSystemResume);

  let updateTrayMenu = () => {};
  const timerMonitorHandle = setInterval(() => {
    const idleIsBeingHandled = checkIdle();
    try {
      const result = timerMonitor.check({ suppressClockDrift: idleIsBeingHandled });
      if (result === 'auto_stopped' || result === 'clock_changed') sendTimerStateChanged();
    } catch (error) {
      console.error('Failed to monitor the active timer', error);
    }
    updateTrayMenu();
  }, 5_000);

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
    const options: SaveDialogOptions = {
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
  ipcMain.handle(IPC.portableExport, async () => {
    const bytes = Buffer.from(exportPortableData.execute());
    const defaultPath = join(
      app.getPath('documents'),
      `ob-tracker-export-${new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')}.obtracker`,
    );
    const options: SaveDialogOptions = {
      title: 'Export portable OB-Tracker data',
      defaultPath,
      filters: [{ name: 'OB-Tracker archive', extensions: ['obtracker'] }],
    };
    const result = mainWindow
      ? await dialog.showSaveDialog(mainWindow, options)
      : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return false;
    await writeFile(result.filePath, bytes);
    return true;
  });
  ipcMain.handle(IPC.portableImport, async () => {
    const options: OpenDialogOptions = {
      title: 'Import portable OB-Tracker data',
      filters: [{ name: 'OB-Tracker archive', extensions: ['obtracker'] }],
      properties: ['openFile'],
    };
    const selection = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    const sourceFilename = selection.filePaths[0];
    if (selection.canceled || !sourceFilename) return null;
    return importPortableArchive(sourceFilename);
  });
  ipcMain.handle(IPC.desktopPreferencesUpdate, (_event, input: unknown) => {
    const updated = updateDesktopPreferences.execute(input as UpdateDesktopPreferencesInput);
    const shortcutError = registerGlobalShortcut(updated.globalShortcut, onGlobalShortcut);
    return { settings: updated, shortcutError };
  });
  ipcMain.handle(IPC.backupList, async () => ({
    backups: backupHistory.list().map((entry) => ({
      id: entry.id,
      filename: basename(entry.path),
      createdAt: entry.createdAt,
      sizeBytes: entry.sizeBytes,
      integrityStatus: entry.integrityStatus,
      schemaVersion: entry.schemaVersion,
      appVersion: entry.appVersion,
    })),
    reminderDue: await backupReminderDue(),
  }));
  ipcMain.handle(IPC.backupCreate, async () => {
    const backup = await createBackup();
    settings.update({ ...settings.get(), backupReminderSnoozedUntil: null });
    return {
      id: backup.id,
      filename: backup.filename,
      createdAt: backup.createdAt,
      sizeBytes: backup.sizeBytes,
      integrityStatus: backup.integrityStatus,
      schemaVersion: backup.schemaVersion,
      appVersion: backup.appVersion,
    };
  });
  ipcMain.handle(IPC.backupChooseDirectory, async () => {
    const current = settings.get().backupDirectory ?? join(userDataDirectory, 'backups');
    const options: OpenDialogOptions = {
      title: 'Choose local backup folder',
      defaultPath: current,
      properties: ['openDirectory', 'createDirectory'],
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return null;
    const updated = updateBackupPreferences.execute({
      backupReminderDays: settings.get().backupReminderDays,
      backupRetentionCount: settings.get().backupRetentionCount,
      backupDirectory: result.filePaths[0],
    });
    return updated;
  });
  ipcMain.handle(IPC.backupResetDirectory, () =>
    updateBackupPreferences.execute({
      backupReminderDays: settings.get().backupReminderDays,
      backupRetentionCount: settings.get().backupRetentionCount,
      backupDirectory: null,
    }),
  );
  ipcMain.handle(IPC.backupPreferencesUpdate, (_event, input: unknown) => {
    const preferences = input as Pick<
      UpdateBackupPreferencesInput,
      'backupReminderDays' | 'backupRetentionCount'
    >;
    return updateBackupPreferences.execute({
      ...preferences,
      backupDirectory: settings.get().backupDirectory,
    });
  });
  ipcMain.handle(IPC.backupRestore, async () => {
    const openOptions: OpenDialogOptions = {
      title: 'Select an OB-Tracker SQLite backup',
      defaultPath: settings.get().backupDirectory ?? join(userDataDirectory, 'backups'),
      filters: [{ name: 'SQLite backup', extensions: ['sqlite', 'db'] }],
      properties: ['openFile'],
    };
    const selection = mainWindow
      ? await dialog.showOpenDialog(mainWindow, openOptions)
      : await dialog.showOpenDialog(openOptions);
    const selectedPath = selection.filePaths[0];
    if (selection.canceled || !selectedPath) return false;
    if (resolve(selectedPath) === resolve(databasePath))
      throw new Error('Choose a backup file, not the currently open database.');
    const selected = await inspectSqliteBackup(selectedPath);
    const currentSchema = db
      .prepare('SELECT MAX(version) AS version FROM schema_migrations')
      .get() as { version: number | null };
    if (selected.schemaVersion > (currentSchema.version ?? 0))
      throw new Error('This backup was created by a newer OB-Tracker database version.');
    const confirmOptions = {
      type: 'warning' as const,
      title: 'Restore local data?',
      message: 'Restoring replaces the current local records with the selected backup.',
      detail:
        'OB-Tracker will first save the current database as a pre-restore backup, then restart to complete the restore.',
      buttons: ['Cancel', 'Restore and restart'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    const confirmation = mainWindow
      ? await dialog.showMessageBox(mainWindow, confirmOptions)
      : await dialog.showMessageBox(confirmOptions);
    if (confirmation.response !== 1) return false;

    await createBackup('pre-restore');
    await createSqliteBackup(db, restoreRollbackPath);
    await cloneSqliteBackup(selectedPath, restoreStagePath);
    mergeLocalBackupHistory(db, restoreStagePath);
    db.close();
    databaseOpen = false;
    try {
      await installSqliteRestore(
        databasePath,
        restoreStagePath,
        restoreRollbackPath,
        restoreMarkerPath,
      );
    } catch (error) {
      console.error('Database restore failed; the prior database was recovered.', error);
      await showAppMessageBox({
        type: 'error',
        title: 'Restore could not be completed',
        message: 'The previous database was recovered. OB-Tracker will restart now.',
      });
      app.relaunch();
      app.exit(0);
      return false;
    }
    app.relaunch();
    app.exit(0);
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
  ipcMain.handle(IPC.timeEntryDelete, (_event, input: unknown) => {
    deleteTimeEntry.execute(input as DeleteTimeEntryInput);
    return getTrackerState.execute();
  });
  ipcMain.handle(IPC.windowHide, () => mainWindow?.hide());

  mainWindow = await createWindow(() => settings.get().minimizeToTray);
  showMainWindow();
  updateTrayMenu = createTray(hasActiveTimer, stopActiveTimer);
  const shortcutError = registerGlobalShortcut(settings.get().globalShortcut, onGlobalShortcut);
  if (shortcutError) {
    await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Global shortcut unavailable',
      message: shortcutError,
      detail: 'Open Settings to choose another shortcut or disable it.',
    });
  }

  if (interruptedRestore !== 'none') {
    await showAppMessageBox({
      type: 'info',
      title: 'Database recovery completed',
      message:
        interruptedRestore === 'completed'
          ? 'The requested backup restore was completed after restarting OB-Tracker.'
          : 'An interrupted restore was rolled back. Your previous local database is available.',
    });
  }
  await promptBackupReminder();

  app.on('activate', showMainWindow);
  app.on('before-quit', () => {
    isQuitting = true;
  });
  app.on('will-quit', () => {
    clearInterval(timerMonitorHandle);
    powerMonitor.off('suspend', onSystemSuspend);
    powerMonitor.off('resume', onSystemResume);
    globalShortcut.unregisterAll();
    if (databaseOpen) {
      db.close();
      databaseOpen = false;
    }
  });
}

if (hasSingleInstanceLock) {
  void start().catch((error: unknown) => {
    console.error('Failed to start OB-Tracker', error);
    app.quit();
  });
}
