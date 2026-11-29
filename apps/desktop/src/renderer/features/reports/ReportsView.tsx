import { useEffect, useMemo, useState } from 'react';
import type { TimeReport } from '@obt/contracts';
import type { GetTimeReportInput } from '@obt/application';
import type { TrackerState } from '@obt/application';
import { formatDuration } from '../tracking/TrackingViews';

function money(amountMinor: number, currencyCode: string): string {
  const fractionDigits =
    new Intl.NumberFormat('en', {
      style: 'currency',
      currency: currencyCode,
    }).resolvedOptions().maximumFractionDigits ?? 2;
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: currencyCode,
  }).format(amountMinor / 10 ** fractionDigits);
}

function localDateNow(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function periodLabel(report: TimeReport): string {
  if (report.startDate === report.endDate) return report.startDate;
  return `${report.startDate} – ${report.endDate}`;
}

export function ReportsView({
  tracker,
  onLoad,
  onExport,
}: {
  tracker: TrackerState;
  onLoad(input: GetTimeReportInput): Promise<TimeReport>;
  onExport(input: GetTimeReportInput): Promise<boolean>;
}) {
  const [period, setPeriod] = useState<GetTimeReportInput['period']>('month');
  const [referenceDate, setReferenceDate] = useState(localDateNow);
  const [clientId, setClientId] = useState('');
  const [report, setReport] = useState<TimeReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const input = useMemo<GetTimeReportInput>(
    () => ({ period, referenceDate, clientId: clientId || null }),
    [period, referenceDate, clientId],
  );

  useEffect(() => {
    let current = true;
    setLoading(true);
    setReport(null);
    setError(null);
    setNotice(null);
    onLoad(input)
      .then((value) => {
        if (current) setReport(value);
      })
      .catch((reason: unknown) => {
        if (current) setError(reason instanceof Error ? reason.message : 'Unable to load report.');
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [input, onLoad]);

  async function exportCsv() {
    setExporting(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await onExport(input);
      setNotice(saved ? 'Report CSV saved.' : 'Export cancelled.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to export the report.');
    } finally {
      setExporting(false);
    }
  }

  const fixedByCurrency = new Map<string, number>();
  for (const contract of report?.fixedContracts ?? []) {
    fixedByCurrency.set(
      contract.currencyCode,
      (fixedByCurrency.get(contract.currencyCode) ?? 0) + contract.amountMinor,
    );
  }

  return (
    <div className="report-workspace">
      <section className="data-card report-controls">
        <label>
          Period
          <select
            value={period}
            onChange={(event) => setPeriod(event.target.value as typeof period)}
          >
            <option value="day">Day</option>
            <option value="week">Week</option>
            <option value="month">Month</option>
          </select>
        </label>
        <label>
          Reference date
          <input
            type="date"
            value={referenceDate}
            onChange={(event) => setReferenceDate(event.target.value)}
          />
        </label>
        <label>
          Client
          <select value={clientId} onChange={(event) => setClientId(event.target.value)}>
            <option value="">All clients</option>
            {tracker.clients.map((client) => (
              <option key={client.id} value={client.id}>
                {client.name}
                {client.archivedAt ? ' · archived' : ''}
              </option>
            ))}
          </select>
        </label>
        <button
          className="primary-button"
          type="button"
          disabled={loading || exporting || !report}
          onClick={() => void exportCsv()}
        >
          {exporting ? 'Saving…' : 'Export report CSV'}
        </button>
      </section>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="report-notice" role="status">
          {notice}
        </p>
      )}
      {loading && <p className="empty-chart">Loading report…</p>}
      {!loading && report && (
        <>
          <section className="section-heading report-heading">
            <div>
              <span className="eyebrow">{period.toUpperCase()} REPORT</span>
              <h2>{periodLabel(report)}</h2>
            </div>
            <span>{report.entries.length} time entries</span>
          </section>
          <section className="kpi-grid">
            <article className="kpi-card">
              <span>Raw tracked</span>
              <strong>{formatDuration(report.totals.trackedSeconds)}</strong>
            </article>
            <article className="kpi-card">
              <span>Rounded billing time</span>
              <strong>{formatDuration(report.totals.roundedSeconds)}</strong>
            </article>
            <article className="kpi-card">
              <span>Billable time</span>
              <strong>{formatDuration(report.totals.billableSeconds)}</strong>
            </article>
            <article className="kpi-card">
              <span>Non-billable</span>
              <strong>{formatDuration(report.totals.nonBillableSeconds)}</strong>
            </article>
            <article className="kpi-card">
              <span>Learning</span>
              <strong>{formatDuration(report.totals.learningSeconds)}</strong>
            </article>
          </section>

          <section className="report-value-grid">
            <article className="data-card">
              <span className="eyebrow">CALCULATED HOURLY VALUE</span>
              <p>Derived from each entry’s saved rate, rounding and work type.</p>
              {!report.hourlyAmounts.length ? (
                <strong>No hourly value in this period.</strong>
              ) : (
                report.hourlyAmounts.map((total) => (
                  <strong key={total.currencyCode}>
                    {money(total.amountMinor, total.currencyCode)}
                  </strong>
                ))
              )}
            </article>
            <article className="data-card">
              <span className="eyebrow">FIXED CONTRACT VALUE</span>
              <p>Reference value only. This is not recognized revenue.</p>
              {!report.fixedContracts.length ? (
                <strong>No fixed contracts in this period.</strong>
              ) : (
                [...fixedByCurrency].map(([currencyCode, amountMinor]) => (
                  <strong key={currencyCode}>{money(amountMinor, currencyCode)}</strong>
                ))
              )}
            </article>
          </section>

          {report.fixedContracts.length > 0 && (
            <section className="data-card report-table-section">
              <div className="section-heading">
                <div>
                  <span className="eyebrow">CONTRACTS</span>
                  <h3>Fixed values by scope</h3>
                </div>
              </div>
              <div className="report-table-scroll">
                <table className="report-table">
                  <thead>
                    <tr>
                      <th>Scope</th>
                      <th>Effective from</th>
                      <th>Currency</th>
                      <th>Fixed value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.fixedContracts.map((contract) => (
                      <tr key={contract.termId}>
                        <td>
                          {contract.targetName}{' '}
                          <span className="report-scope">{contract.targetType}</span>
                        </td>
                        <td>{new Date(contract.effectiveFrom).toLocaleDateString()}</td>
                        <td>{contract.currencyCode}</td>
                        <td>{money(contract.amountMinor, contract.currencyCode)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section className="data-card report-table-section">
            <div className="section-heading">
              <div>
                <span className="eyebrow">TIME ENTRIES</span>
                <h3>Period detail</h3>
              </div>
            </div>
            {!report.entries.length ? (
              <p className="empty-chart">No completed entries in this period.</p>
            ) : (
              <div className="report-table-scroll">
                <table className="report-table">
                  <thead>
                    <tr>
                      <th>Started</th>
                      <th>Client / project / task</th>
                      <th>Work type</th>
                      <th>Raw</th>
                      <th>Rounded</th>
                      <th>Hourly value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.entries.map((entry) => (
                      <tr key={entry.id}>
                        <td>{new Date(entry.startedAt).toLocaleString()}</td>
                        <td>
                          {entry.clientName} · {entry.projectName}
                          {entry.taskName ? ` · ${entry.taskName}` : ''}
                          {entry.note && <small>{entry.note}</small>}
                        </td>
                        <td>{entry.workTypeSnapshot.replace('_', ' ')}</td>
                        <td>{formatDuration(entry.rawDurationSeconds ?? 0)}</td>
                        <td>{formatDuration(entry.roundedDurationSeconds ?? 0)}</td>
                        <td>
                          {entry.billingModelSnapshot === 'hourly' &&
                          entry.calculatedAmountMinor !== null &&
                          entry.currencyCodeSnapshot
                            ? money(entry.calculatedAmountMinor, entry.currencyCodeSnapshot)
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
