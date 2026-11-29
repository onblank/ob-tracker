import { z } from 'zod';
import type {
  Clock,
  IdGenerator,
  SettingsRepository,
  UnitOfWork,
  Worker,
  WorkerRepository,
  PortableTransferCodec,
  PortableTransferRepository,
} from '@obt/contracts';
import { settingsSchema, type AppSettings } from '@obt/settings';

export interface BootstrapState {
  readonly needsOnboarding: boolean;
  readonly worker: Worker | null;
  readonly settings: AppSettings;
}

export class GetBootstrapState {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly settings: SettingsRepository,
  ) {}
  public execute(): BootstrapState {
    const worker = this.workers.getLocal();
    return { needsOnboarding: worker === null, worker, settings: this.settings.get() };
  }
}

const onboardingInputSchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  companyName: z.string().trim().max(160).nullable(),
  language: z.string().min(1),
  currencyCode: z.string().regex(/^[A-Z]{3}$/),
  defaultWorkType: z.enum(['billable', 'non_billable', 'learning']),
  defaultBillingModel: z.enum(['none', 'hourly']),
  defaultHourlyRateMinor: z.number().int().nonnegative().nullable(),
});
export type CompleteOnboardingInput = z.infer<typeof onboardingInputSchema>;

export class CompleteOnboarding {
  public constructor(
    private readonly workers: WorkerRepository,
    private readonly settings: SettingsRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}
  public execute(rawInput: CompleteOnboardingInput): BootstrapState {
    const input = onboardingInputSchema.parse({
      ...rawInput,
      companyName: rawInput.companyName?.trim() || null,
    });
    if (this.workers.getLocal())
      throw new Error('Onboarding has already been completed for this installation.');
    const now = this.clock.now().toISOString();
    return this.unitOfWork.transaction(() => {
      const worker: Worker = {
        id: this.ids.generate(),
        displayName: input.displayName,
        companyName: input.companyName,
        createdAt: now,
        updatedAt: now,
      };
      this.workers.create(worker);
      const updatedSettings = settingsSchema.parse({
        ...this.settings.get(),
        language: input.language,
        defaultCurrencyCode: input.currencyCode,
        defaultWorkType: input.defaultWorkType,
        defaultBillingModel: input.defaultBillingModel,
        defaultHourlyRateMinor: input.defaultHourlyRateMinor,
      });
      this.settings.update(updatedSettings);
      return { needsOnboarding: false, worker, settings: updatedSettings };
    });
  }
}

const desktopPreferencesSchema = z.object({
  idleDetectionEnabled: z.boolean(),
  idleThresholdSeconds: z.number().int().min(60).max(86_400),
  globalShortcut: z.string().trim().min(1).max(80).nullable(),
  minimizeToTray: z.boolean(),
});
export type UpdateDesktopPreferencesInput = z.input<typeof desktopPreferencesSchema>;

export class UpdateDesktopPreferences {
  public constructor(private readonly settings: SettingsRepository) {}

  public execute(rawInput: UpdateDesktopPreferencesInput): AppSettings {
    const input = desktopPreferencesSchema.parse(rawInput);
    const next = settingsSchema.parse({ ...this.settings.get(), ...input });
    this.settings.update(next);
    return next;
  }
}

const backupPreferencesSchema = z.object({
  backupReminderDays: z.number().int().min(1).max(365),
  backupRetentionCount: z.number().int().min(1).max(50),
  backupDirectory: z.string().trim().min(1).max(2_048).nullable(),
});
export type UpdateBackupPreferencesInput = z.input<typeof backupPreferencesSchema>;

export class UpdateBackupPreferences {
  public constructor(private readonly settings: SettingsRepository) {}

  public execute(rawInput: UpdateBackupPreferencesInput): AppSettings {
    const input = backupPreferencesSchema.parse(rawInput);
    const next = settingsSchema.parse({ ...this.settings.get(), ...input });
    this.settings.update(next);
    return next;
  }
}

export class ExportPortableData {
  public constructor(
    private readonly repository: PortableTransferRepository,
    private readonly codec: PortableTransferCodec,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly appVersion: string,
  ) {}

  public execute(): Uint8Array {
    const data = this.repository.exportData();
    if (data.workers.length !== 1) throw new Error('Portable export requires one local worker.');
    return this.codec.serialize(data, {
      exportId: this.ids.generate(),
      appVersion: this.appVersion,
      exportedAt: this.clock.now().toISOString(),
    });
  }
}

export class ImportPortableData {
  public constructor(
    private readonly repository: PortableTransferRepository,
    private readonly codec: PortableTransferCodec,
  ) {}

  public preview(bytes: Uint8Array) {
    const parsed = this.codec.parse(bytes);
    return {
      workerName: parsed.data.workers[0]?.displayName ?? 'Unknown Worker',
      recordCount:
        parsed.data.workers.length +
        parsed.data.clients.length +
        parsed.data.projects.length +
        parsed.data.tasks.length +
        parsed.data.billingTerms.length +
        parsed.data.timeEntries.length,
      schemaVersion: parsed.metadata.schemaVersion,
      exportId: parsed.metadata.exportId,
    };
  }

  public execute(bytes: Uint8Array, sourceFilename: string | null) {
    const parsed = this.codec.parse(bytes);
    return this.repository.importData(parsed.data, {
      ...parsed.metadata,
      sourceFilename,
    });
  }
}

export * from './tracking';
