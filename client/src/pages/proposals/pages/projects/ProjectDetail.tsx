import { JobLink } from '@/components/job-link';
import { ArrowLeft, CalendarPlus, CheckSquare, ExternalLink, FileText, FilePlus2, Square } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { PROJECT_STATUSES, PROJECT_STATUS_LABELS, QUOTE_STATUS_LABELS, type ProjectStatus } from '@shared/proposals/constants';
import { compareDateOnly, formatDateOnly, formatInstant } from '@shared/proposals/dates';
import { formatBps, formatCents } from '@shared/proposals/money';
import type { ChangeOrder, Project } from '@shared/proposals/schemas';
import { MilestonePayPanel } from '../../components/payments/MilestonePayPanel';
import { ProjectStatusBadge } from '../../components/StatusBadges';
import { Badge, Banner, Button, EmptyState, Field, Input, IssueList, Money, PageHeader, ProductThumb, Select, useToast } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { projectProgress } from '../../lib/metrics';
import { indexWorkspace, useCommand, useWs } from '../../lib/workspace';
import { ChangeOrderEditor, NewChangeOrderDialog } from './ChangeOrders';
import { ProjectHandoff } from '../../components/protech/ProjectHandoff';
import './projects.css';

export default function ProjectDetail() {
  const { projectId } = useParams();
  const ws = useWs();
  const idx = indexWorkspace(ws);
  const project = ws.projects.find((p) => p.id === projectId);
  if (!project) {
    return (
      <EmptyState title="Project not found" action={<Link className="btn" to="/projects">All projects</Link>}>
        It may belong to another workspace or the link may be wrong.
      </EmptyState>
    );
  }
  const client = idx.clients.get(project.clientId);
  const quote = idx.quotes.get(project.quoteId);
  const prog = projectProgress(project);
  const delta = project.contractCents - project.baseContractCents;
  return (
    <div className="stack-l">
      <Link to="/projects" className="small row" style={{ gap: 4 }}>
        <ArrowLeft size={14} aria-hidden /> Projects
      </Link>
      <PageHeader
        eyebrow={project.number}
        title={project.name}
        sub={
          <span className="row" style={{ gap: 8 }}>
            <ProjectStatusBadge status={project.status} /> {client?.name}
            {client?.contact ? ` · ${client.contact}` : ''}
          </span>
        }
        actions={<StatusControl project={project} />}
      />
      {/* SPN-005: the job (CRM project) this proposal project belongs to. */}
      <JobLink module="proposals" recordId={project.id} />
      <ProjectHandoff projectId={project.id} />
      <section className="grid-4" aria-label="Contract summary">
        <div className="card stat">
          <span className="stat-label">Current contract</span>
          <span className="stat-value">{formatCents(project.contractCents)}</span>
          <span className="stat-sub">{project.appliedChangeOrderIds.length} change order{project.appliedChangeOrderIds.length === 1 ? '' : 's'} applied</span>
        </div>
        <div className="card stat">
          <span className="stat-label">Original contract</span>
          <span className="stat-value">{formatCents(project.baseContractCents)}</span>
          <span className="stat-sub">Basis for milestone payments</span>
        </div>
        <div className="card stat">
          <span className="stat-label">Approved changes</span>
          <span className="stat-value">{delta === 0 ? '—' : `${delta > 0 ? '+' : '−'}${formatCents(Math.abs(delta))}`}</span>
          <span className="stat-sub">Separate balance; not added to milestones</span>
        </div>
        <div className="card stat">
          <span className="stat-label">Tasks</span>
          <span className="stat-value">
            {prog.done}/{prog.total}
          </span>
          <div className="progress" aria-hidden>
            <span style={{ width: `${prog.percent}%` }} />
          </div>
        </div>
      </section>

      <div className="project-grid">
        <div className="stack-l">
          <Tasks project={project} />
          <Bom project={project} />
          <ChangeOrders project={project} />
        </div>
        <div className="stack-l">
          <section className="card" aria-labelledby="acc-h">
            <div className="card-head">
              <h2 id="acc-h">Accepted proposal</h2>
            </div>
            <div className="card-body stack small">
              <div className="row-between">
                <span>
                  {project.accepted.quoteNumber} v{project.accepted.quoteVersion}
                </span>
                {quote && (
                  <Link to={`/quotes/${quote.id}`} className="row" style={{ gap: 4 }}>
                    <FileText size={14} aria-hidden /> Open proposal
                  </Link>
                )}
              </div>
              {project.accepted.publicationId ? (
                <Link to={`/proposal/${project.accepted.publicationId}`} className="row" style={{ gap: 4 }}>
                  <ExternalLink size={14} aria-hidden /> View the approved fixed snapshot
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
                Client identity frozen at acceptance: {project.accepted.client.name}
                {project.accepted.client.email ? ` · ${project.accepted.client.email}` : ''}
              </p>
            </div>
          </section>
          <section className="card" aria-labelledby="pay-h">
            <div className="card-head">
              <h2 id="pay-h">Payment schedule</h2>
              <span className="xs muted">Original accepted obligations</span>
            </div>
            <div className="table-wrap">
              <table className="table">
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
              </table>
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

function StatusControl({ project }: { project: Project }) {
  const { run, pending } = useCommand();
  const toast = useToast();
  const open = project.tasks.filter((t) => !t.done).length;
  return (
    <label className="row" style={{ gap: 8 }}>
      <span className="small muted">Status</span>
      <Select
        sizeVariant="s"
        style={{ width: 'auto' }}
        value={project.status}
        disabled={pending}
        onChange={async (e) => {
          const status = e.target.value as ProjectStatus;
          try {
            await run({ type: 'project.status', projectId: project.id, status });
            toast.show({ kind: 'success', message: `Project ${PROJECT_STATUS_LABELS[status]}` });
          } catch (err) {
            toast.show({ kind: 'error', message: errorMessage(err) });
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
        <h2 id="tasks-h">Delivery checklist</h2>
        <span className="xs muted">Checklist labels — no purchasing or scheduling is automated</span>
      </div>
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
              <button
                type="button"
                className="task-toggle"
                role="checkbox"
                aria-checked={t.done}
                disabled={locked || pending}
                onClick={async () => {
                  try {
                    await run({ type: 'task.toggle', projectId: project.id, taskId: t.id, done: !t.done });
                  } catch (err) {
                    toast.show({ kind: 'error', message: errorMessage(err) });
                  }
                }}
              >
                {t.done ? <CheckSquare aria-hidden /> : <Square aria-hidden />}
                <span className="grow">{t.title}</span>
              </button>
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
          <table className="table" data-phone-cards>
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
                        <div className="xs muted">
                          {[l.manufacturer, l.model || l.sku].filter(Boolean).join(' · ')}
                          {l.kind !== 'equipment' && <> · {l.kind === 'labor' ? 'Labor' : 'Allowance'}</>}
                        </div>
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
          </table>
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
      <button type="button" className="co-row" onClick={onOpen}>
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
      </button>
    </li>
  );
}
