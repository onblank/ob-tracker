import { createHash } from 'node:crypto';
import { inflateRawSync, deflateRawSync } from 'node:zlib';
import { z } from 'zod';
import type {
  BillingTerm,
  Client,
  PortableDataSet,
  PortableTransferCodec,
  Project,
  Task,
  TimeEntry,
  Worker,
} from '@obt/contracts';
import { NATIVE_EXPORT_FORMAT, NATIVE_EXPORT_SCHEMA_VERSION } from '@obt/shared';
import { NATIVE_HEADERS, NATIVE_SHARED_FILES, nativeManifestSchema } from './index';

const MAX_ARCHIVE_BYTES = 250 * 1024 * 1024;
const MAX_ENTRY_BYTES = 100 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const EXPECTED_ARCHIVE_FILES = ['manifest.json', ...NATIVE_SHARED_FILES];
const INTEGER_HEADERS = new Set([
  'estimated_seconds',
  'budget_amount_minor',
  'hourly_rate_minor',
  'fixed_amount_minor',
  'started_utc_offset_minutes',
  'ended_utc_offset_minutes',
  'hourly_rate_minor_snapshot',
  'rounding_increment_minutes_snapshot',
  'raw_duration_seconds',
  'rounded_duration_seconds',
  'calculated_amount_minor',
]);

type CsvValue = string | number | null;
type NativeFileName = (typeof NATIVE_SHARED_FILES)[number];
interface ZipEntry {
  readonly name: string;
  readonly data: Buffer;
}

const uuid = z.string().uuid();
const instant = z.string().datetime({ offset: true });
const nullableInstant = instant.nullable();
const nullableUuid = uuid.nullable();
const trimmedString = (min: number, max: number) =>
  z.string().refine((value) => value.trim().length >= min && value.trim().length <= max);
const workType = z.enum(['billable', 'non_billable', 'learning']);
const status = z.enum(['not_started', 'in_progress', 'completed']);
const billingModel = z.enum(['none', 'hourly', 'fixed']);
const roundingMode = z.enum(['none', 'nearest', 'up', 'down']);
const positiveIntOrNull = z.number().int().positive().nullable();
const nonNegativeIntOrNull = z.number().int().nonnegative().nullable();
const currencyOrNull = z
  .string()
  .regex(/^[A-Z]{3}$/)
  .nullable();
const colorOrNull = z
  .string()
  .regex(/^#[0-9A-Fa-f]{6}$/)
  .nullable();

const rowSchemas = {
  'workers.csv': z.object({
    id: uuid,
    displayName: trimmedString(1, 120),
    companyName: trimmedString(1, 160).nullable(),
    createdAt: instant,
    updatedAt: instant,
  }),
  'clients.csv': z.object({
    id: uuid,
    name: trimmedString(1, 180),
    description: z.string(),
    colorHex: colorOrNull,
    workType,
    createdAt: instant,
    updatedAt: instant,
    archivedAt: nullableInstant,
  }),
  'projects.csv': z.object({
    id: uuid,
    clientId: uuid,
    name: trimmedString(1, 180),
    description: z.string(),
    status,
    colorHex: colorOrNull,
    workTypeOverride: workType.nullable(),
    estimatedSeconds: positiveIntOrNull,
    budgetAmountMinor: nonNegativeIntOrNull,
    budgetCurrencyCode: currencyOrNull,
    createdAt: instant,
    updatedAt: instant,
    completedAt: nullableInstant,
    archivedAt: nullableInstant,
  }),
  'tasks.csv': z.object({
    id: uuid,
    projectId: uuid,
    name: trimmedString(1, 180),
    description: z.string(),
    status,
    colorHex: colorOrNull,
    workTypeOverride: workType.nullable(),
    estimatedSeconds: positiveIntOrNull,
    budgetAmountMinor: nonNegativeIntOrNull,
    budgetCurrencyCode: currencyOrNull,
    createdAt: instant,
    updatedAt: instant,
    completedAt: nullableInstant,
    archivedAt: nullableInstant,
  }),
  'billing_terms.csv': z
    .object({
      id: uuid,
      clientId: nullableUuid,
      projectId: nullableUuid,
      taskId: nullableUuid,
      billingModel,
      hourlyRateMinor: nonNegativeIntOrNull,
      fixedAmountMinor: nonNegativeIntOrNull,
      currencyCode: currencyOrNull,
      effectiveFrom: instant,
      effectiveTo: nullableInstant,
      createdAt: instant,
    })
    .refine(
      (term) =>
        Number(term.clientId !== null) +
          Number(term.projectId !== null) +
          Number(term.taskId !== null) ===
        1,
      'A billing term must have exactly one target.',
    )
    .refine(
      (term) => !(term.clientId && term.billingModel === 'fixed'),
      'Client fixed terms are not supported.',
    )
    .refine((term) => {
      if (term.billingModel === 'none')
        return (
          term.hourlyRateMinor === null &&
          term.fixedAmountMinor === null &&
          term.currencyCode === null
        );
      if (term.billingModel === 'hourly')
        return (
          term.hourlyRateMinor !== null &&
          term.fixedAmountMinor === null &&
          term.currencyCode !== null
        );
      return (
        term.hourlyRateMinor === null &&
        term.fixedAmountMinor !== null &&
        term.currencyCode !== null
      );
    }, 'Billing term values do not match its billing model.'),
  'time_entries.csv': z
    .object({
      id: uuid,
      workerId: uuid,
      clientId: uuid,
      projectId: uuid,
      taskId: nullableUuid,
      startedAt: instant,
      endedAt: nullableInstant,
      startedTimezone: trimmedString(1, 255),
      startedUtcOffsetMinutes: z.number().int().min(-840).max(840),
      endedTimezone: trimmedString(1, 255).nullable(),
      endedUtcOffsetMinutes: z.number().int().min(-840).max(840).nullable(),
      note: z.string(),
      source: z.enum(['timer', 'manual']),
      stopReason: z
        .enum(['manual', 'switch_task', 'auto_stop', 'clock_change', 'idle_split', 'recovery'])
        .nullable(),
      workTypeSnapshot: workType,
      billingModelSnapshot: billingModel,
      billingTermIdSnapshot: nullableUuid,
      hourlyRateMinorSnapshot: nonNegativeIntOrNull,
      currencyCodeSnapshot: currencyOrNull,
      roundingModeSnapshot: roundingMode,
      roundingIncrementMinutesSnapshot: z.union([
        z.literal(1),
        z.literal(5),
        z.literal(6),
        z.literal(10),
        z.literal(15),
        z.literal(30),
        z.literal(60),
      ]),
      rawDurationSeconds: positiveIntOrNull,
      roundedDurationSeconds: positiveIntOrNull,
      calculatedAmountMinor: nonNegativeIntOrNull,
      createdAt: instant,
      updatedAt: instant,
    })
    .refine((entry) => {
      if (entry.endedAt === null)
        return (
          entry.endedTimezone === null &&
          entry.endedUtcOffsetMinutes === null &&
          entry.stopReason === null &&
          entry.rawDurationSeconds === null &&
          entry.roundedDurationSeconds === null &&
          entry.calculatedAmountMinor === null
        );
      return (
        entry.endedTimezone !== null &&
        entry.endedUtcOffsetMinutes !== null &&
        entry.stopReason !== null &&
        entry.rawDurationSeconds !== null &&
        entry.roundedDurationSeconds !== null &&
        entry.calculatedAmountMinor !== null &&
        Date.parse(entry.endedAt) > Date.parse(entry.startedAt)
      );
    }, 'Time entry close fields are inconsistent.')
    .refine((entry) => {
      if (entry.billingModelSnapshot === 'none')
        return entry.hourlyRateMinorSnapshot === null && entry.currencyCodeSnapshot === null;
      if (entry.billingModelSnapshot === 'hourly')
        return entry.hourlyRateMinorSnapshot !== null && entry.currencyCodeSnapshot !== null;
      return entry.hourlyRateMinorSnapshot === null && entry.currencyCodeSnapshot !== null;
    }, 'Time entry billing snapshot values are inconsistent.'),
} satisfies Record<NativeFileName, z.ZodTypeAny>;

function camelCase(header: string): string {
  return header.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

function encodeCsvCell(value: CsvValue): string {
  if (value === null) return '';
  if (typeof value === 'number') return String(value);
  return `"${value.replaceAll('"', '""')}"`;
}

function encodeCsv(filename: NativeFileName, rows: readonly object[]): Buffer {
  const headers = NATIVE_HEADERS[filename] as readonly string[];
  const lines = [headers.join(',')];
  for (const row of rows) {
    const record = row as Record<string, CsvValue>;
    lines.push(headers.map((header) => encodeCsvCell(record[camelCase(header)] ?? null)).join(','));
  }
  return Buffer.from(`${lines.join('\r\n')}\r\n`, 'utf8');
}

function decodeCsv(text: string, filename: NativeFileName): Record<string, unknown>[] {
  const records: Array<Array<{ value: string; quoted: boolean }>> = [];
  let row: Array<{ value: string; quoted: boolean }> = [];
  let value = '';
  let quoted = false;
  let wasQuoted = false;
  let closedQuote = false;

  const finishCell = () => {
    row.push({ value, quoted: wasQuoted });
    value = '';
    wasQuoted = false;
    closedQuote = false;
  };
  const finishRow = () => {
    finishCell();
    records.push(row);
    row = [];
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          value += '"';
          index += 1;
        } else {
          quoted = false;
          closedQuote = true;
        }
      } else value += char;
      continue;
    }
    if (closedQuote && char !== ',' && char !== '\r' && char !== '\n')
      throw new Error(`${filename} contains characters after a closing quote.`);
    if (char === '"') {
      if (value.length !== 0 || wasQuoted)
        throw new Error(`${filename} contains a misplaced quote.`);
      quoted = true;
      wasQuoted = true;
    } else if (char === ',') finishCell();
    else if (char === '\r') {
      if (text[index + 1] !== '\n') throw new Error(`${filename} must use CRLF line endings.`);
      index += 1;
      finishRow();
    } else if (char === '\n') finishRow();
    else value += char;
  }
  if (quoted) throw new Error(`${filename} has an unterminated quoted field.`);
  if (row.length > 0 || value.length > 0 || wasQuoted) finishRow();
  if (records.length < 1) throw new Error(`${filename} is missing its header row.`);

  const expectedHeaders = NATIVE_HEADERS[filename] as readonly string[];
  const actualHeaders = records[0]!.map((cell) => cell.value);
  if (JSON.stringify(actualHeaders) !== JSON.stringify(expectedHeaders))
    throw new Error(`${filename} has unexpected headers.`);

  return records.slice(1).map((cells) => {
    if (cells.length !== expectedHeaders.length)
      throw new Error(`${filename} has a row with the wrong number of fields.`);
    return Object.fromEntries(
      expectedHeaders.map((header, index) => {
        const cell = cells[index]!;
        let parsed: unknown = cell.quoted ? cell.value : cell.value === '' ? null : cell.value;
        if (parsed !== null && INTEGER_HEADERS.has(header)) {
          if (typeof parsed !== 'string' || !/^-?\d+$/.test(parsed))
            throw new Error(`${filename} contains an invalid integer in ${header}.`);
          parsed = Number(parsed);
          if (!Number.isSafeInteger(parsed))
            throw new Error(`${filename} contains an unsafe integer in ${header}.`);
        }
        return [camelCase(header), parsed];
      }),
    );
  });
}

let crcTable: Uint32Array | undefined;
function crc32(data: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let index = 0; index < 256; index += 1) {
      let value = index;
      for (let bit = 0; bit < 8; bit += 1)
        value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      crcTable[index] = value >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of data) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

function makeZip(entries: readonly ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  const dateTime = dosDateTime(new Date());
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const compressed = deflateRawSync(entry.data, { level: 6 });
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dateTime.time, 10);
    local.writeUInt16LE(dateTime.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x031e, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(dateTime.time, 12);
    central.writeUInt16LE(dateTime.date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

function decodeUtf8(bytes: Uint8Array, label: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    throw new Error(`${label} is not valid UTF-8.`, { cause: error });
  }
}

function unzip(bytes: Uint8Array): Map<string, Buffer> {
  const archive = Buffer.from(bytes);
  if (archive.length < 22 || archive.length > MAX_ARCHIVE_BYTES)
    throw new Error('The .obtracker archive size is invalid.');
  const minEnd = Math.max(0, archive.length - 65_557);
  let endOffset = -1;
  for (let offset = archive.length - 22; offset >= minEnd; offset -= 1) {
    if (archive.readUInt32LE(offset) === 0x06054b50) {
      endOffset = offset;
      break;
    }
  }
  if (endOffset < 0) throw new Error('The .obtracker archive has no ZIP directory.');
  const disk = archive.readUInt16LE(endOffset + 4);
  const centralDisk = archive.readUInt16LE(endOffset + 6);
  const diskCount = archive.readUInt16LE(endOffset + 8);
  const count = archive.readUInt16LE(endOffset + 10);
  const centralSize = archive.readUInt32LE(endOffset + 12);
  const centralOffset = archive.readUInt32LE(endOffset + 16);
  const commentLength = archive.readUInt16LE(endOffset + 20);
  if (
    disk !== 0 ||
    centralDisk !== 0 ||
    diskCount !== count ||
    count !== EXPECTED_ARCHIVE_FILES.length ||
    centralOffset + centralSize !== endOffset ||
    endOffset + 22 + commentLength !== archive.length
  )
    throw new Error('Multi-disk, ZIP64, or malformed .obtracker archives are not supported.');

  const entries = new Map<string, Buffer>();
  let position = centralOffset;
  let totalSize = 0;
  for (let index = 0; index < count; index += 1) {
    if (archive.readUInt32LE(position) !== 0x02014b50)
      throw new Error('The ZIP central directory is malformed.');
    const madeBy = archive.readUInt16LE(position + 4);
    const flags = archive.readUInt16LE(position + 8);
    const method = archive.readUInt16LE(position + 10);
    const crc = archive.readUInt32LE(position + 16);
    const compressedSize = archive.readUInt32LE(position + 20);
    const uncompressedSize = archive.readUInt32LE(position + 24);
    const nameLength = archive.readUInt16LE(position + 28);
    const extraLength = archive.readUInt16LE(position + 30);
    const entryCommentLength = archive.readUInt16LE(position + 32);
    const diskStart = archive.readUInt16LE(position + 34);
    const externalAttributes = archive.readUInt32LE(position + 38);
    const localOffset = archive.readUInt32LE(position + 42);
    const name = archive.subarray(position + 46, position + 46 + nameLength).toString('utf8');
    position += 46 + nameLength + extraLength + entryCommentLength;
    if (!EXPECTED_ARCHIVE_FILES.includes(name) || entries.has(name))
      throw new Error(`Unexpected or duplicate archive entry: ${name}`);
    if ((flags & 1) !== 0 || (method !== 0 && method !== 8) || diskStart !== 0)
      throw new Error(`Unsupported ZIP entry settings in ${name}.`);
    if (uncompressedSize > (name === 'manifest.json' ? MAX_MANIFEST_BYTES : MAX_ENTRY_BYTES))
      throw new Error(`${name} exceeds the allowed size.`);
    totalSize += uncompressedSize;
    if (totalSize > MAX_ARCHIVE_BYTES || (compressedSize === 0 && uncompressedSize > 0))
      throw new Error('The archive expands beyond its allowed size.');
    if (compressedSize > 0 && uncompressedSize / compressedSize > 500)
      throw new Error(`${name} has an unsafe compression ratio.`);
    const unixMode = madeBy >> 8 === 3 ? externalAttributes >>> 16 : 0;
    if ((unixMode & 0xf000) === 0xa000 || (unixMode & 0xf000) === 0x4000)
      throw new Error(`Non-regular archive entry rejected: ${name}`);

    if (localOffset + 30 > centralOffset || archive.readUInt32LE(localOffset) !== 0x04034b50)
      throw new Error(`Local ZIP header for ${name} is malformed.`);
    const localFlags = archive.readUInt16LE(localOffset + 6);
    const localMethod = archive.readUInt16LE(localOffset + 8);
    const localNameLength = archive.readUInt16LE(localOffset + 26);
    const localExtraLength = archive.readUInt16LE(localOffset + 28);
    const localName = archive
      .subarray(localOffset + 30, localOffset + 30 + localNameLength)
      .toString('utf8');
    if (localName !== name || localFlags !== flags || localMethod !== method)
      throw new Error(`Local and central ZIP headers do not match for ${name}.`);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > centralOffset || dataEnd < dataStart)
      throw new Error(`ZIP data for ${name} is truncated.`);
    const compressed = archive.subarray(dataStart, dataEnd);
    const data =
      method === 0
        ? Buffer.from(compressed)
        : inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_BYTES });
    if (data.length !== uncompressedSize || crc32(data) !== crc)
      throw new Error(`Integrity check failed for ${name}.`);
    entries.set(name, data);
  }
  if (
    position !== centralOffset + centralSize ||
    EXPECTED_ARCHIVE_FILES.some((name) => !entries.has(name))
  )
    throw new Error('The .obtracker archive is missing required files.');
  return entries;
}

function validateRelations(data: PortableDataSet, manifestWorkerId: string): void {
  if (data.workers.length !== 1 || data.workers[0]?.id !== manifestWorkerId)
    throw new Error('The archive must contain exactly its declared local worker.');
  const uniqueIds: Array<readonly [string, readonly { readonly id: string }[]]> = [
    ['workers', data.workers],
    ['clients', data.clients],
    ['projects', data.projects],
    ['tasks', data.tasks],
    ['billing terms', data.billingTerms],
    ['time entries', data.timeEntries],
  ];
  for (const [label, rows] of uniqueIds) {
    if (new Set(rows.map(({ id }) => id)).size !== rows.length)
      throw new Error(`Duplicate IDs in ${label}.`);
  }
  const clients = new Set(data.clients.map(({ id }) => id));
  const projects = new Map(data.projects.map((row) => [row.id, row]));
  const tasks = new Map(data.tasks.map((row) => [row.id, row]));
  const terms = new Set(data.billingTerms.map(({ id }) => id));
  for (const project of data.projects)
    if (!clients.has(project.clientId)) throw new Error('Project references a missing Client.');
  for (const task of data.tasks)
    if (!projects.has(task.projectId)) throw new Error('Task references a missing Project.');
  for (const term of data.billingTerms) {
    if (term.clientId && !clients.has(term.clientId))
      throw new Error('Billing term references a missing Client.');
    if (term.projectId && !projects.has(term.projectId))
      throw new Error('Billing term references a missing Project.');
    if (term.taskId && !tasks.has(term.taskId))
      throw new Error('Billing term references a missing Task.');
  }
  const workerId = data.workers[0]!.id;
  const intervals = new Map<string, Array<{ start: number; end: number }>>();
  for (const entry of data.timeEntries) {
    const project = projects.get(entry.projectId);
    if (entry.workerId !== workerId || !project || project.clientId !== entry.clientId)
      throw new Error('Time entry references an invalid Worker/Client/Project hierarchy.');
    if (entry.taskId && tasks.get(entry.taskId)?.projectId !== entry.projectId)
      throw new Error('Time entry references a Task outside its Project.');
    if (entry.billingTermIdSnapshot && !terms.has(entry.billingTermIdSnapshot))
      throw new Error('Time entry references a missing billing term snapshot.');
    const interval = {
      start: Date.parse(entry.startedAt),
      end: entry.endedAt ? Date.parse(entry.endedAt) : Number.POSITIVE_INFINITY,
    };
    intervals.set(entry.workerId, [...(intervals.get(entry.workerId) ?? []), interval]);
  }
  for (const entries of intervals.values()) {
    entries.sort((left, right) => left.start - right.start);
    for (let index = 1; index < entries.length; index += 1) {
      if (entries[index]!.start < entries[index - 1]!.end)
        throw new Error('Time entries overlap in the archive.');
    }
  }
  const targetKey = (term: BillingTerm) =>
    term.clientId
      ? `c:${term.clientId}`
      : term.projectId
        ? `p:${term.projectId}`
        : `t:${term.taskId}`;
  const byTarget = new Map<string, BillingTerm[]>();
  for (const term of data.billingTerms)
    byTarget.set(targetKey(term), [...(byTarget.get(targetKey(term)) ?? []), term]);
  for (const history of byTarget.values()) {
    history.sort((left, right) => Date.parse(left.effectiveFrom) - Date.parse(right.effectiveFrom));
    for (let index = 1; index < history.length; index += 1) {
      const previous = history[index - 1]!;
      if (
        previous.effectiveTo === null ||
        Date.parse(history[index]!.effectiveFrom) < Date.parse(previous.effectiveTo)
      )
        throw new Error('Billing term periods overlap in the archive.');
    }
  }
}

function parseRows<T>(filename: NativeFileName, raw: Record<string, unknown>[]): T[] {
  const schema = rowSchemas[filename];
  return raw.map((row, index) => {
    const parsed = schema.safeParse(row);
    if (!parsed.success)
      throw new Error(
        `${filename} row ${index + 2} is invalid: ${parsed.error.issues[0]?.message}`,
      );
    return parsed.data as T;
  });
}

export class NativeObtrackerCodec implements PortableTransferCodec {
  public serialize(
    data: PortableDataSet,
    metadata: { exportId: string; appVersion: string; exportedAt: string },
  ): Uint8Array {
    validateRelations(data, data.workers[0]?.id ?? '');
    const rowsByFile: Record<NativeFileName, readonly object[]> = {
      'workers.csv': data.workers,
      'clients.csv': data.clients,
      'projects.csv': data.projects,
      'tasks.csv': data.tasks,
      'billing_terms.csv': data.billingTerms,
      'time_entries.csv': data.timeEntries,
    };
    const fileBytes = NATIVE_SHARED_FILES.map((name) => ({
      name,
      data: encodeCsv(name, rowsByFile[name]),
    }));
    const manifest = nativeManifestSchema.parse({
      format: NATIVE_EXPORT_FORMAT,
      schemaVersion: NATIVE_EXPORT_SCHEMA_VERSION,
      exportId: metadata.exportId,
      appVersion: metadata.appVersion,
      exportedAt: metadata.exportedAt,
      workerId: data.workers[0]!.id,
      files: fileBytes.map(({ name, data: bytes }) => ({
        name,
        rowCount: rowsByFile[name].length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      })),
    });
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    if (manifestBytes.length > MAX_MANIFEST_BYTES)
      throw new Error('The generated manifest exceeds the allowed size.');
    for (const file of fileBytes)
      if (file.data.length > MAX_ENTRY_BYTES)
        throw new Error(`${file.name} exceeds the allowed size.`);
    const archive = makeZip([{ name: 'manifest.json', data: manifestBytes }, ...fileBytes]);
    if (archive.length > MAX_ARCHIVE_BYTES)
      throw new Error('The generated .obtracker archive exceeds the allowed size.');
    return archive;
  }

  public parse(bytes: Uint8Array): {
    data: PortableDataSet;
    metadata: {
      exportId: string;
      schemaVersion: number;
      archiveSha256: string;
      sourceFilename: string | null;
    };
  } {
    const files = unzip(bytes);
    let manifest: z.infer<typeof nativeManifestSchema>;
    try {
      manifest = nativeManifestSchema.parse(
        JSON.parse(decodeUtf8(files.get('manifest.json')!, 'The manifest')),
      );
    } catch (error) {
      throw new Error('The .obtracker manifest is invalid or unsupported.', { cause: error });
    }
    const manifestFiles = new Map(manifest.files.map((file) => [file.name, file]));
    const parsedRows = new Map<NativeFileName, Record<string, unknown>[]>();
    for (const filename of NATIVE_SHARED_FILES) {
      const content = files.get(filename)!;
      const metadata = manifestFiles.get(filename)!;
      if (createHash('sha256').update(content).digest('hex') !== metadata.sha256)
        throw new Error(`${filename} does not match its SHA-256 manifest hash.`);
      const rows = decodeCsv(decodeUtf8(content, filename), filename);
      if (rows.length !== metadata.rowCount)
        throw new Error(`${filename} row count does not match its manifest.`);
      parsedRows.set(filename, rows);
    }
    const data: PortableDataSet = {
      workers: parseRows<Worker>('workers.csv', parsedRows.get('workers.csv')!),
      clients: parseRows<Client>('clients.csv', parsedRows.get('clients.csv')!),
      projects: parseRows<Project>('projects.csv', parsedRows.get('projects.csv')!),
      tasks: parseRows<Task>('tasks.csv', parsedRows.get('tasks.csv')!),
      billingTerms: parseRows<BillingTerm>(
        'billing_terms.csv',
        parsedRows.get('billing_terms.csv')!,
      ),
      timeEntries: parseRows<TimeEntry>('time_entries.csv', parsedRows.get('time_entries.csv')!),
    };
    validateRelations(data, manifest.workerId);
    return {
      data,
      metadata: {
        exportId: manifest.exportId,
        schemaVersion: manifest.schemaVersion,
        archiveSha256: createHash('sha256').update(bytes).digest('hex'),
        sourceFilename: null,
      },
    };
  }
}
