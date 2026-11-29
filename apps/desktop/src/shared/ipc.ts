import type {
  BootstrapState,
  CompleteOnboardingInput,
  CreateClientInput,
  CreateProjectInput,
  StartTimerInput,
  ManualTimeEntryInput,
  EditTimeEntryInput,
  DailyHistory,
  GetDailyHistoryInput,
  CreateTaskInput,
  EntityArchiveInput,
  SetEntityStatusInput,
  TrackerState,
  PlanningEditInput,
  ToggleFavoriteInput,
  EditClientInput,
  SetBillingTermInput,
  BillingPreviewInput,
  BillingPreview,
  GetTimeReportInput,
  UpdateDesktopPreferencesInput,
} from '@obt/application';
import type { TimeReport } from '@obt/contracts';
import type { AppSettings } from '@obt/settings';

export const IPC = {
  bootstrapGet: 'bootstrap:get',
  onboardingComplete: 'onboarding:complete',
  trackerGet: 'tracker:get',
  clientCreate: 'client:create',
  projectCreate: 'project:create',
  taskCreate: 'task:create',
  clientUpdate: 'client:update',
  clientArchive: 'client:archive',
  clientRestore: 'client:restore',
  projectUpdate: 'project:update',
  projectStatus: 'project:status',
  projectArchive: 'project:archive',
  projectRestore: 'project:restore',
  taskUpdate: 'task:update',
  taskStatus: 'task:status',
  taskArchive: 'task:archive',
  taskRestore: 'task:restore',
  favoriteToggle: 'favorite:toggle',
  billingSetTerm: 'billing:set-term',
  billingPreview: 'billing:preview',
  timerStart: 'timer:start',
  timerSwitch: 'timer:switch',
  timerStop: 'timer:stop',
  timeEntryCreate: 'time-entry:create',
  timeEntryEdit: 'time-entry:edit',
  historyGetDay: 'history:get-day',
  reportGet: 'report:get',
  reportExportCsv: 'report:export-csv',
  desktopPreferencesUpdate: 'desktop-preferences:update',
  timerStateChanged: 'timer:state-changed',
  navigationOpenTimer: 'navigation:open-timer',
  windowHide: 'window:hide',
} as const;

export interface ObTrackerDesktopApi {
  getBootstrapState(): Promise<BootstrapState>;
  completeOnboarding(input: CompleteOnboardingInput): Promise<BootstrapState>;
  getTrackerState(): Promise<TrackerState>;
  createClient(input: CreateClientInput): Promise<TrackerState>;
  createProject(input: CreateProjectInput): Promise<TrackerState>;
  createTask(input: CreateTaskInput): Promise<TrackerState>;
  updateClient(input: EditClientInput): Promise<TrackerState>;
  archiveClient(input: EntityArchiveInput): Promise<TrackerState>;
  restoreClient(input: EntityArchiveInput): Promise<TrackerState>;
  updateProject(input: PlanningEditInput): Promise<TrackerState>;
  setProjectStatus(input: SetEntityStatusInput): Promise<TrackerState>;
  archiveProject(input: EntityArchiveInput): Promise<TrackerState>;
  restoreProject(input: EntityArchiveInput): Promise<TrackerState>;
  updateTask(input: PlanningEditInput): Promise<TrackerState>;
  setTaskStatus(input: SetEntityStatusInput): Promise<TrackerState>;
  archiveTask(input: EntityArchiveInput): Promise<TrackerState>;
  restoreTask(input: EntityArchiveInput): Promise<TrackerState>;
  toggleFavorite(input: ToggleFavoriteInput): Promise<TrackerState>;
  setBillingTerm(input: SetBillingTermInput): Promise<TrackerState>;
  previewBilling(input: BillingPreviewInput): Promise<BillingPreview>;
  startTimer(input: StartTimerInput): Promise<TrackerState>;
  switchTimer(input: StartTimerInput): Promise<TrackerState>;
  stopTimer(): Promise<TrackerState>;
  createManualTimeEntry(input: ManualTimeEntryInput): Promise<TrackerState>;
  editTimeEntry(input: EditTimeEntryInput): Promise<TrackerState>;
  getDailyHistory(date: GetDailyHistoryInput): Promise<DailyHistory>;
  getTimeReport(input: GetTimeReportInput): Promise<TimeReport>;
  exportTimeReportCsv(input: GetTimeReportInput): Promise<boolean>;
  updateDesktopPreferences(input: UpdateDesktopPreferencesInput): Promise<{
    settings: AppSettings;
    shortcutError: string | null;
  }>;
  onTimerStateChanged(listener: () => void): () => void;
  onOpenTimer(listener: () => void): () => void;
  hideWindow(): Promise<void>;
}
