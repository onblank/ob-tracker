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
  TrackerState,
} from '@obt/application';

export const IPC = {
  bootstrapGet: 'bootstrap:get',
  onboardingComplete: 'onboarding:complete',
  trackerGet: 'tracker:get',
  clientCreate: 'client:create',
  projectCreate: 'project:create',
  timerStart: 'timer:start',
  timerSwitch: 'timer:switch',
  timerStop: 'timer:stop',
  timeEntryCreate: 'time-entry:create',
  timeEntryEdit: 'time-entry:edit',
  historyGetDay: 'history:get-day',
  windowHide: 'window:hide',
} as const;

export interface ObTrackerDesktopApi {
  getBootstrapState(): Promise<BootstrapState>;
  completeOnboarding(input: CompleteOnboardingInput): Promise<BootstrapState>;
  getTrackerState(): Promise<TrackerState>;
  createClient(input: CreateClientInput): Promise<TrackerState>;
  createProject(input: CreateProjectInput): Promise<TrackerState>;
  startTimer(input: StartTimerInput): Promise<TrackerState>;
  switchTimer(input: StartTimerInput): Promise<TrackerState>;
  stopTimer(): Promise<TrackerState>;
  createManualTimeEntry(input: ManualTimeEntryInput): Promise<TrackerState>;
  editTimeEntry(input: EditTimeEntryInput): Promise<TrackerState>;
  getDailyHistory(date: GetDailyHistoryInput): Promise<DailyHistory>;
  hideWindow(): Promise<void>;
}
