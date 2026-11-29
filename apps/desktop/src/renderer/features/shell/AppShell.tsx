import { useEffect, useState } from 'react';
import type { BootstrapState, TrackerState } from '@obt/application';
import type { AppSettings } from '@obt/settings';
import obTrackerLogo from '../../assets/brand/ob-tracker-logo.svg';
import poweredByOnBlank from '../../assets/brand/powered-by-onblank.svg';
import { ReportsView } from '../reports/ReportsView';
import { BackupsView } from '../backups/BackupsView';
import { ImportExportView } from '../import-export/ImportExportView';
import { SettingsView } from '../settings/SettingsView';
import {
  ClientsView,
  BillingView,
  DashboardView,
  ProjectsView,
  TasksView,
  TimeEntriesView,
  TimerView,
} from '../tracking/TrackingViews';

const NAVIGATION = [
  'Dashboard',
  'Timer',
  'Time Entries',
  'Clients',
  'Projects',
  'Tasks',
  'Billing',
  'Reports',
  'Import / Export',
  'Backups',
  'Settings',
  'About',
] as const;

export function AppShell({ state }: { state: BootstrapState }) {
  const [active, setActive] = useState<(typeof NAVIGATION)[number]>('Dashboard');
  const [tracker, setTracker] = useState<TrackerState | null>(null);
  const [preferences, setPreferences] = useState<AppSettings>(state.settings);
  const [savingPreferences, setSavingPreferences] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    window.obTracker
      .getTrackerState()
      .then((value) => {
        if (mounted) setTracker(value);
      })
      .catch((reason: unknown) => {
        if (mounted)
          setError(reason instanceof Error ? reason.message : 'Unable to load local tracker data.');
      });
    const removeTimerListener = window.obTracker.onTimerStateChanged(() => {
      window.obTracker
        .getTrackerState()
        .then((value) => {
          if (mounted) setTracker(value);
        })
        .catch((reason: unknown) => {
          if (mounted)
            setError(reason instanceof Error ? reason.message : 'Unable to refresh timer state.');
        });
    });
    const removeImportListener = window.obTracker.onPortableImportComplete(() => {
      window.obTracker
        .getTrackerState()
        .then((value) => {
          if (mounted) setTracker(value);
        })
        .catch((reason: unknown) => {
          if (mounted)
            setError(reason instanceof Error ? reason.message : 'Unable to refresh imported data.');
        });
    });
    const removeOpenTimerListener = window.obTracker.onOpenTimer(() => setActive('Timer'));
    return () => {
      mounted = false;
      removeTimerListener();
      removeImportListener();
      removeOpenTimerListener();
    };
  }, []);

  async function mutate(operation: () => Promise<TrackerState>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      setTracker(await operation());
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to update local tracker data.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  function content() {
    if (!tracker)
      return (
        <section className="feature-placeholder">
          <span className="eyebrow">LOCAL DATABASE</span>
          <h2>Loading workspace…</h2>
        </section>
      );
    if (active === 'Dashboard')
      return <DashboardView tracker={tracker} onOpenTimer={() => setActive('Timer')} />;
    if (active === 'Clients')
      return (
        <ClientsView
          tracker={tracker}
          busy={busy}
          onCreate={async (input) => {
            await mutate(() => window.obTracker.createClient(input));
          }}
          onUpdate={(input) => mutate(() => window.obTracker.updateClient(input))}
          onArchive={(id) => mutate(() => window.obTracker.archiveClient({ id }))}
          onRestore={(id) => mutate(() => window.obTracker.restoreClient({ id }))}
          onToggleFavorite={(id) =>
            mutate(() => window.obTracker.toggleFavorite({ kind: 'client', entityId: id }))
          }
        />
      );
    if (active === 'Projects')
      return (
        <ProjectsView
          tracker={tracker}
          busy={busy}
          onCreate={async (input) => {
            await mutate(() => window.obTracker.createProject(input));
          }}
          onUpdate={(input) => mutate(() => window.obTracker.updateProject(input))}
          onSetStatus={(input) => mutate(() => window.obTracker.setProjectStatus(input))}
          onArchive={(id) => mutate(() => window.obTracker.archiveProject({ id }))}
          onRestore={(id) => mutate(() => window.obTracker.restoreProject({ id }))}
          onToggleFavorite={(id) =>
            mutate(() => window.obTracker.toggleFavorite({ kind: 'project', entityId: id }))
          }
        />
      );
    if (active === 'Tasks')
      return (
        <TasksView
          tracker={tracker}
          busy={busy}
          onCreate={async (input) => {
            await mutate(() => window.obTracker.createTask(input));
          }}
          onUpdate={(input) => mutate(() => window.obTracker.updateTask(input))}
          onSetStatus={(input) => mutate(() => window.obTracker.setTaskStatus(input))}
          onArchive={(id) => mutate(() => window.obTracker.archiveTask({ id }))}
          onRestore={(id) => mutate(() => window.obTracker.restoreTask({ id }))}
          onToggleFavorite={(id) =>
            mutate(() => window.obTracker.toggleFavorite({ kind: 'task', entityId: id }))
          }
        />
      );
    if (active === 'Billing')
      return (
        <BillingView
          tracker={tracker}
          busy={busy}
          onSetTerm={(input) => mutate(() => window.obTracker.setBillingTerm(input))}
          onPreview={(input) => window.obTracker.previewBilling(input)}
        />
      );
    if (active === 'Reports')
      return (
        <ReportsView
          tracker={tracker}
          onLoad={(input) => window.obTracker.getTimeReport(input)}
          onExport={(input) => window.obTracker.exportTimeReportCsv(input)}
        />
      );
    if (active === 'Backups')
      return <BackupsView settings={preferences} onSettings={setPreferences} />;
    if (active === 'Import / Export')
      return (
        <ImportExportView
          onImported={async () => {
            setTracker(await window.obTracker.getTrackerState());
          }}
        />
      );
    if (active === 'Settings')
      return (
        <SettingsView
          settings={preferences}
          busy={savingPreferences}
          onSave={async (input) => {
            setSavingPreferences(true);
            setError(null);
            try {
              const result = await window.obTracker.updateDesktopPreferences(input);
              setPreferences(result.settings);
              return result;
            } finally {
              setSavingPreferences(false);
            }
          }}
        />
      );
    if (active === 'Timer')
      return (
        <TimerView
          tracker={tracker}
          busy={busy}
          onStart={async (input) => {
            await mutate(() => window.obTracker.startTimer(input));
          }}
          onSwitch={async (input) => {
            await mutate(() => window.obTracker.switchTimer(input));
          }}
          onStop={async () => {
            await mutate(() => window.obTracker.stopTimer());
          }}
          onOpenProjects={() => setActive('Projects')}
        />
      );
    if (active === 'Time Entries')
      return (
        <TimeEntriesView
          tracker={tracker}
          busy={busy}
          onCreate={(input) => mutate(() => window.obTracker.createManualTimeEntry(input))}
          onEdit={(input) => mutate(() => window.obTracker.editTimeEntry(input))}
          onDelete={(input) => mutate(() => window.obTracker.deleteTimeEntry(input))}
        />
      );
    return <FeaturePlaceholder title={active} />;
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <img className="brand-logo brand-logo--sidebar" src={obTrackerLogo} alt="OB-Tracker" />
        <nav aria-label="Primary">
          {NAVIGATION.map((item) => (
            <button
              key={item}
              className={active === item ? 'nav-item active' : 'nav-item'}
              onClick={() => setActive(item)}
            >
              {item}
            </button>
          ))}
        </nav>
        <div className="sidebar-profile">
          <strong>{state.worker?.displayName}</strong>
          <span>{state.worker?.companyName ?? 'Personal workspace'}</span>
        </div>
        <img
          className="brand-logo brand-logo--powered"
          src={poweredByOnBlank}
          alt="Powered by onBlank"
        />
      </aside>
      <main className="workspace">
        <header className="workspace-header">
          <div>
            <span className="eyebrow">OB-TRACKER</span>
            <h1>{active}</h1>
          </div>
          <button className="quick-timer" type="button" onClick={() => setActive('Timer')}>
            {tracker?.activeEntry ? '● Timer running' : '＋ Start timer'}
          </button>
        </header>
        {error && (
          <p className="form-error workspace-error" role="alert">
            {error}
          </p>
        )}
        {content()}
      </main>
    </div>
  );
}

function FeaturePlaceholder({ title }: { title: string }) {
  return (
    <section className="feature-placeholder">
      <span className="eyebrow">FOUNDATION READY</span>
      <h2>{title}</h2>
      <p>
        This feature boundary is scaffolded and ready for implementation without changing the
        repository architecture.
      </p>
    </section>
  );
}
