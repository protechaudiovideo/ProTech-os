import { DisclosureSummary } from '@/components/ui/disclosure';
import { Table } from '@/components/ui/table';
import { Button as KitButton } from '@/components/ui/button';
import { JobLink } from '@/components/job-link';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { CalendarPlus, ExternalLink, FileText, FilePlus2, UserRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { PROJECT_STATUSES, PROJECT_STATUS_LABELS, QUOTE_STATUS_LABELS, type ProjectStatus } from '@shared/proposals/constants';
import { compareDateOnly, formatDateOnly, formatInstant } from '@shared/proposals/dates';
import { newestVersionFirst } from '@shared/proposals/opportunities';
import { formatBps, formatCents } from '@shared/proposals/money';
import type { ChangeOrder, Project } from '@shared/proposals/schemas';
import { MilestonePayPanel } from '../../components/payments/MilestonePayPanel';
import { ButtonLink, Badge, Banner, Button, EmptyState, Field, Input, IssueList, Money, PageHeader, ProductThumb, Select, useToast } from '../../components/ui';
import { ApiError, errorMessage } from '../../lib/api';
import { projectProgress } from '../../lib/metrics';
import { indexWorkspace, useCommand, useWs } from '../../lib/workspace';
import { ChangeOrderEditor, NewChangeOrderDialog } from './ChangeOrders';
import { ProjectHandoff } from '../../components/protech/ProjectHandoff';
import { projectLabel, ProjectVersions } from './ProjectHistory';
import './projects.css';

export default function ProjectDetail() {
  const { projectId } = useParams();
  const ws = useWs();
  const idx = indexWorkspace(ws);
  const project = ws.projects.find((p) => p.id === projectId);
  if (!project) {
    return (
      <EmptyState title="Project not found" action={<ButtonLink><Link to="/projects">All projects</Link></ButtonLink>}>
        It may belong to another workspace or the link may be wrong.
      </EmptyState>
    );
  }
  const client = idx.clients.get(project.clientId);
  const quote = idx.quotes.get(project.quoteId);
  const versions = ws.quotes.filter(q => q.opportunityId === project.opportunityId).sort(newestVersionFirst);
  const { title, subtitle } = projectLabel(client?.name || project.accepted.client.name, project.name, versions);
  const otherQuotes = versions.filter(q => q.id !== project.quoteId);
  const delta = project.contractCents - project.baseContractCents;
  return (
    <div className="stack-l">
      <PageHeader
        title={title}
        sub={[subtitle, project.number, client?.contact].filter(Boolean).join(' · ')}
        actions={<>
          {client?.customerId ? <ButtonLink size="s"><a href={`/customers/${encodeURIComponent(client.customerId)}`}><UserRound aria-hidden /> View client</a></ButtonLink>
            : client && <ButtonLink size="s"><Link to={`/clients?focus=${encodeURIComponent(client.id)}`}><UserRound aria-hidden /> View client</Link></ButtonLink>}
          <StatusControl project={project} />
        </>}
      />
      {/* SPN-005: the job (CRM project) this proposal project belongs to. */}
      <JobLink module="proposals" recordId={project.id} />
      <section className="grid-2" aria-label="Contract summary">
        <section className="card card-pad small project-agreement" aria-labelledby="acc-h">
          <div className="row-between">
            <h2 id="acc-h">Accepted proposal</h2>
            {quote ? <Link to={`/quotes/${encodeURIComponent(quote.id)}`} className="row">
              <FileText size={14} aria-hidden /> {project.accepted.quoteNumber} · v{project.accepted.quoteVersion}
            </Link> : <span>{project.accepted.quoteNumber} · v{project.accepted.quoteVersion}</span>}
          </div>
          {project.accepted.publicationId ? (
            <Link to={`/proposal/${project.accepted.publicationId}`} className="row">
              <ExternalLink size={14} aria-hidden /> View approved copy
            </Link>
          ) : (
            <span className="muted">No fixed snapshot is linked to this acceptance.</span>
          )}
          {project.accepted.approverName && (
            <p className="muted">
              Offline approval reported by <strong>{project.accepted.approverName}</strong>
              {project.accepted.acceptedAt ? ` · recorded ${formatInstant(project.accepted.acceptedAt)}` : ''}. Not an electronic signature.
            </p>
          )}
          <p className="xs muted">
            Client at acceptance · {project.accepted.client.name}
            {project.accepted.client.email ? ` · ${project.accepted.client.email}` : ''}
          </p>
          {!!otherQuotes.length && <details>
            <DisclosureSummary density="inline">Other proposals and versions ({otherQuotes.length})</DisclosureSummary>
            <ProjectVersions quotes={otherQuotes} />
          </details>}
        </section>
        <div className="card stat">
          <span className="stat-label">Current contract</span>
          <span className="stat-value">{formatCents(project.contractCents)}</span>
          {project.appliedChangeOrderIds.length > 0 || delta !== 0 ? <>
            <span className="stat-sub">{project.appliedChangeOrderIds.length} change order{project.appliedChangeOrderIds.length === 1 ? '' : 's'} applied</span>
            <span className="stat-sub">Original · {formatCents(project.baseContractCents)} (milestones)</span>
            <span className="stat-sub">Approved changes · {formatCents(delta)} (separate balance)</span>
          </> : <span className="stat-sub">Original contract · No changes</span>}
        </div>
      </section>
      <ProjectHandoff projectId={project.id} />
      <div className="project-grid">
        <div className="stack-l">
          <Tasks project={project} />
          <Bom project={project} />
          <ChangeOrders project={project} />
        </div>
        <div className="stack-l">
          <section className="card" aria-labelledby="pay-h">
            <div className="card-head">
              <h2 id="pay-h">Payment schedule</h2>
              <span className="xs muted">Original accepted obligations</span>
            </div>
            <div className="table-wrap">
              <Table layout="directory">
                <tbody>
                  {project.paymentSchedule.map((m) => (
                    <tr key={m.id}>
                      <td>
                        <div style={{ fontWeight: 650 }}>{m.label}</div>
                        <div className="xs muted">{m.due}</div>
                      </td>
                      <td className="r num muted">{formatBps(m.basisPoints)}</td>
                      <td className="r">
                        <Money cents={m.amountCents} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
            <div className="card-body" style={{ paddingTop: 0 }}>
              <MilestonePayPanel projectId={project.id} />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function notifyProjectError(toast: ReturnType<typeof useToast>, err: unknown) {
  // useCommand already shows a conflict notice with a Reload latest action.
  if (err instanceof ApiError && err.code === 'revision_conflict') return;
  toast.show({ kind: 'error', message: errorMessage(err) });
}

function StatusControl({ project }: { project: Project }) {
  const { run, pending } = useCommand();
  const toast = useToast();
  const open = project.tasks.filter((t) => !t.done).length;
  return (
    <label className="row" style={{ gap: 8 }}>
      <span className="small muted">Status</span>
      <Select
        sizeVariant="s"
        className="w-auto"
        value={project.status}
        disabled={pending}
        onChange={async (e) => {
          const status = e.target.value as ProjectStatus;
          try {
            await run({ type: 'project.status', projectId: project.id, status });
            toast.show({ kind: 'success', message: `Project ${PROJECT_STATUS_LABELS[status]}` });
          } catch (err) {
            notifyProjectError(toast, err);
          }
        }}
      >
        {PROJECT_STATUSES.map((s) => (
          <option key={s} value={s} disabled={s === 'complete' && open > 0}>
            {PROJECT_STATUS_LABELS[s]}
            {s === 'complete' && open > 0 ? ` (${open} task${open === 1 ? '' : 's'} open)` : ''}
          </option>
        ))}
      </Select>
    </label>
  );
}

function Tasks({ project }: { project: Project }) {
  const ws = useWs();
  const { run, pending } = useCommand();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [error, setError] = useState<unknown>(null);
  const prog = projectProgress(project);
  const locked = project.status === 'complete';
  const add = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await run({ type: 'task.create', projectId: project.id, title, dueDate: due });
      setTitle('');
      setDue('');
    } catch (err) {
      setError(err);
    }
  };
  return (
    <section className="card" aria-labelledby="tasks-h">
      <div className="card-head">
        <h2 id="tasks-h">Delivery checklist{prog.total > 0 && <span className="small muted"> · {prog.done}/{prog.total} complete</span>}</h2>
        <span className="xs muted">Checklist labels — no purchasing or scheduling is automated</span>
      </div>
      {prog.total > 0 && <div className="progress" aria-hidden>
        <span style={{ width: `${prog.percent}%` }} />
      </div>}
      {locked && (
        <div className="card-body" style={{ paddingBottom: 0 }}>
          <Banner kind="info">This project is Complete. Change the status to reopen it before editing tasks.</Banner>
        </div>
      )}
      <ul className="tasks">
        {project.tasks.map((t) => {
          const overdue = !t.done && t.dueDate && compareDateOnly(t.dueDate, ws.today) < 0;
          return (
            <li key={t.id} className={t.done ? 'done' : ''}>
              <Label className="task-toggle font-normal leading-normal">
                <Checkbox
                  checked={t.done}
                  disabled={locked || pending}
                  onCheckedChange={async (checked) => {
                    try {
                      await run({ type: 'task.toggle', projectId: project.id, taskId: t.id, done: checked === true });
                    } catch (err) {
                      notifyProjectError(toast, err);
                    }
                  }}
                />
                <span className="grow">{t.title}</span>
              </Label>
              {t.dueDate ? (
                <Badge plain tone={overdue ? 'danger' : 'neutral'}>
                  {overdue ? 'Overdue · ' : ''}
                  {formatDateOnly(t.dueDate)}
                </Badge>
              ) : (
                <span className="xs muted">No date</span>
              )}
            </li>
          );
        })}
      </ul>
      <form className="card-foot task-add" onSubmit={add}>
        <Field label="New task" className="grow">
          {(p) => <Input {...p} sizeVariant="s" value={title} maxLength={180} disabled={locked} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Confirm rack location" />}
        </Field>
        <Field label="Due (optional)">{(p) => <Input {...p} sizeVariant="s" type="date" value={due} disabled={locked} onChange={(e) => setDue(e.target.value)} />}</Field>
        <Button type="submit" size="s" icon={<CalendarPlus aria-hidden />} pending={pending} disabled={locked || !title.trim() || project.tasks.length >= 200}>
          Add task
        </Button>
        {!!error && (
          <div style={{ flexBasis: '100%' }}>
            <Banner kind="danger">
              {errorMessage(error)}
              <IssueList error={error} />
            </Banner>
          </div>
        )}
      </form>
    </section>
  );
}

function Bom({ project }: { project: Project }) {
  return (
    <section className="card" aria-labelledby="bom-h">
      <div className="card-head">
        <h2 id="bom-h">Equipment & scope (current contract)</h2>
        <span className="xs muted">{project.bom.length} included lines</span>
      </div>
      {project.bom.length === 0 ? (
        <EmptyState title="No included lines" />
      ) : (
        <div className="table-wrap">
          <Table layout="directory" density="compact" phoneCards>
            <thead>
              <tr>
                <th>Item</th>
                <th>Room</th>
                <th>System</th>
                <th className="r">Qty</th>
              </tr>
            </thead>
            <tbody>
              {project.bom.map((l) => (
                <tr key={l.id}>
                  <td>
                    <div className="row" style={{ flexWrap: 'nowrap' }}>
                      {l.kind !== 'labor' && <ProductThumb src={l.imageUrl} alt={l.name} />}
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 650 }}>{l.name}</div>
                        {l.kind !== 'equipment' && <div className="xs muted">{l.kind === 'labor' ? 'Labor' : 'Allowance'}</div>}
                      </div>
                    </div>
                  </td>
                  <td className="small" data-phone="meta" data-label="Room">{l.location || <span className="muted">—</span>}</td>
                  <td className="small" data-phone="hide">{l.system || <span className="muted">—</span>}</td>
                  <td className="r num" data-phone="end">
                    {l.quantity}
                    {l.kind === 'labor' ? ' h' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </section>
  );
}

function ChangeOrders({ project }: { project: Project }) {
  const ws = useWs();
  const list = ws.changeOrders.filter((c) => c.projectId === project.id);
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const editing = list.find((c) => c.id === editingId) ?? null;
  return (
    <section className="card" aria-labelledby="co-h">
      <div className="card-head">
        <h2 id="co-h">Change orders</h2>
        <Button size="s" icon={<FilePlus2 aria-hidden />} onClick={() => setCreating(true)}>
          New change order
        </Button>
      </div>
      <div className="card-body stack">
        <p className="xs muted">
          A change order proposes a full replacement of the current contract scope. Its delta is the proposed total minus the contract amount when it was drafted. Statuses are recorded by you — not customer signatures — and applying one never resizes existing milestone payments.
        </p>
        {list.length === 0 ? (
          <p className="small muted">No change orders yet.</p>
        ) : (
          <ul className="co-list">
            {list.map((co) => (
              <ChangeOrderRow key={co.id} co={co} project={project} onOpen={() => setEditingId(co.id)} />
            ))}
          </ul>
        )}
      </div>
      <NewChangeOrderDialog open={creating} onOpenChange={setCreating} project={project} onCreated={(id) => setEditingId(id)} />
      {editing && <ChangeOrderEditor key={editing.id} co={editing} project={project} onClose={() => setEditingId(null)} />}
    </section>
  );
}

function ChangeOrderRow({ co, project, onOpen }: { co: ChangeOrder; project: Project; onOpen: () => void }) {
  const stale = !co.appliedAt && co.baseRevision !== project.changeOrderRevision;
  const tone = co.appliedAt ? 'success' : co.status === 'accepted' ? 'primary' : co.status === 'presented' ? 'info' : co.status === 'declined' ? 'danger' : 'neutral';
  return (
    <li>
      <KitButton surface="row" type="button" className="co-row" onClick={onOpen}>
        <span className="grow" style={{ minWidth: 0 }}>
          <span style={{ fontWeight: 700 }}>{co.number}</span> <span className="truncate">{co.title}</span>
          <span className="xs muted" style={{ display: 'block' }}>
            Drafted {formatInstant(co.createdAt, { dateStyle: 'medium' })}
            {co.appliedAt ? ` · applied ${formatInstant(co.appliedAt, { dateStyle: 'medium' })}` : ''}
          </span>
        </span>
        {stale && <Badge tone="signal">Stale base</Badge>}
        <Badge tone={tone}>{co.appliedAt ? 'Applied' : QUOTE_STATUS_LABELS[co.status]}</Badge>
        <span className="num" style={{ fontWeight: 700, minWidth: 90, textAlign: 'right' }}>
          {co.deltaCents >= 0 ? '+' : '−'}
          {formatCents(Math.abs(co.deltaCents))}
        </span>
      </KitButton>
    </li>
  );
}
