import { useState } from 'react';

export function ImportExportView({ onImported }: { onImported: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function exportData() {
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const saved = await window.obTracker.exportPortableArchive();
      setMessage(saved ? 'Portable .obtracker archive exported.' : 'Export cancelled.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not export portable data.');
    } finally {
      setBusy(false);
    }
  }

  async function importData() {
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const result = await window.obTracker.importPortableArchive();
      if (!result) {
        setMessage('Import cancelled.');
      } else if (result.alreadyImported) {
        setMessage(`${result.filename} was already imported; no records changed.`);
      } else {
        await onImported();
        setMessage(
          `Imported ${result.imported} records and skipped ${result.skipped} identical records from ${result.filename}.`,
        );
      }
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Import failed; no records were changed.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="portable-workspace">
      <section className="feature-placeholder portable-intro">
        <span className="eyebrow">OFFLINE PORTABLE DATA</span>
        <h2>Move shared work records between OB-Tracker installations.</h2>
        <p>
          The versioned `.obtracker` archive includes the local Worker, Clients, Projects, Tasks,
          billing history and time entries. It does not include settings, favorites, backup history
          or credentials. No network connection is used.
        </p>
        <p>
          Imports validate the whole archive before writing. Identical IDs are skipped; conflicting
          records or another Worker reject the complete import. Reimporting the same file is safe.
        </p>
        <div className="backup-actions">
          <button className="primary-button" disabled={busy} onClick={() => void exportData()}>
            {busy ? 'Exporting…' : 'Export'}
          </button>
          <button
            aria-label="Import .obtracker archive"
            className="secondary-button"
            disabled={busy}
            onClick={() => void importData()}
          >
            Import
          </button>
        </div>
      </section>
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
