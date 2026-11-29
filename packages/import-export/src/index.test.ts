import { describe, expect, it } from 'vitest';
import { serializeReportCsv } from './index';

describe('report CSV serialization', () => {
  it('exports hourly detail and fixed contracts as separate, spreadsheet-safe record types', () => {
    const csv = serializeReportCsv({
      entries: [
        {
          startedAt: '2026-09-15T09:00:00.000Z',
          endedAt: '2026-09-15T09:10:00.000Z',
          clientName: 'Client, Inc.',
          projectName: 'Project',
          taskName: 'Task',
          note: '=SUM(A1:A2), "quoted"',
          workTypeSnapshot: 'billable',
          billingModelSnapshot: 'hourly',
          currencyCodeSnapshot: 'EUR',
          rawDurationSeconds: 600,
          roundedDurationSeconds: 900,
          calculatedAmountMinor: 1500,
        },
      ],
      fixedContracts: [
        {
          targetType: 'project',
          targetName: 'Client, Inc. · Project',
          currencyCode: 'EUR',
          amountMinor: 250000,
          effectiveFrom: '2026-09-01T00:00:00.000Z',
        },
      ],
    });

    const rows = csv.trimEnd().split('\r\n');
    expect(rows).toHaveLength(3);
    expect(rows[1]).toContain('"time_entry"');
    expect(rows[1]).toContain('"Client, Inc."');
    expect(rows[1]).toContain(`"'=SUM(A1:A2), ""quoted"""`);
    expect(rows[1]).toContain('"1500"');
    expect(rows[2]).toContain('"fixed_contract"');
    expect(rows[2]).toContain('"250000"');
    expect(rows[2]).toContain('"fixed"');
  });
});
