import { contextBridge, ipcRenderer } from 'electron';
import type { ObTrackerDesktopApi } from '../shared/ipc';
import { IPC } from '../shared/ipc';

const api: ObTrackerDesktopApi = {
  getBootstrapState: () => ipcRenderer.invoke(IPC.bootstrapGet),
  completeOnboarding: (input) => ipcRenderer.invoke(IPC.onboardingComplete, input),
  getTrackerState: () => ipcRenderer.invoke(IPC.trackerGet),
  createClient: (input) => ipcRenderer.invoke(IPC.clientCreate, input),
  createProject: (input) => ipcRenderer.invoke(IPC.projectCreate, input),
  createTask: (input) => ipcRenderer.invoke(IPC.taskCreate, input),
  updateClient: (input) => ipcRenderer.invoke(IPC.clientUpdate, input),
  archiveClient: (input) => ipcRenderer.invoke(IPC.clientArchive, input),
  restoreClient: (input) => ipcRenderer.invoke(IPC.clientRestore, input),
  updateProject: (input) => ipcRenderer.invoke(IPC.projectUpdate, input),
  setProjectStatus: (input) => ipcRenderer.invoke(IPC.projectStatus, input),
  archiveProject: (input) => ipcRenderer.invoke(IPC.projectArchive, input),
  restoreProject: (input) => ipcRenderer.invoke(IPC.projectRestore, input),
  updateTask: (input) => ipcRenderer.invoke(IPC.taskUpdate, input),
  setTaskStatus: (input) => ipcRenderer.invoke(IPC.taskStatus, input),
  archiveTask: (input) => ipcRenderer.invoke(IPC.taskArchive, input),
  restoreTask: (input) => ipcRenderer.invoke(IPC.taskRestore, input),
  toggleFavorite: (input) => ipcRenderer.invoke(IPC.favoriteToggle, input),
  setBillingTerm: (input) => ipcRenderer.invoke(IPC.billingSetTerm, input),
  previewBilling: (input) => ipcRenderer.invoke(IPC.billingPreview, input),
  startTimer: (input) => ipcRenderer.invoke(IPC.timerStart, input),
  switchTimer: (input) => ipcRenderer.invoke(IPC.timerSwitch, input),
  stopTimer: () => ipcRenderer.invoke(IPC.timerStop),
  createManualTimeEntry: (input) => ipcRenderer.invoke(IPC.timeEntryCreate, input),
  editTimeEntry: (input) => ipcRenderer.invoke(IPC.timeEntryEdit, input),
  deleteTimeEntry: (input) => ipcRenderer.invoke(IPC.timeEntryDelete, input),
  getDailyHistory: (date) => ipcRenderer.invoke(IPC.historyGetDay, date),
  getTimeReport: (input) => ipcRenderer.invoke(IPC.reportGet, input),
  exportTimeReportCsv: (input) => ipcRenderer.invoke(IPC.reportExportCsv, input),
  updateDesktopPreferences: (input) => ipcRenderer.invoke(IPC.desktopPreferencesUpdate, input),
  onTimerStateChanged: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(IPC.timerStateChanged, handler);
    return () => ipcRenderer.removeListener(IPC.timerStateChanged, handler);
  },
  onPortableImportComplete: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(IPC.portableImportComplete, handler);
    return () => ipcRenderer.removeListener(IPC.portableImportComplete, handler);
  },
  onOpenTimer: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(IPC.navigationOpenTimer, handler);
    return () => ipcRenderer.removeListener(IPC.navigationOpenTimer, handler);
  },
  getBackups: () => ipcRenderer.invoke(IPC.backupList),
  createBackup: () => ipcRenderer.invoke(IPC.backupCreate),
  chooseBackupDirectory: () => ipcRenderer.invoke(IPC.backupChooseDirectory),
  resetBackupDirectory: () => ipcRenderer.invoke(IPC.backupResetDirectory),
  exportPortableArchive: () => ipcRenderer.invoke(IPC.portableExport),
  importPortableArchive: () => ipcRenderer.invoke(IPC.portableImport),
  updateBackupPreferences: (input) => ipcRenderer.invoke(IPC.backupPreferencesUpdate, input),
  restoreBackup: () => ipcRenderer.invoke(IPC.backupRestore),
  hideWindow: () => ipcRenderer.invoke(IPC.windowHide),
};

contextBridge.exposeInMainWorld('obTracker', api);
