import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  BillingPreview,
  BillingPreviewInput,
  DailyHistory,
  SetBillingTermInput,
  TrackerState,
} from '@obt/application';
import type { EntityStatus, WorkType } from '@obt/domain';

export function formatDuration(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = safeSeconds % 60;
  return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
}

function currencyDigits(currencyCode: string): number {
  try {
    return (
      new Intl.NumberFormat('en', {
        style: 'currency',
        currency: currencyCode,
      }).resolvedOptions().maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

function budgetInput(amountMinor: number | null, currencyCode: string | null): string {
  if (amountMinor === null || currencyCode === null) return '';
  return (amountMinor / 10 ** currencyDigits(currencyCode)).toFixed(currencyDigits(currencyCode));
}

function parseBudgetInput(amount: string, currencyCode: string): number | null {
  if (!amount.trim()) return null;
  const parsed = Number(amount);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error('Enter a valid non-negative budget.');
  return Math.round(parsed * 10 ** currencyDigits(currencyCode));
}

function formatBudget(amountMinor: number, currencyCode: string): string {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currencyCode }).format(
      amountMinor / 10 ** currencyDigits(currencyCode),
    );
  } catch {
    return `${amountMinor} ${currencyCode}`;
  }
}

function useActiveDuration(startedAt: string | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt) return undefined;
    const interval = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(interval);
  }, [startedAt]);
  return startedAt ? Math.max(0, (now - new Date(startedAt).getTime()) / 1_000) : 0;
}

export function DashboardView({
  tracker,
  onOpenTimer,
}: {
  tracker: TrackerState;
  onOpenTimer(): void;
}) {
  const activeSeconds = useActiveDuration(tracker.activeEntry?.startedAt ?? null);
  const active = tracker.activeEntry;
  const totals = tracker.todayTotals;
  return (
    <>
      <section className="hero-card">
        <div>
          <span className="eyebrow">TODAY</span>
          <h2>{active ? `${active.clientName} · ${active.projectName}` : 'Ready when you are.'}</h2>
          <p>
            {active?.note ||
              (active
                ? 'Timer running locally on this computer.'
                : 'Create a client and project, then record your first session.')}
          </p>
          {!active && (
            <button className="hero-action" type="button" onClick={onOpenTimer}>
              Start tracking
            </button>
          )}
        </div>
        <div className="hero-clock">{active ? formatDuration(activeSeconds) : '00:00:00'}</div>
      </section>
      <section className="kpi-grid">
        {[
          ['Tracked', totals.trackedSeconds],
          ['Billable', totals.billableSeconds],
          ['Non-billable', totals.nonBillableSeconds],
          ['Learning', totals.learningSeconds],
        ].map(([label, seconds]) => (
          <article className="kpi-card" key={label}>
            <span>{label}</span>
            <strong>{formatDuration(Number(seconds))}</strong>
          </article>
        ))}
      </section>
      <section className="data-card">
        <div className="section-heading">
          <div>
            <span className="eyebrow">TODAY</span>
            <h3>Recent entries</h3>
          </div>
        </div>
        <EntryList entries={tracker.todayEntries.slice(0, 5)} />
      </section>
    </>
  );
}

export function ClientsView({
  tracker,
  busy,
  onCreate,
  onUpdate,
  onArchive,
  onRestore,
  onToggleFavorite,
}: {
  tracker: TrackerState;
  busy: boolean;
  onCreate(input: { name: string; description: string }): Promise<void>;
  onUpdate(input: {
    id: string;
    name: string;
    description: string;
    workType: WorkType;
  }): Promise<boolean>;
  onArchive(id: string): Promise<boolean>;
  onRestore(id: string): Promise<boolean>;
  onToggleFavorite(id: string): Promise<boolean>;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editWorkType, setEditWorkType] = useState<WorkType>('billable');
  const [query, setQuery] = useState('');
  const favoriteIds = new Set(
    tracker.favorites
      .filter((favorite) => favorite.kind === 'client')
      .map((favorite) => favorite.entityId),
  );
  const filteredClients = tracker.clients.filter((client) =>
    `${client.name} ${client.description}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  async function submit(event: FormEvent) {
    event.preventDefault();
    await onCreate({ name, description });
    setName('');
    setDescription('');
  }
  return (
    <div className="split-view">
      <section className="data-card">
        <div className="section-heading">
          <div>
            <span className="eyebrow">WORKSPACE</span>
            <h2>Clients</h2>
          </div>
          <span className="count-badge">
            {tracker.clients.filter((client) => !client.archivedAt).length}
          </span>
        </div>
        <label className="search-field">
          Search clients
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Name or description"
          />
        </label>
        {filteredClients.length === 0 ? (
          <EmptyState
            title="No clients yet"
            text="Create the first client to organize projects and time entries."
          />
        ) : (
          <div className="entity-list">
            {filteredClients.map((client) => {
              const editing = editingId === client.id;
              return (
                <article
                  className={`entity-row ${client.archivedAt ? 'entity-row--archived' : ''}`}
                  key={client.id}
                >
                  <span className="entity-dot" />
                  {editing ? (
                    <div className="entity-edit-fields">
                      <input
                        aria-label="Client name"
                        maxLength={180}
                        value={editName}
                        onChange={(event) => setEditName(event.target.value)}
                      />
                      <input
                        aria-label="Client description"
                        maxLength={2000}
                        value={editDescription}
                        onChange={(event) => setEditDescription(event.target.value)}
                      />
                      <label>
                        Work type
                        <select
                          value={editWorkType}
                          onChange={(event) => setEditWorkType(event.target.value as WorkType)}
                        >
                          <option value="billable">Billable</option>
                          <option value="non_billable">Non-billable</option>
                          <option value="learning">Learning</option>
                        </select>
                      </label>
                    </div>
                  ) : (
                    <div className="entity-row-content">
                      <strong>{client.name}</strong>
                      <p>{client.description || `${client.workType.replace('_', '-')} work`}</p>
                      {client.archivedAt && <small>Archived</small>}
                    </div>
                  )}
                  <div className="entity-row-actions">
                    {editing ? (
                      <>
                        <button
                          className="text-button"
                          disabled={busy || !editName.trim()}
                          onClick={async () => {
                            if (
                              await onUpdate({
                                id: client.id,
                                name: editName,
                                description: editDescription,
                                workType: editWorkType,
                              })
                            )
                              setEditingId(null);
                          }}
                          type="button"
                        >
                          Save
                        </button>
                        <button
                          className="text-button"
                          onClick={() => setEditingId(null)}
                          type="button"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          className="text-button"
                          aria-label={
                            favoriteIds.has(client.id) ? 'Remove favorite' : 'Add favorite'
                          }
                          onClick={() => void onToggleFavorite(client.id)}
                          type="button"
                        >
                          {favoriteIds.has(client.id) ? '★' : '☆'}
                        </button>
                        <button
                          className="text-button"
                          onClick={() => {
                            setEditingId(client.id);
                            setEditName(client.name);
                            setEditDescription(client.description);
                            setEditWorkType(client.workType);
                          }}
                          type="button"
                        >
                          Edit
                        </button>
                        {client.archivedAt ? (
                          <button
                            className="text-button"
                            disabled={busy}
                            onClick={() => void onRestore(client.id)}
                            type="button"
                          >
                            Restore
                          </button>
                        ) : (
                          <button
                            className="text-button"
                            disabled={busy}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Archive ${client.name}? Existing time entries will remain available.`,
                                )
                              )
                                void onArchive(client.id);
                            }}
                            type="button"
                          >
                            Archive
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
      <form
        className="side-form"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <span className="eyebrow">NEW CLIENT</span>
        <h2>Create a client</h2>
        <p>Defaults from onboarding are applied locally.</p>
        <label>
          Name
          <input
            required
            maxLength={180}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Acme Studio"
          />
        </label>
        <label>
          Description <small>(optional)</small>
          <input
            maxLength={2000}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Website redesign"
          />
        </label>
        <button className="primary-button" disabled={busy} type="submit">
          {busy ? 'Saving…' : 'Create client'}
        </button>
      </form>
    </div>
  );
}

export function ProjectsView({
  tracker,
  busy,
  onCreate,
  onUpdate,
  onSetStatus,
  onArchive,
  onRestore,
  onToggleFavorite,
}: {
  tracker: TrackerState;
  busy: boolean;
  onCreate(input: { clientId: string; name: string; description: string }): Promise<void>;
  onUpdate(input: {
    id: string;
    name: string;
    description: string;
    estimatedSeconds: number | null;
    budgetAmountMinor: number | null;
    budgetCurrencyCode: string | null;
    workTypeOverride: WorkType | null;
  }): Promise<boolean>;
  onSetStatus(input: { id: string; status: EntityStatus }): Promise<boolean>;
  onArchive(id: string): Promise<boolean>;
  onRestore(id: string): Promise<boolean>;
  onToggleFavorite(id: string): Promise<boolean>;
}) {
  const activeClients = tracker.clients.filter((client) => client.archivedAt === null);
  const [clientId, setClientId] = useState(activeClients[0]?.id ?? '');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editEstimateHours, setEditEstimateHours] = useState('');
  const [editBudget, setEditBudget] = useState('');
  const [editBudgetCurrency, setEditBudgetCurrency] = useState('EUR');
  const [editWorkTypeOverride, setEditWorkTypeOverride] = useState<WorkType | null>(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const clientsById = useMemo(
    () => new Map(tracker.clients.map((client) => [client.id, client])),
    [tracker.clients],
  );
  const favoriteIds = new Set(
    tracker.favorites
      .filter((favorite) => favorite.kind === 'project')
      .map((favorite) => favorite.entityId),
  );
  const actualsByProject = new Map<string, number>();
  for (const actual of tracker.workActuals)
    actualsByProject.set(
      actual.projectId,
      (actualsByProject.get(actual.projectId) ?? 0) + actual.trackedSeconds,
    );
  const visibleProjects = tracker.projects.filter((project) => {
    const parentName = clientsById.get(project.clientId)?.name ?? '';
    const hierarchyArchived =
      project.archivedAt !== null || clientsById.get(project.clientId)?.archivedAt !== null;
    const matchesQuery = `${project.name} ${project.description} ${parentName}`
      .toLowerCase()
      .includes(query.trim().toLowerCase());
    return (
      matchesQuery &&
      (statusFilter === 'all' ||
        (statusFilter === 'archived'
          ? hierarchyArchived
          : !hierarchyArchived && project.status === statusFilter))
    );
  });
  async function submit(event: FormEvent) {
    event.preventDefault();
    await onCreate({ clientId, name, description });
    setName('');
    setDescription('');
  }
  return (
    <div className="split-view">
      <section className="data-card">
        <div className="section-heading">
          <div>
            <span className="eyebrow">WORKSPACE</span>
            <h2>Projects</h2>
          </div>
          <span className="count-badge">
            {tracker.projects.filter((project) => !project.archivedAt).length}
          </span>
        </div>
        <div className="hierarchy-filters">
          <label className="search-field">
            Search projects
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Project, client or description"
            />
          </label>
          <label>
            Status
            <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="all">All</option>
              <option value="not_started">Not started</option>
              <option value="in_progress">In progress</option>
              <option value="completed">Completed</option>
              <option value="archived">Archived</option>
            </select>
          </label>
        </div>
        {visibleProjects.length === 0 ? (
          <EmptyState
            title="No projects yet"
            text="Every timer needs a project belonging to a client."
          />
        ) : (
          <div className="entity-list">
            {visibleProjects.map((project) => {
              const editing = editingId === project.id;
              const active =
                project.archivedAt === null &&
                clientsById.get(project.clientId)?.archivedAt === null;
              return (
                <article
                  className={`entity-row ${active ? '' : 'entity-row--archived'}`}
                  key={project.id}
                >
                  <span className={`status-dot status-${project.status}`} />
                  {editing ? (
                    <div className="entity-edit-fields">
                      <input
                        aria-label="Project name"
                        maxLength={180}
                        value={editName}
                        onChange={(event) => setEditName(event.target.value)}
                      />
                      <input
                        aria-label="Estimate in hours"
                        type="number"
                        min="0.01"
                        step="0.25"
                        placeholder="Estimate (hours)"
                        value={editEstimateHours}
                        onChange={(event) => setEditEstimateHours(event.target.value)}
                      />
                      <label>
                        Work type
                        <select
                          value={editWorkTypeOverride ?? 'inherit'}
                          onChange={(event) =>
                            setEditWorkTypeOverride(
                              event.target.value === 'inherit'
                                ? null
                                : (event.target.value as WorkType),
                            )
                          }
                        >
                          <option value="inherit">Inherit</option>
                          <option value="billable">Billable</option>
                          <option value="non_billable">Non-billable</option>
                          <option value="learning">Learning</option>
                        </select>
                      </label>
                      <div className="budget-edit">
                        <input
                          aria-label="Budget amount"
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder="Budget"
                          value={editBudget}
                          onChange={(event) => setEditBudget(event.target.value)}
                        />
                        <input
                          aria-label="Budget currency"
                          maxLength={3}
                          minLength={3}
                          placeholder="EUR"
                          value={editBudgetCurrency}
                          onChange={(event) =>
                            setEditBudgetCurrency(event.target.value.toUpperCase())
                          }
                        />
                      </div>
                      <input
                        aria-label="Project description"
                        maxLength={2000}
                        value={editDescription}
                        onChange={(event) => setEditDescription(event.target.value)}
                      />
                    </div>
                  ) : (
                    <div className="entity-row-content">
                      <strong>{project.name}</strong>
                      <p>
                        {clientsById.get(project.clientId)?.name} ·{' '}
                        {project.status.replace('_', ' ')}
                      </p>
                      <small>
                        Actual {formatDuration(actualsByProject.get(project.id) ?? 0)}
                        {project.estimatedSeconds !== null
                          ? ` / Estimate ${formatDuration(project.estimatedSeconds)}`
                          : ''}
                      </small>
                      {project.budgetAmountMinor !== null && project.budgetCurrencyCode && (
                        <small>
                          Budget{' '}
                          {formatBudget(project.budgetAmountMinor, project.budgetCurrencyCode)}
                        </small>
                      )}
                      {!active && (
                        <small>{project.archivedAt ? 'Archived' : 'Client archived'}</small>
                      )}
                    </div>
                  )}
                  <div className="entity-row-actions">
                    {editing ? (
                      <>
                        <button
                          className="text-button"
                          disabled={busy || !editName.trim()}
                          onClick={async () => {
                            if (
                              await onUpdate({
                                id: project.id,
                                name: editName,
                                description: editDescription,
                                estimatedSeconds: editEstimateHours.trim()
                                  ? Math.round(Number(editEstimateHours) * 3600)
                                  : null,
                                budgetAmountMinor: parseBudgetInput(editBudget, editBudgetCurrency),
                                budgetCurrencyCode: editBudget.trim() ? editBudgetCurrency : null,
                                workTypeOverride: editWorkTypeOverride,
                              })
                            )
                              setEditingId(null);
                          }}
                          type="button"
                        >
                          Save
                        </button>
                        <button
                          className="text-button"
                          onClick={() => setEditingId(null)}
                          type="button"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          className="text-button"
                          aria-label={
                            favoriteIds.has(project.id) ? 'Remove favorite' : 'Add favorite'
                          }
                          onClick={() => void onToggleFavorite(project.id)}
                          type="button"
                        >
                          {favoriteIds.has(project.id) ? '★' : '☆'}
                        </button>
                        {active && (
                          <select
                            aria-label={`${project.name} status`}
                            value={project.status}
                            onChange={(event) =>
                              void onSetStatus({
                                id: project.id,
                                status: event.target.value as EntityStatus,
                              })
                            }
                            disabled={busy}
                          >
                            <option value="not_started">Not started</option>
                            <option value="in_progress">In progress</option>
                            <option value="completed">Completed</option>
                          </select>
                        )}
                        <button
                          className="text-button"
                          onClick={() => {
                            setEditingId(project.id);
                            setEditName(project.name);
                            setEditDescription(project.description);
                            setEditEstimateHours(
                              project.estimatedSeconds === null
                                ? ''
                                : String(project.estimatedSeconds / 3600),
                            );
                            setEditBudget(
                              budgetInput(project.budgetAmountMinor, project.budgetCurrencyCode),
                            );
                            setEditBudgetCurrency(project.budgetCurrencyCode ?? 'EUR');
                            setEditWorkTypeOverride(project.workTypeOverride);
                          }}
                          type="button"
                        >
                          Edit
                        </button>
                        {project.archivedAt ? (
                          <button
                            className="text-button"
                            disabled={
                              busy || clientsById.get(project.clientId)?.archivedAt !== null
                            }
                            onClick={() => void onRestore(project.id)}
                            type="button"
                          >
                            Restore
                          </button>
                        ) : (
                          <button
                            className="text-button"
                            disabled={busy}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Archive ${project.name}? Existing time entries will remain available.`,
                                )
                              )
                                void onArchive(project.id);
                            }}
                            type="button"
                          >
                            Archive
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
      <form
        className="side-form"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <span className="eyebrow">NEW PROJECT</span>
        <h2>Create a project</h2>
        <p>Projects are the minimum tracking target in OB-Tracker.</p>
        {activeClients.length === 0 ? (
          <EmptyState
            title="Create a client first"
            text="A project cannot exist without a client."
          />
        ) : (
          <>
            <label>
              Client
              <select
                required
                value={clientId}
                onChange={(event) => setClientId(event.target.value)}
              >
                {activeClients.map((client) => (
                  <option key={client.id} value={client.id}>
                    {client.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Name
              <input
                required
                maxLength={180}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Launch campaign"
              />
            </label>
            <label>
              Description <small>(optional)</small>
              <input
                maxLength={2000}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="Initial scope"
              />
            </label>
            <button className="primary-button" disabled={busy || !clientId} type="submit">
              {busy ? 'Saving…' : 'Create project'}
            </button>
          </>
        )}
      </form>
    </div>
  );
}

export function TasksView({
  tracker,
  busy,
  onCreate,
  onUpdate,
  onSetStatus,
  onArchive,
  onRestore,
  onToggleFavorite,
}: {
  tracker: TrackerState;
  busy: boolean;
  onCreate(input: { projectId: string; name: string; description: string }): Promise<void>;
  onUpdate(input: {
    id: string;
    name: string;
    description: string;
    estimatedSeconds: number | null;
    budgetAmountMinor: number | null;
    budgetCurrencyCode: string | null;
    workTypeOverride: WorkType | null;
  }): Promise<boolean>;
  onSetStatus(input: { id: string; status: EntityStatus }): Promise<boolean>;
  onArchive(id: string): Promise<boolean>;
  onRestore(id: string): Promise<boolean>;
  onToggleFavorite(id: string): Promise<boolean>;
}) {
  const clientsById = useMemo(
    () => new Map(tracker.clients.map((client) => [client.id, client])),
    [tracker.clients],
  );
  const projectsById = useMemo(
    () => new Map(tracker.projects.map((project) => [project.id, project])),
    [tracker.projects],
  );
  const eligibleProjects = tracker.projects.filter(
    (project) =>
      project.archivedAt === null &&
      project.status !== 'completed' &&
      clientsById.get(project.clientId)?.archivedAt === null,
  );
  const [projectId, setProjectId] = useState(eligibleProjects[0]?.id ?? '');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editEstimateHours, setEditEstimateHours] = useState('');
  const [editBudget, setEditBudget] = useState('');
  const [editBudgetCurrency, setEditBudgetCurrency] = useState('EUR');
  const [editWorkTypeOverride, setEditWorkTypeOverride] = useState<WorkType | null>(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const favoriteIds = new Set(
    tracker.favorites
      .filter((favorite) => favorite.kind === 'task')
      .map((favorite) => favorite.entityId),
  );
  const actualsByTask = new Map<string, number>();
  for (const actual of tracker.workActuals)
    if (actual.taskId) actualsByTask.set(actual.taskId, actual.trackedSeconds);
  const visibleTasks = tracker.tasks.filter((task) => {
    const project = projectsById.get(task.projectId);
    const clientName = project ? (clientsById.get(project.clientId)?.name ?? '') : '';
    const hierarchyArchived =
      task.archivedAt !== null ||
      project?.archivedAt !== null ||
      (project ? clientsById.get(project.clientId)?.archivedAt !== null : true);
    const matchesQuery = `${task.name} ${task.description} ${project?.name ?? ''} ${clientName}`
      .toLowerCase()
      .includes(query.trim().toLowerCase());
    return (
      matchesQuery &&
      (statusFilter === 'all' ||
        (statusFilter === 'archived'
          ? hierarchyArchived
          : !hierarchyArchived && task.status === statusFilter))
    );
  });
  async function submit(event: FormEvent) {
    event.preventDefault();
    await onCreate({ projectId, name, description });
    setName('');
    setDescription('');
  }
  return (
    <div className="split-view">
      <section className="data-card">
        <div className="section-heading">
          <div>
            <span className="eyebrow">WORKSPACE</span>
            <h2>Tasks</h2>
          </div>
          <span className="count-badge">
            {tracker.tasks.filter((task) => task.archivedAt === null).length}
          </span>
        </div>
        <div className="hierarchy-filters">
          <label className="search-field">
            Search tasks
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Task, project or client"
            />
          </label>
          <label>
            Status
            <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="all">All</option>
              <option value="not_started">Not started</option>
              <option value="in_progress">In progress</option>
              <option value="completed">Completed</option>
              <option value="archived">Archived</option>
            </select>
          </label>
        </div>
        {visibleTasks.length === 0 ? (
          <EmptyState
            title="No tasks yet"
            text="Tasks are optional. Add one when you want more detail in your time entries."
          />
        ) : (
          <div className="entity-list">
            {visibleTasks.map((task) => {
              const project = projectsById.get(task.projectId);
              const client = project ? clientsById.get(project.clientId) : null;
              const active =
                task.archivedAt === null &&
                project?.archivedAt === null &&
                project.status !== 'completed' &&
                client?.archivedAt === null;
              const editing = editingId === task.id;
              return (
                <article
                  className={`entity-row ${active ? '' : 'entity-row--archived'}`}
                  key={task.id}
                >
                  <span className={`status-dot status-${task.status}`} />
                  {editing ? (
                    <div className="entity-edit-fields">
                      <input
                        aria-label="Task name"
                        maxLength={180}
                        value={editName}
                        onChange={(event) => setEditName(event.target.value)}
                      />
                      <input
                        aria-label="Estimate in hours"
                        type="number"
                        min="0.01"
                        step="0.25"
                        placeholder="Estimate (hours)"
                        value={editEstimateHours}
                        onChange={(event) => setEditEstimateHours(event.target.value)}
                      />
                      <label>
                        Work type
                        <select
                          value={editWorkTypeOverride ?? 'inherit'}
                          onChange={(event) =>
                            setEditWorkTypeOverride(
                              event.target.value === 'inherit'
                                ? null
                                : (event.target.value as WorkType),
                            )
                          }
                        >
                          <option value="inherit">Inherit</option>
                          <option value="billable">Billable</option>
                          <option value="non_billable">Non-billable</option>
                          <option value="learning">Learning</option>
                        </select>
                      </label>
                      <div className="budget-edit">
                        <input
                          aria-label="Budget amount"
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder="Budget"
                          value={editBudget}
                          onChange={(event) => setEditBudget(event.target.value)}
                        />
                        <input
                          aria-label="Budget currency"
                          maxLength={3}
                          minLength={3}
                          placeholder="EUR"
                          value={editBudgetCurrency}
                          onChange={(event) =>
                            setEditBudgetCurrency(event.target.value.toUpperCase())
                          }
                        />
                      </div>
                      <input
                        aria-label="Task description"
                        maxLength={2000}
                        value={editDescription}
                        onChange={(event) => setEditDescription(event.target.value)}
                      />
                    </div>
                  ) : (
                    <div className="entity-row-content">
                      <strong>{task.name}</strong>
                      <p>
                        {client?.name ?? 'Unknown client'} · {project?.name ?? 'Unknown project'} ·{' '}
                        {task.status.replace('_', ' ')}
                      </p>
                      {task.description && <p>{task.description}</p>}
                      <small>
                        Actual {formatDuration(actualsByTask.get(task.id) ?? 0)}
                        {task.estimatedSeconds !== null
                          ? ` / Estimate ${formatDuration(task.estimatedSeconds)}`
                          : ''}
                      </small>
                      {task.budgetAmountMinor !== null && task.budgetCurrencyCode && (
                        <small>
                          Budget {formatBudget(task.budgetAmountMinor, task.budgetCurrencyCode)}
                        </small>
                      )}
                      {!active && (
                        <small>
                          {task.archivedAt ? 'Archived' : 'Parent project or client inactive'}
                        </small>
                      )}
                    </div>
                  )}
                  <div className="entity-row-actions">
                    {editing ? (
                      <>
                        <button
                          className="text-button"
                          disabled={busy || !editName.trim()}
                          onClick={async () => {
                            if (
                              await onUpdate({
                                id: task.id,
                                name: editName,
                                description: editDescription,
                                estimatedSeconds: editEstimateHours.trim()
                                  ? Math.round(Number(editEstimateHours) * 3600)
                                  : null,
                                budgetAmountMinor: parseBudgetInput(editBudget, editBudgetCurrency),
                                budgetCurrencyCode: editBudget.trim() ? editBudgetCurrency : null,
                                workTypeOverride: editWorkTypeOverride,
                              })
                            )
                              setEditingId(null);
                          }}
                          type="button"
                        >
                          Save
                        </button>
                        <button
                          className="text-button"
                          onClick={() => setEditingId(null)}
                          type="button"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          className="text-button"
                          aria-label={favoriteIds.has(task.id) ? 'Remove favorite' : 'Add favorite'}
                          onClick={() => void onToggleFavorite(task.id)}
                          type="button"
                        >
                          {favoriteIds.has(task.id) ? '★' : '☆'}
                        </button>
                        {active && (
                          <select
                            aria-label={`${task.name} status`}
                            value={task.status}
                            onChange={(event) =>
                              void onSetStatus({
                                id: task.id,
                                status: event.target.value as EntityStatus,
                              })
                            }
                            disabled={busy}
                          >
                            <option value="not_started">Not started</option>
                            <option value="in_progress">In progress</option>
                            <option value="completed">Completed</option>
                          </select>
                        )}
                        <button
                          className="text-button"
                          onClick={() => {
                            setEditingId(task.id);
                            setEditName(task.name);
                            setEditDescription(task.description);
                            setEditEstimateHours(
                              task.estimatedSeconds === null
                                ? ''
                                : String(task.estimatedSeconds / 3600),
                            );
                            setEditBudget(
                              budgetInput(task.budgetAmountMinor, task.budgetCurrencyCode),
                            );
                            setEditBudgetCurrency(task.budgetCurrencyCode ?? 'EUR');
                            setEditWorkTypeOverride(task.workTypeOverride);
                          }}
                          type="button"
                        >
                          Edit
                        </button>
                        {task.archivedAt ? (
                          <button
                            className="text-button"
                            disabled={
                              busy ||
                              !project ||
                              project.archivedAt !== null ||
                              client?.archivedAt !== null
                            }
                            onClick={() => void onRestore(task.id)}
                            type="button"
                          >
                            Restore
                          </button>
                        ) : (
                          <button
                            className="text-button"
                            disabled={busy}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Archive ${task.name}? Existing time entries will remain available.`,
                                )
                              )
                                void onArchive(task.id);
                            }}
                            type="button"
                          >
                            Archive
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
      <form className="side-form" onSubmit={(event) => void submit(event)}>
        <span className="eyebrow">NEW TASK</span>
        <h2>Create a task</h2>
        <p>Tasks are optional; time entries always retain their Client and Project.</p>
        {eligibleProjects.length === 0 ? (
          <EmptyState
            title="Create an active project first"
            text="Tasks can be added to active projects only."
          />
        ) : (
          <>
            <label>
              Project
              <select
                required
                value={projectId}
                onChange={(event) => setProjectId(event.target.value)}
              >
                {eligibleProjects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {clientsById.get(project.clientId)?.name} · {project.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Name
              <input
                required
                maxLength={180}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Prepare first draft"
              />
            </label>
            <label>
              Description <small>(optional)</small>
              <input
                maxLength={2000}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </label>
            <button className="primary-button" disabled={busy || !projectId} type="submit">
              {busy ? 'Saving…' : 'Create task'}
            </button>
          </>
        )}
      </form>
    </div>
  );
}

export function BillingView({
  tracker,
  busy,
  onSetTerm,
  onPreview,
}: {
  tracker: TrackerState;
  busy: boolean;
  onSetTerm(input: SetBillingTermInput): Promise<boolean>;
  onPreview(input: BillingPreviewInput): Promise<BillingPreview>;
}) {
  const clients = tracker.clients.filter((client) => client.archivedAt === null);
  const [kind, setKind] = useState<'client' | 'project' | 'task'>('client');
  const [clientId, setClientId] = useState(clients[0]?.id ?? '');
  const [projectId, setProjectId] = useState('');
  const [taskId, setTaskId] = useState('');
  const [model, setModel] = useState<'inherit' | 'none' | 'hourly' | 'fixed'>('hourly');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('EUR');
  const [effectiveFrom, setEffectiveFrom] = useState(() =>
    toLocalDateTimeValue(new Date(Date.now() + 60_000)),
  );
  const [previewAt, setPreviewAt] = useState(() => toLocalDateTimeValue(new Date()));
  const [preview, setPreview] = useState<BillingPreview | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const projects = tracker.projects.filter(
    (project) => project.clientId === clientId && project.archivedAt === null,
  );
  const tasks = tracker.tasks.filter(
    (task) => task.projectId === projectId && task.archivedAt === null,
  );
  const targetId = kind === 'client' ? clientId : kind === 'project' ? projectId : taskId;
  const targetTerms = tracker.billingTerms.filter((term) =>
    kind === 'client'
      ? term.clientId === targetId
      : kind === 'project'
        ? term.projectId === targetId
        : term.taskId === targetId,
  );

  function updateKind(nextKind: 'client' | 'project' | 'task') {
    setKind(nextKind);
    setModel(nextKind === 'client' ? 'hourly' : 'inherit');
    setAmount('');
  }

  async function submitTerm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError(null);
    try {
      if (!targetId) throw new Error('Select an active billing target.');
      const minor =
        model === 'hourly' || model === 'fixed' ? parseBudgetInput(amount, currency) : null;
      if ((model === 'hourly' || model === 'fixed') && minor === null)
        throw new Error('Enter an amount for this billing model.');
      const ok = await onSetTerm({
        kind,
        entityId: targetId,
        billingModel: model,
        hourlyRateMinor: model === 'hourly' ? minor : null,
        fixedAmountMinor: model === 'fixed' ? minor : null,
        currencyCode: model === 'hourly' || model === 'fixed' ? currency : null,
        effectiveFrom: new Date(effectiveFrom).toISOString(),
      });
      if (ok) {
        setAmount('');
        setEffectiveFrom(toLocalDateTimeValue(new Date(Date.now() + 60_000)));
      }
    } catch (reason) {
      setLocalError(reason instanceof Error ? reason.message : 'Unable to set billing terms.');
    }
  }

  async function submitPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError(null);
    setPreview(null);
    try {
      if (!clientId) throw new Error('Select a client to preview billing.');
      setPreview(
        await onPreview({
          clientId,
          projectId: kind === 'client' ? null : projectId || null,
          taskId: kind === 'task' ? taskId || null : null,
          at: new Date(previewAt).toISOString(),
        }),
      );
    } catch (reason) {
      setLocalError(reason instanceof Error ? reason.message : 'Unable to preview billing.');
    }
  }

  return (
    <div className="entity-workspace">
      <section className="feature-placeholder">
        <span className="eyebrow">EFFECTIVE DATED TERMS</span>
        <h2>Billing follows the work hierarchy</h2>
        <p>
          Terms inherit from Client to Project to Task. New terms apply from their effective date;
          earlier time entries keep their saved billing snapshots.
        </p>
      </section>
      {localError && (
        <p className="form-error" role="alert">
          {localError}
        </p>
      )}
      <div className="entity-columns">
        <form className="side-form" onSubmit={(event) => void submitTerm(event)}>
          <span className="eyebrow">NEW BILLING TERM</span>
          <label>
            Scope
            <select
              value={kind}
              onChange={(event) => updateKind(event.target.value as typeof kind)}
            >
              <option value="client">Client</option>
              <option value="project">Project</option>
              <option value="task">Task</option>
            </select>
          </label>
          <label>
            Client
            <select
              value={clientId}
              onChange={(event) => {
                setClientId(event.target.value);
                setProjectId('');
                setTaskId('');
              }}
            >
              <option value="">Select client</option>
              {clients.map((client) => (
                <option key={client.id} value={client.id}>
                  {client.name}
                </option>
              ))}
            </select>
          </label>
          {kind !== 'client' && (
            <label>
              Project
              <select
                value={projectId}
                onChange={(event) => {
                  setProjectId(event.target.value);
                  setTaskId('');
                }}
              >
                <option value="">Select project</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {kind === 'task' && (
            <label>
              Task
              <select value={taskId} onChange={(event) => setTaskId(event.target.value)}>
                <option value="">Select task</option>
                {tasks.map((task) => (
                  <option key={task.id} value={task.id}>
                    {task.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Billing model
            <select
              value={model}
              onChange={(event) => setModel(event.target.value as typeof model)}
            >
              {kind !== 'client' && <option value="inherit">Inherit from parent</option>}
              <option value="none">No billing</option>
              <option value="hourly">Hourly</option>
              {kind !== 'client' && <option value="fixed">Fixed price</option>}
            </select>
          </label>
          {(model === 'hourly' || model === 'fixed') && (
            <div className="budget-edit">
              <label>
                {model === 'hourly' ? 'Hourly rate' : 'Fixed amount'}
                <input
                  inputMode="decimal"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  placeholder="0.00"
                />
              </label>
              <label>
                Currency
                <input
                  maxLength={3}
                  value={currency}
                  onChange={(event) => setCurrency(event.target.value.toUpperCase())}
                />
              </label>
            </div>
          )}
          <label>
            Effective from
            <input
              type="datetime-local"
              value={effectiveFrom}
              onChange={(event) => setEffectiveFrom(event.target.value)}
            />
          </label>
          <button className="primary-button" disabled={busy || !targetId} type="submit">
            {busy ? 'Saving…' : 'Add billing term'}
          </button>
        </form>
        <section className="side-form">
          <span className="eyebrow">PREVIEW RESOLUTION</span>
          <h2>Check inherited settings</h2>
          <form onSubmit={(event) => void submitPreview(event)}>
            <label>
              Client
              <select
                value={clientId}
                onChange={(event) => {
                  setClientId(event.target.value);
                  setProjectId('');
                  setTaskId('');
                  setPreview(null);
                }}
              >
                <option value="">Select client</option>
                {clients.map((client) => (
                  <option key={client.id} value={client.id}>
                    {client.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Project
              <select
                value={projectId}
                onChange={(event) => {
                  setProjectId(event.target.value);
                  setTaskId('');
                  setPreview(null);
                }}
              >
                <option value="">Client level</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Task
              <select
                value={taskId}
                onChange={(event) => {
                  setTaskId(event.target.value);
                  setPreview(null);
                }}
              >
                <option value="">Project level</option>
                {tasks.map((task) => (
                  <option key={task.id} value={task.id}>
                    {task.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              At time
              <input
                type="datetime-local"
                value={previewAt}
                onChange={(event) => setPreviewAt(event.target.value)}
              />
            </label>
            <button className="secondary-button" type="submit">
              Preview
            </button>
          </form>
          {preview && (
            <div className="entity-row-content">
              <strong>Work type: {preview.workType}</strong>
              <span>Resolved from {preview.workTypeSource}</span>
              <strong>Billing: {preview.billingTerm?.billingModel ?? 'none'}</strong>
              <span>
                Resolved from {preview.billingSource}
                {preview.billingTerm?.currencyCode ? ` · ${preview.billingTerm.currencyCode}` : ''}
              </span>
              {preview.billingTerm?.hourlyRateMinor !== null &&
                preview.billingTerm?.hourlyRateMinor !== undefined && (
                  <span>
                    {formatBudget(
                      preview.billingTerm.hourlyRateMinor,
                      preview.billingTerm.currencyCode ?? 'EUR',
                    )}{' '}
                    / hour
                  </span>
                )}
              {preview.billingTerm?.fixedAmountMinor !== null &&
                preview.billingTerm?.fixedAmountMinor !== undefined && (
                  <span>
                    {formatBudget(
                      preview.billingTerm.fixedAmountMinor,
                      preview.billingTerm.currencyCode ?? 'EUR',
                    )}{' '}
                    fixed
                  </span>
                )}
            </div>
          )}
        </section>
      </div>
      <section className="entity-list">
        <span className="eyebrow">TERM HISTORY</span>
        {!targetTerms.length ? (
          <p className="empty-chart">
            No terms are configured directly at this level. The preview shows inherited terms.
          </p>
        ) : (
          targetTerms.map((term) => (
            <article className="entity-row" key={term.id}>
              <div className="entity-row-content">
                <strong>
                  {term.billingModel === 'hourly' && term.hourlyRateMinor !== null
                    ? `${formatBudget(term.hourlyRateMinor, term.currencyCode ?? 'EUR')} / hour`
                    : term.billingModel === 'fixed' && term.fixedAmountMinor !== null
                      ? `${formatBudget(term.fixedAmountMinor, term.currencyCode ?? 'EUR')} fixed`
                      : term.billingModel === 'none'
                        ? 'No billing'
                        : 'Inherited'}
                </strong>
                <span>
                  {new Date(term.effectiveFrom).toLocaleString()} →{' '}
                  {term.effectiveTo ? new Date(term.effectiveTo).toLocaleString() : 'Current'}
                </span>
              </div>
            </article>
          ))
        )}
      </section>
    </div>
  );
}

export function TimerView({
  tracker,
  busy,
  onStart,
  onSwitch,
  onStop,
  onOpenProjects,
}: {
  tracker: TrackerState;
  busy: boolean;
  onStart(input: { projectId: string; taskId: string | null; note: string }): Promise<void>;
  onSwitch(input: { projectId: string; taskId: string | null; note: string }): Promise<void>;
  onStop(): Promise<void>;
  onOpenProjects(): void;
}) {
  const clientsById = useMemo(
    () => new Map(tracker.clients.map((client) => [client.id, client])),
    [tracker.clients],
  );
  const favoriteProjectIds = new Set(
    tracker.favorites
      .filter((favorite) => favorite.kind === 'project')
      .map((favorite) => favorite.entityId),
  );
  const recentProjectOrder = new Map<string, number>();
  tracker.recentEntries.forEach((entry, index) => {
    if (!recentProjectOrder.has(entry.projectId)) recentProjectOrder.set(entry.projectId, index);
  });
  const availableProjects = tracker.projects
    .filter(
      (project) =>
        project.status !== 'completed' &&
        project.archivedAt === null &&
        clientsById.get(project.clientId)?.archivedAt === null,
    )
    .sort(
      (left, right) =>
        Number(!favoriteProjectIds.has(left.id)) - Number(!favoriteProjectIds.has(right.id)) ||
        (recentProjectOrder.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
          (recentProjectOrder.get(right.id) ?? Number.MAX_SAFE_INTEGER),
    );
  const [projectId, setProjectId] = useState(availableProjects[0]?.id ?? '');
  const [taskId, setTaskId] = useState('');
  const [note, setNote] = useState('');
  const activeSeconds = useActiveDuration(tracker.activeEntry?.startedAt ?? null);
  const favoriteTaskIds = new Set(
    tracker.favorites
      .filter((favorite) => favorite.kind === 'task')
      .map((favorite) => favorite.entityId),
  );
  const recentTaskOrder = new Map<string, number>();
  tracker.recentEntries.forEach((entry, index) => {
    if (entry.taskId && !recentTaskOrder.has(entry.taskId))
      recentTaskOrder.set(entry.taskId, index);
  });
  const availableTasks = tracker.tasks
    .filter(
      (task) =>
        task.projectId === projectId && task.archivedAt === null && task.status !== 'completed',
    )
    .sort(
      (left, right) =>
        Number(!favoriteTaskIds.has(left.id)) - Number(!favoriteTaskIds.has(right.id)) ||
        (recentTaskOrder.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
          (recentTaskOrder.get(right.id) ?? Number.MAX_SAFE_INTEGER),
    );
  if (tracker.activeEntry)
    return (
      <div className="timer-workspace">
        <section className="timer-panel active-timer">
          <span className="eyebrow">TRACKING NOW</span>
          <div className="timer-display">{formatDuration(activeSeconds)}</div>
          <h2>{tracker.activeEntry.projectName}</h2>
          <p>
            {tracker.activeEntry.clientName}
            {tracker.activeEntry.taskName ? ` · ${tracker.activeEntry.taskName}` : ''}
            {tracker.activeEntry.note ? ` · ${tracker.activeEntry.note}` : ''}
          </p>
          <button
            className="stop-button"
            disabled={busy}
            type="button"
            onClick={() => {
              void onStop();
            }}
          >
            {busy ? 'Stopping…' : '■ Stop timer'}
          </button>
        </section>
        <form
          className="side-form switch-timer-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!projectId || !window.confirm('Stop the current timer and start this one now?'))
              return;
            void onSwitch({ projectId, taskId: taskId || null, note });
          }}
        >
          <span className="eyebrow">SWITCH PROJECT</span>
          <h2>Start another timer</h2>
          <p>The current entry will be closed and a new one will start at the same moment.</p>
          <label>
            Project
            <select
              value={projectId}
              onChange={(event) => {
                setProjectId(event.target.value);
                setTaskId('');
              }}
            >
              {availableProjects.map((project) => (
                <option key={project.id} value={project.id}>
                  {favoriteProjectIds.has(project.id) ? '★ ' : ''}
                  {recentProjectOrder.has(project.id) ? '↻ ' : ''}
                  {clientsById.get(project.clientId)?.name} · {project.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Task <small>(optional)</small>
            <select value={taskId} onChange={(event) => setTaskId(event.target.value)}>
              <option value="">No task</option>
              {availableTasks.map((task) => (
                <option key={task.id} value={task.id}>
                  {favoriteTaskIds.has(task.id) ? '★ ' : ''}
                  {recentTaskOrder.has(task.id) ? '↻ ' : ''}
                  {task.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Note <small>(optional)</small>
            <input
              maxLength={2000}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="What will you work on?"
            />
          </label>
          <button className="primary-button" disabled={busy || !projectId} type="submit">
            {busy ? 'Switching…' : 'Switch timer'}
          </button>
        </form>
      </div>
    );
  if (availableProjects.length === 0)
    return (
      <section className="timer-panel">
        <EmptyState
          title="A project is required"
          text="Create a client and project before starting your first timer."
        />
        <button className="primary-button" type="button" onClick={onOpenProjects}>
          Open projects
        </button>
      </section>
    );
  async function submit(event: FormEvent) {
    event.preventDefault();
    await onStart({ projectId, taskId: taskId || null, note });
    setNote('');
  }
  return (
    <form
      className="timer-panel"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      <span className="eyebrow">NEW SESSION</span>
      <div className="timer-display muted">00:00:00</div>
      <h2>What are you working on?</h2>
      <label>
        Project
        <select
          value={projectId}
          onChange={(event) => {
            setProjectId(event.target.value);
            setTaskId('');
          }}
        >
          {availableProjects.map((project) => (
            <option key={project.id} value={project.id}>
              {favoriteProjectIds.has(project.id) ? '★ ' : ''}
              {recentProjectOrder.has(project.id) ? '↻ ' : ''}
              {clientsById.get(project.clientId)?.name} · {project.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Task <small>(optional)</small>
        <select value={taskId} onChange={(event) => setTaskId(event.target.value)}>
          <option value="">No task</option>
          {availableTasks.map((task) => (
            <option key={task.id} value={task.id}>
              {favoriteTaskIds.has(task.id) ? '★ ' : ''}
              {recentTaskOrder.has(task.id) ? '↻ ' : ''}
              {task.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Note <small>(optional)</small>
        <input
          maxLength={2000}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="What will you accomplish?"
        />
      </label>
      <button className="start-button" disabled={busy || !projectId} type="submit">
        {busy ? 'Starting…' : '▶ Start timer'}
      </button>
    </form>
  );
}

function toLocalDateTimeValue(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function localDateString(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function shiftCalendarDate(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  return localDateString(new Date(year!, month! - 1, day! + days, 12));
}

export function TimeEntriesView({
  tracker,
  busy,
  onCreate,
  onEdit,
  onDelete,
}: {
  tracker: TrackerState;
  busy: boolean;
  onCreate(input: {
    projectId: string;
    taskId: string | null;
    startedAt: string;
    endedAt: string;
    note: string;
  }): Promise<boolean>;
  onEdit(input: { id: string; startedAt: string; endedAt: string; note: string }): Promise<boolean>;
  onDelete(input: { id: string }): Promise<boolean>;
}) {
  const now = useMemo(() => new Date(), []);
  const today = localDateString(new Date());
  const [selectedDate, setSelectedDate] = useState(today);
  const [history, setHistory] = useState<DailyHistory | null>(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const availableProjects = tracker.projects.filter(
    (project) =>
      project.archivedAt === null &&
      project.status !== 'completed' &&
      tracker.clients.find((client) => client.id === project.clientId)?.archivedAt === null,
  );
  const [projectId, setProjectId] = useState(availableProjects[0]?.id ?? '');
  const [taskId, setTaskId] = useState('');
  const [startedAt, setStartedAt] = useState(() =>
    toLocalDateTimeValue(new Date(now.getTime() - 60 * 60 * 1000)),
  );
  const [endedAt, setEndedAt] = useState(() => toLocalDateTimeValue(now));
  const [note, setNote] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const favoriteProjectIds = new Set(
    tracker.favorites
      .filter((favorite) => favorite.kind === 'project')
      .map((favorite) => favorite.entityId),
  );
  const recentProjectOrder = new Map<string, number>();
  tracker.recentEntries.forEach((entry, index) => {
    if (!recentProjectOrder.has(entry.projectId)) recentProjectOrder.set(entry.projectId, index);
  });
  const favoriteTaskIds = new Set(
    tracker.favorites
      .filter((favorite) => favorite.kind === 'task')
      .map((favorite) => favorite.entityId),
  );
  const recentTaskOrder = new Map<string, number>();
  tracker.recentEntries.forEach((entry, index) => {
    if (entry.taskId && !recentTaskOrder.has(entry.taskId))
      recentTaskOrder.set(entry.taskId, index);
  });
  const availableTasks = tracker.tasks
    .filter(
      (task) =>
        task.projectId === projectId && task.archivedAt === null && task.status !== 'completed',
    )
    .sort(
      (left, right) =>
        Number(!favoriteTaskIds.has(left.id)) - Number(!favoriteTaskIds.has(right.id)) ||
        (recentTaskOrder.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
          (recentTaskOrder.get(right.id) ?? Number.MAX_SAFE_INTEGER),
    );

  useEffect(() => {
    let current = true;
    setHistoryLoading(true);
    setHistory(null);
    setHistoryError(null);
    window.obTracker
      .getDailyHistory(selectedDate)
      .then((result) => {
        if (current) setHistory(result);
      })
      .catch((reason: unknown) => {
        if (current) {
          setHistory(null);
          setHistoryError(reason instanceof Error ? reason.message : 'Unable to load this day.');
        }
      })
      .finally(() => {
        if (current) setHistoryLoading(false);
      });
    return () => {
      current = false;
    };
  }, [selectedDate, refreshKey]);

  useEffect(() => {
    if (editingId) return;
    if (selectedDate === today) {
      setStartedAt(toLocalDateTimeValue(new Date(now.getTime() - 60 * 60 * 1000)));
      setEndedAt(toLocalDateTimeValue(now));
    } else {
      setStartedAt(`${selectedDate}T09:00:00`);
      setEndedAt(`${selectedDate}T10:00:00`);
    }
  }, [editingId, now, selectedDate, today]);

  function startEdit(entry: NonNullable<DailyHistory>['entries'][number]) {
    setEditingId(entry.id);
    setProjectId(entry.projectId);
    setStartedAt(toLocalDateTimeValue(entry.startedAt));
    setEndedAt(toLocalDateTimeValue(entry.endedAt ?? entry.startedAt));
    setNote(entry.note);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!startedAt || !endedAt) return;
    const values = {
      startedAt: new Date(startedAt).toISOString(),
      endedAt: new Date(endedAt).toISOString(),
      note,
    };
    if (editingId) {
      const saved = await onEdit({ id: editingId, ...values });
      if (!saved) return;
      setEditingId(null);
      const editedDate = localDateString(new Date(values.startedAt));
      if (editedDate === selectedDate) setRefreshKey((value) => value + 1);
      else setSelectedDate(editedDate);
    } else {
      const saved = await onCreate({ projectId, taskId: taskId || null, ...values });
      if (!saved) return;
      setRefreshKey((value) => value + 1);
    }
    setNote('');
  }

  async function deleteEntry(id: string) {
    if (!window.confirm('Delete this time entry permanently? This cannot be undone.')) return;
    const deleted = await onDelete({ id });
    if (!deleted) return;
    if (editingId === id) setEditingId(null);
    setRefreshKey((value) => value + 1);
  }

  function navigateTo(date: string) {
    setEditingId(null);
    setSelectedDate(date);
  }

  const dateTitle = new Date(`${selectedDate}T12:00:00`).toLocaleDateString(undefined, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  return (
    <div className="split-view time-entry-view">
      <section className="data-card">
        <div className="section-heading">
          <div>
            <span className="eyebrow">DAILY HISTORY</span>
            <h2>{dateTitle}</h2>
          </div>
        </div>
        <div className="history-navigation">
          <button
            className="secondary-button"
            type="button"
            onClick={() => navigateTo(shiftCalendarDate(selectedDate, -1))}
            aria-label="Previous day"
          >
            ←
          </button>
          <input
            aria-label="Select history date"
            type="date"
            max={today}
            value={selectedDate}
            onChange={(event) => event.target.value && navigateTo(event.target.value)}
          />
          <button
            className="secondary-button"
            type="button"
            disabled={selectedDate >= today}
            onClick={() => navigateTo(shiftCalendarDate(selectedDate, 1))}
            aria-label="Next day"
          >
            →
          </button>
          {selectedDate !== today && (
            <button className="text-button" type="button" onClick={() => navigateTo(today)}>
              Today
            </button>
          )}
        </div>
        <p className="history-hint">
          Entries are grouped by their local start date; a session crossing midnight stays with its
          start day.
        </p>
        {history?.totals && (
          <div className="kpi-grid history-kpis">
            <article className="kpi-card">
              <span>Tracked</span>
              <strong>{formatDuration(history.totals.trackedSeconds)}</strong>
            </article>
            <article className="kpi-card">
              <span>Rounded</span>
              <strong>{formatDuration(history.totals.roundedSeconds)}</strong>
            </article>
            <article className="kpi-card">
              <span>Billable</span>
              <strong>{formatDuration(history.totals.billableSeconds)}</strong>
            </article>
            <article className="kpi-card">
              <span>Non-billable</span>
              <strong>{formatDuration(history.totals.nonBillableSeconds)}</strong>
            </article>
            <article className="kpi-card">
              <span>Learning</span>
              <strong>{formatDuration(history.totals.learningSeconds)}</strong>
            </article>
          </div>
        )}
        {historyError && (
          <div className="history-error">
            <p className="form-error" role="alert">
              {historyError}
            </p>
            <button
              className="text-button"
              type="button"
              onClick={() => setRefreshKey((value) => value + 1)}
            >
              Retry
            </button>
          </div>
        )}
        {historyLoading ? (
          <EmptyState title="Loading history" text="Reading this date from the local database…" />
        ) : historyError ? null : history?.entries.length === 0 ? (
          <EmptyState
            title="No time recorded on this date"
            text="Choose another day or add a manual entry."
          />
        ) : history ? (
          <div className="entry-list">
            {history.entries.map((entry) => (
              <article className="entry-row" key={entry.id}>
                <div>
                  <strong>{entry.projectName}</strong>
                  <p>
                    {entry.clientName}
                    {entry.taskName ? ` · ${entry.taskName}` : ''}
                    {entry.note ? ` · ${entry.note}` : ''}
                  </p>
                  <span className="entry-source">
                    {entry.source === 'manual' ? 'Manual' : 'Timer'} ·{' '}
                    {new Date(entry.startedAt).toLocaleString()}
                  </span>
                </div>
                <div className="entry-meta">
                  <strong>{formatDuration(entry.rawDurationSeconds ?? 0)}</strong>
                  <span>Rounded {formatDuration(entry.roundedDurationSeconds ?? 0)}</span>
                  <div className="entry-actions">
                    <button className="text-button" type="button" onClick={() => startEdit(entry)}>
                      Edit
                    </button>
                    <button
                      className="text-button text-button--danger"
                      type="button"
                      onClick={() => void deleteEntry(entry.id)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        ) : null}
      </section>
      <form className="side-form manual-entry-form" onSubmit={(event) => void submit(event)}>
        <span className="eyebrow">{editingId ? 'CORRECTION' : 'MANUAL ENTRY'}</span>
        <h2>{editingId ? 'Edit time entry' : 'Add time manually'}</h2>
        <p>
          Times are saved in your local time zone. Existing billing and work snapshots are retained
          when correcting an entry.
        </p>
        {!editingId && (
          <>
            <label>
              Project
              <select
                required
                value={projectId}
                onChange={(event) => {
                  setProjectId(event.target.value);
                  setTaskId('');
                }}
                disabled={availableProjects.length === 0}
              >
                {availableProjects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {favoriteProjectIds.has(project.id) ? '★ ' : ''}
                    {recentProjectOrder.has(project.id) ? '↻ ' : ''}
                    {tracker.clients.find((client) => client.id === project.clientId)?.name} ·{' '}
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Task <small>(optional)</small>
              <select
                value={taskId}
                onChange={(event) => setTaskId(event.target.value)}
                disabled={availableTasks.length === 0}
              >
                <option value="">No task</option>
                {availableTasks.map((task) => (
                  <option key={task.id} value={task.id}>
                    {favoriteTaskIds.has(task.id) ? '★ ' : ''}
                    {recentTaskOrder.has(task.id) ? '↻ ' : ''}
                    {task.name}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <label>
          Start
          <input
            required
            type="datetime-local"
            step={1}
            value={startedAt}
            onChange={(event) => setStartedAt(event.target.value)}
          />
        </label>
        <label>
          End
          <input
            required
            type="datetime-local"
            step={1}
            value={endedAt}
            onChange={(event) => setEndedAt(event.target.value)}
          />
        </label>
        <label>
          Note <small>(optional)</small>
          <input
            maxLength={2000}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="What did you work on?"
          />
        </label>
        <button
          className="primary-button"
          disabled={busy || (!editingId && !projectId)}
          type="submit"
        >
          {busy ? 'Saving…' : editingId ? 'Save correction' : 'Add entry'}
        </button>
        {editingId && (
          <button className="text-button" type="button" onClick={() => setEditingId(null)}>
            Cancel edit
          </button>
        )}
        {availableProjects.length === 0 && !editingId && (
          <p>Create an active project before adding time.</p>
        )}
      </form>
    </div>
  );
}

function EntryList({ entries }: { entries: TrackerState['todayEntries'] }) {
  if (entries.length === 0)
    return (
      <EmptyState title="No time recorded today" text="Completed sessions will appear here." />
    );
  return (
    <div className="entry-list">
      {entries.map((entry) => (
        <article className="entry-row" key={entry.id}>
          <div>
            <strong>{entry.projectName}</strong>
            <p>
              {entry.clientName}
              {entry.taskName ? ` · ${entry.taskName}` : ''}
              {entry.note ? ` · ${entry.note}` : ''}
            </p>
          </div>
          <div className="entry-meta">
            <strong>{formatDuration(entry.rawDurationSeconds ?? 0)}</strong>
            <span>
              {new Date(entry.startedAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          </div>
        </article>
      ))}
    </div>
  );
}

function EmptyState({ title, text }: { title: string; text: string }) {
  return (
    <div className="inline-empty">
      <strong>{title}</strong>
      <p>{text}</p>
    </div>
  );
}
