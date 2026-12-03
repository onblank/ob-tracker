import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { AppSettings } from '@obt/settings';

export interface DesktopPreferencesUpdateResult {
  readonly settings: AppSettings;
  readonly shortcutError: string | null;
}

export function SettingsView({
  settings,
  busy,
  onSave,
}: {
  settings: AppSettings;
  busy: boolean;
  onSave(input: {
    idleDetectionEnabled: boolean;
    idleThresholdSeconds: number;
    globalShortcut: string | null;
    minimizeToTray: boolean;
  }): Promise<DesktopPreferencesUpdateResult>;
}) {
  const [idleEnabled, setIdleEnabled] = useState(settings.idleDetectionEnabled);
  const [idleThresholdMinutes, setIdleThresholdMinutes] = useState(
    String(Math.max(1, Math.round(settings.idleThresholdSeconds / 60))),
  );
  const [shortcut, setShortcut] = useState(settings.globalShortcut ?? '');
  const [minimizeToTray, setMinimizeToTray] = useState(settings.minimizeToTray);
  const [message, setMessage] = useState<string | null>(null);
  const [shortcutError, setShortcutError] = useState<string | null>(null);

  useEffect(() => {
    setIdleEnabled(settings.idleDetectionEnabled);
    setIdleThresholdMinutes(String(Math.max(1, Math.round(settings.idleThresholdSeconds / 60))));
    setShortcut(settings.globalShortcut ?? '');
    setMinimizeToTray(settings.minimizeToTray);
  }, [settings]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    setShortcutError(null);
    const minutes = Number(idleThresholdMinutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1_440) {
      setMessage('Choose an idle threshold from 1 minute to 24 hours.');
      return;
    }
    try {
      const result = await onSave({
        idleDetectionEnabled: idleEnabled,
        idleThresholdSeconds: minutes * 60,
        globalShortcut: shortcut.trim() || null,
        minimizeToTray,
      });
      setMessage('Desktop preferences saved.');
      setShortcutError(result.shortcutError);
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : 'Could not save desktop preferences.');
    }
  }

  return (
    <div className="settings-workspace">
      <section className="feature-placeholder settings-intro">
        <span className="eyebrow">LOCAL DESKTOP BEHAVIOR</span>
        <h2>Control how OB-Tracker handles idle time and shortcuts.</h2>
        <p>
          Timer changes are saved locally. If the operating system cannot reserve your shortcut, the
          preference remains saved and the conflict is shown below.
        </p>
      </section>
      <form className="side-form settings-form" onSubmit={(event) => void submit(event)}>
        <span className="eyebrow">IDLE RESOLUTION</span>
        <label className="settings-check">
          <input
            type="checkbox"
            checked={idleEnabled}
            onChange={(event) => setIdleEnabled(event.target.checked)}
          />
          Ask me to resolve a timer after an idle period
        </label>
        <label>
          Idle threshold in minutes
          <input
            type="number"
            min={1}
            max={1440}
            step={1}
            disabled={!idleEnabled}
            value={idleThresholdMinutes}
            onChange={(event) => setIdleThresholdMinutes(event.target.value)}
          />
        </label>
        <p>
          When you return, choose whether to end at the idle period's start, remove the idle gap and
          continue with a new entry, or keep the full time. OB-Tracker never removes time without
          asking.
        </p>
        <span className="eyebrow">TRAY AND SHORTCUT</span>
        <label>
          Global shortcut
          <input
            value={shortcut}
            onChange={(event) => setShortcut(event.target.value)}
            placeholder="CommandOrControl+Shift+T"
            maxLength={80}
          />
        </label>
        <small>
          Leave blank to disable. Use Electron accelerator syntax, for example
          CommandOrControl+Shift+T.
        </small>
        <label className="settings-check">
          <input
            type="checkbox"
            checked={minimizeToTray}
            onChange={(event) => setMinimizeToTray(event.target.checked)}
          />
          Keep OB-Tracker running in the tray when the window closes
        </label>
        <button className="primary-button" disabled={busy} type="submit">
          {busy ? 'Saving…' : 'Save preferences'}
        </button>
        {message && (
          <p className="settings-message" role="status">
            {message}
          </p>
        )}
        {shortcutError && (
          <p className="form-error" role="alert">
            Shortcut registration failed: {shortcutError}
          </p>
        )}
      </form>
    </div>
  );
}
