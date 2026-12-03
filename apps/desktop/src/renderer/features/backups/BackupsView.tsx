import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { AppSettings } from '@obt/settings';
import type { BackupSummary } from '../../../shared/ipc';

export function BackupsView({
  settings,
  onSettings,
}: {
  settings: AppSettings;
  onSettings(settings: AppSettings): void;
}) {
  const [backups, setBackups] = useState<BackupSummary[]>([]);
  const [reminderDue, setReminderDue] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [reminderDays, setReminderDays] = useState(String(settings.backupReminderDays));
  const [retentionCount, setRetentionCount] = useState(String(settings.backupRetentionCount));
  const [directory, setDirectory] = useState(settings.backupDirectory);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setLoading(true);
    try {
      const result = await window.obTracker.getBackups();
      setBackups(result.backups);
      setReminderDue(result.reminderDue);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not load local backup history.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    setReminderDays(String(settings.backupReminderDays));
    setRetentionCount(String(settings.backupRetentionCount));
    setDirectory(settings.backupDirectory);
  }, [settings]);

  async function createBackup() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const backup = await window.obTracker.createBackup();
      setMessage(`Backup verified: ${backup.filename}`);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create the backup.');
    } finally {
      setBusy(false);
    }
  }

  async function savePreferences(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const days = Number(reminderDays);
    const count = Number(retentionCount);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      setError('Backup reminders must be between 1 and 365 days.');
      return;
    }
    if (!Number.isInteger(count) || count < 1 || count > 50) {
      setError('Keep between 1 and 50 automatic backups.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await window.obTracker.updateBackupPreferences({
        backupReminderDays: days,
        backupRetentionCount: count,
      });
      onSettings(updated);
      setMessage('Backup preferences saved. Retention applies after the next successful backup.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save backup preferences.');
    } finally {
      setBusy(false);
    }
  }

  async function chooseDirectory() {
    try {
      const updated = await window.obTracker.chooseBackupDirectory();
      if (updated) {
        onSettings(updated);
        setMessage('Backup folder saved.');
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not choose the backup folder.');
    }
  }

  async function resetDirectory() {
    try {
      const updated = await window.obTracker.resetBackupDirectory();
      onSettings(updated);
      setMessage('Using the default OB-Tracker backup folder.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not reset the backup folder.');
    }
  }

  async function restore() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const restarting = await window.obTracker.restoreBackup();
      if (restarting) setMessage('Restore prepared. OB-Tracker is restarting.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not restore the selected backup.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="backup-workspace">
      <section className="feature-placeholder backup-intro">
        <span className="eyebrow">LOCAL RECOVERY</span>
        <h2>Protect and restore this installation’s SQLite data.</h2>
        <p>
          Backups are integrity-checked SQLite snapshots. They include local settings and recorded
          backup history; `.obtracker` remains the portable format for moving shared work records.
        </p>
        <div className="backup-actions">
          <button className="primary-button" disabled={busy} onClick={() => void createBackup()}>
            {busy ? 'Working…' : 'Create verified backup'}
          </button>
          <button className="secondary-button" disabled={busy} onClick={() => void restore()}>
            Restore from backup…
          </button>
        </div>
      </section>

      <div className="backup-columns">
        <section className="feature-placeholder backup-history">
          <div className="section-heading">
            <div>
              <span className="eyebrow">BACKUP HISTORY</span>
              <h2>Recent snapshots</h2>
            </div>
            <button className="secondary-button" onClick={() => void refresh()} disabled={loading}>
              Refresh
            </button>
          </div>
          {loading ? (
            <p>Loading local backup history…</p>
          ) : backups.length === 0 ? (
            <p>No verified backups yet.</p>
          ) : (
            <ul className="backup-list">
              {backups.map((backup) => (
                <li key={backup.id}>
                  <div>
                    <strong>{backup.filename}</strong>
                    <span>{new Date(backup.createdAt).toLocaleString()}</span>
                  </div>
                  <small>
                    {backup.integrityStatus === 'ok' ? 'Verified' : 'Needs attention'} · schema v
                    {backup.schemaVersion} ·{' '}
                    {backup.sizeBytes === null
                      ? 'size unknown'
                      : `${(backup.sizeBytes / 1_048_576).toFixed(1)} MB`}
                  </small>
                </li>
              ))}
            </ul>
          )}
        </section>

        <form
          className="side-form backup-preferences"
          onSubmit={(event) => void savePreferences(event)}
        >
          <span className="eyebrow">AUTOMATIC SAFEGUARDS</span>
          <label>
            Remind me every (days)
            <input
              type="number"
              min={1}
              max={365}
              value={reminderDays}
              onChange={(event) => setReminderDays(event.target.value)}
            />
          </label>
          <label>
            Keep automatic backups
            <input
              type="number"
              min={1}
              max={50}
              value={retentionCount}
              onChange={(event) => setRetentionCount(event.target.value)}
            />
          </label>
          <label>
            Backup folder
            <div className="backup-folder-row">
              <input readOnly value={directory ?? 'Default: OB-Tracker app data / backups'} />
              <button
                type="button"
                className="secondary-button"
                onClick={() => void chooseDirectory()}
              >
                Choose…
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => void resetDirectory()}
              >
                Default
              </button>
            </div>
          </label>
          <p>
            Regular retention applies to automatic snapshots. OB-Tracker keeps the latest
            pre-restore safety copy separately.
          </p>
          <button className="primary-button" disabled={busy} type="submit">
            Save backup preferences
          </button>
        </form>
      </div>

      {reminderDue && (
        <p className="report-notice" role="status">
          A backup is due. Create a verified snapshot to protect your local data.
        </p>
      )}
      {message && (
        <p className="settings-message" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
