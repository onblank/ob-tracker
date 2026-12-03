import { describe, expect, it } from 'vitest';
import { NativeObtrackerCodec } from './native';

const workerId = '00000000-0000-4000-8000-000000000001';
const clientId = '00000000-0000-4000-8000-000000000002';
const projectId = '00000000-0000-4000-8000-000000000003';
const taskId = '00000000-0000-4000-8000-000000000004';
const instant = '2026-09-15T10:00:00.000Z';

const data = {
  workers: [
    {
      id: workerId,
      displayName: 'Worker',
      companyName: null,
      createdAt: instant,
      updatedAt: instant,
    },
  ],
  clients: [
    {
      id: clientId,
      name: 'Client',
      description: '',
      colorHex: null,
      workType: 'billable' as const,
      createdAt: instant,
      updatedAt: instant,
      archivedAt: null,
    },
  ],
  projects: [
    {
      id: projectId,
      clientId,
      name: 'Project',
      description: '',
      status: 'not_started' as const,
      colorHex: null,
      workTypeOverride: null,
      estimatedSeconds: 600,
      budgetAmountMinor: 2500,
      budgetCurrencyCode: 'EUR',
      createdAt: instant,
      updatedAt: instant,
      completedAt: null,
      archivedAt: null,
    },
  ],
  tasks: [
    {
      id: taskId,
      projectId,
      name: 'Task',
      description: 'line one\nline two',
      status: 'not_started' as const,
      colorHex: '#182332',
      workTypeOverride: 'learning' as const,
      estimatedSeconds: null,
      budgetAmountMinor: null,
      budgetCurrencyCode: null,
      createdAt: instant,
      updatedAt: instant,
      completedAt: null,
      archivedAt: null,
    },
  ],
  billingTerms: [],
  timeEntries: [],
};

describe('.obtracker portable archive', () => {
  it('round-trips v1 records, including nulls, empty strings, integers and multiline text', () => {
    const codec = new NativeObtrackerCodec();
    const bytes = codec.serialize(data, {
      exportId: '00000000-0000-4000-8000-000000000099',
      appVersion: '0.2.0',
      exportedAt: instant,
    });
    const parsed = codec.parse(bytes);
    expect(parsed.data).toEqual(data);
    expect(parsed.metadata.schemaVersion).toBe(1);
    expect(parsed.metadata.archiveSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(parsed.metadata.sourceFilename).toBeNull();
  });

  it('rejects tampered, truncated and incompatible worker data before database access', () => {
    const codec = new NativeObtrackerCodec();
    const bytes = codec.serialize(data, {
      exportId: '00000000-0000-4000-8000-000000000099',
      appVersion: '0.2.0',
      exportedAt: instant,
    });
    const tampered = Buffer.from(bytes);
    const tamperedIndex = Math.floor(tampered.length / 2);
    tampered[tamperedIndex] = tampered[tamperedIndex]! ^ 0xff;
    expect(() => codec.parse(tampered)).toThrow();
    expect(() => codec.parse(bytes.slice(0, 16))).toThrow();
    expect(() =>
      codec.serialize(
        { ...data, workers: [] },
        {
          exportId: '00000000-0000-4000-8000-000000000099',
          appVersion: '0.2.0',
          exportedAt: instant,
        },
      ),
    ).toThrow(/exactly its declared local worker/);
  });

  it('rejects cross-file foreign-key errors and overlapping billing terms', () => {
    const codec = new NativeObtrackerCodec();
    expect(() =>
      codec.serialize(
        { ...data, projects: [{ ...data.projects[0]!, clientId: taskId }] },
        {
          exportId: '00000000-0000-4000-8000-000000000099',
          appVersion: '0.2.0',
          exportedAt: instant,
        },
      ),
    ).toThrow(/missing Client/);
    const overlapping = [
      {
        id: '00000000-0000-4000-8000-000000000010',
        clientId,
        projectId: null,
        taskId: null,
        billingModel: 'hourly' as const,
        hourlyRateMinor: 1000,
        fixedAmountMinor: null,
        currencyCode: 'EUR',
        effectiveFrom: '2026-09-01T00:00:00.000Z',
        effectiveTo: '2026-09-20T00:00:00.000Z',
        createdAt: instant,
      },
      {
        id: '00000000-0000-4000-8000-000000000011',
        clientId,
        projectId: null,
        taskId: null,
        billingModel: 'hourly' as const,
        hourlyRateMinor: 1500,
        fixedAmountMinor: null,
        currencyCode: 'EUR',
        effectiveFrom: '2026-09-15T00:00:00.000Z',
        effectiveTo: null,
        createdAt: instant,
      },
    ];
    expect(() =>
      codec.serialize(
        { ...data, billingTerms: overlapping },
        {
          exportId: '00000000-0000-4000-8000-000000000099',
          appVersion: '0.2.0',
          exportedAt: instant,
        },
      ),
    ).toThrow(/periods overlap/);
  });
});
