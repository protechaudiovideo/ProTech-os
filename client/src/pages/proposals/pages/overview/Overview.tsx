import { ArrowRight, CalendarClock, CheckCircle2, FileText, FolderKanban, Hourglass, Mic, Target } from 'lucide-react';
import { Link } from 'react-router';
import { ACTIVE_STAGES, STAGE_LABELS } from '@shared/proposals/constants';
import { formatDateOnly, formatInstant } from '@shared/proposals/dates';
import { formatCents } from '@shared/proposals/money';
import { QuoteStatusBadge } from '../../components/StatusBadges';
import { Badge, Banner, EmptyState, Money, PageHeader } from '../../components/ui';
import { indexWorkspace, useWs } from '../../lib/workspace';
import { bookedValue, isQuoteExpired, pipeline, presentedAwaiting, quoteTotal, upcomingTasks } from '../../lib/metrics';
import './overview.css';

function activityHref(refType: string, refId: string): string | null {
  if (!refId) return refType === 'company' ? '/settings' : null;
  switch (refType) {
    case 'quote':
      return `/quotes/${refId}`;
    case 'project':
      return `/projects/${refId}`;
    case 'client':
      return `/clients?focus=${refId}`;
    case 'opportunity':
      return `/opportunities?focus=${refId}`;
    case 'product':
      return `/catalog?focus=${refId}`;
    case 'transcript':
      return `/studio/${refId}`;
    default:
      return null;
  }
}

export default function Overview() {
  const ws = useWs();
  const idx = indexWorkspace(ws);
  const pipe = pipeline(ws);
  const waiting = presentedAwaiting(ws);
  const booked = bookedValue(ws);
  const activeProjects = ws.projects.filter((p) => p.status !== 'complete');
  const tasks = upcomingTasks(ws);
  const recent = [...ws.quotes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6);
  const draft = [...ws.quotes].filter((q) => q.status === 'open').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const next = tasks[0];
  const maxStageBudget = Math.max(1, ...ACTIVE_STAGES.map((s) => pipe.byStage[s].budgetCents));
  const empty = ws.clients.length === 0 && ws.opportunities.length === 0;

  return (
    <div className="stack-l">
      <PageHeader
        eyebrow={formatDateOnly(ws.today, 'long')}
        title="Overview"
        sub="Every figure here comes from saved records in this workspace."
        actions={
          <Link className="btn btn-primary" to="/studio?import=1">
            <Mic aria-hidden /> Import a call
          </Link>
        }
      />
      {ws.sampleData && (
        <Banner kind="test" title="Fictional sample data">
          This workspace contains clearly labeled TEST records for demonstration. Names, prices and approvals are not real.
        </Banner>
      )}
      {empty ? (
        <div className="card">
          <EmptyState
            icon={<Target size={22} />}
            title="Start with a client and an opportunity"
            action={
              <div className="row" style={{ justifyContent: 'center' }}>
                <Link className="btn btn-primary" to="/clients?new=1">
                  Add client
                </Link>
                <Link className="btn" to="/catalog">
                  Set up catalog
                </Link>
              </div>
            }
          >
            Proposals turns call transcripts into grounded proposals priced from your catalog. Add a client, open an opportunity, then import a call or draft a proposal.
          </EmptyState>
        </div>
      ) : null}

      <section className="kpis" aria-label="Key figures">
        <Link to="/opportunities" className="card kpi">
          <div className="stat">
            <span className="stat-label">Open pipeline</span>
            <span className="stat-value">{formatCents(pipe.activeBudgetCents, { whole: true })}</span>
            <span className="stat-sub">
              {pipe.activeCount} active opportunit{pipe.activeCount === 1 ? 'y' : 'ies'} · budgets
            </span>
          </div>
        </Link>
        <Link to="/quotes?status=presented&waiting=1" className="card kpi">
          <div className="stat">
            <span className="stat-label">Awaiting decision</span>
            <span className="stat-value">{formatCents(waiting.valueCents, { whole: true })}</span>
            <span className="stat-sub">
              {waiting.count} presented proposal{waiting.count === 1 ? '' : 's'}
            </span>
          </div>
        </Link>
        <Link to="/projects" className="card kpi">
          <div className="stat">
            <span className="stat-label">Booked contracts</span>
            <span className="stat-value">{formatCents(booked, { whole: true })}</span>
            <span className="stat-sub">
              {ws.projects.length} project{ws.projects.length === 1 ? '' : 's'} · current contract value
            </span>
          </div>
        </Link>
        <Link to="/projects?status=active" className="card kpi">
          <div className="stat">
            <span className="stat-label">Active projects</span>
            <span className="stat-value">{activeProjects.length}</span>
            <span className="stat-sub">{tasks.length} outstanding task{tasks.length === 1 ? '' : 's'}</span>
          </div>
        </Link>
      </section>

      <section className="next-actions" aria-label="Next actions">
        <Link className={`card action-card ${draft ? '' : 'is-empty'}`} to={draft ? `/quotes/${draft.id}` : '/quotes?new=1'}>
          <FileText aria-hidden />
          <div className="grow">
            <div className="eyebrow">Continue a draft</div>
            <div className="truncate action-title">{draft ? `${draft.number} v${draft.version} · ${draft.title}` : 'No open drafts — start a proposal'}</div>
          </div>
          <ArrowRight aria-hidden />
        </Link>
        <Link className={`card action-card ${waiting.count ? '' : 'is-empty'}`} to="/quotes?status=presented&waiting=1">
          <Hourglass aria-hidden />
          <div className="grow">
            <div className="eyebrow">Review waiting proposals</div>
            <div className="truncate action-title">{waiting.count ? `${waiting.count} presented, awaiting a decision` : 'Nothing is waiting on a client'}</div>
          </div>
          <ArrowRight aria-hidden />
        </Link>
        <Link className={`card action-card ${next ? '' : 'is-empty'}`} to={next ? `/projects/${next.project.id}` : '/projects'}>
          <CalendarClock aria-hidden />
          <div className="grow">
            <div className="eyebrow">Next task</div>
            <div className="truncate action-title">{next ? `${next.task.title} · ${next.project.number}` : 'No open project tasks'}</div>
          </div>
          <ArrowRight aria-hidden />
        </Link>
      </section>

      <div className="overview-grid">
        <section className="card" aria-labelledby="pipe-h">
          <div className="card-head">
            <h2 id="pipe-h">Pipeline by stage</h2>
            <Link to="/opportunities" className="small">
              Open pipeline →
            </Link>
          </div>
          <div className="card-body stage-bars">
            {ACTIVE_STAGES.map((s) => {
              const v = pipe.byStage[s];
              return (
                <div key={s} className="stage-bar">
                  <div className="row-between small">
                    <span style={{ fontWeight: 650 }}>{STAGE_LABELS[s]}</span>
                    <span className="muted num">
                      {v.count} · {formatCents(v.budgetCents, { whole: true })}
                    </span>
                  </div>
                  <div className="progress" aria-hidden>
                    <span style={{ width: `${(v.budgetCents / maxStageBudget) * 100}%` }} />
                  </div>
                </div>
              );
            })}
            <div className="row small muted" style={{ gap: 14, marginTop: 6 }}>
              {(['on_hold', 'won', 'lost'] as const).map((s) => (
                <Link key={s} to={`/opportunities?stage=${s}`}>
                  {STAGE_LABELS[s]}: {pipe.byStage[s].count}
                </Link>
              ))}
            </div>
          </div>
        </section>

        <section className="card" aria-labelledby="tasks-h">
          <div className="card-head">
            <h2 id="tasks-h">Upcoming tasks</h2>
            <span className="small muted">{tasks.length} open</span>
          </div>
          {tasks.length === 0 ? (
            <EmptyState icon={<CheckCircle2 size={22} />} title="No open tasks">
              Tasks appear here once an accepted proposal becomes a project.
            </EmptyState>
          ) : (
            <ul className="task-list">
              {tasks.slice(0, 7).map(({ task, project, overdue }) => (
                <li key={task.id}>
                  <Link to={`/projects/${project.id}`}>
                    <span className="grow truncate">
                      <span style={{ fontWeight: 650 }}>{task.title}</span>
                      <span className="muted small"> · {project.number} {project.name}</span>
                    </span>
                    {task.dueDate ? (
                      <Badge tone={overdue ? 'danger' : 'neutral'} plain>
                        {overdue ? 'Overdue · ' : ''}
                        {formatDateOnly(task.dueDate)}
                      </Badge>
                    ) : (
                      <Badge plain>No date</Badge>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card span-2" aria-labelledby="recent-h">
          <div className="card-head">
            <h2 id="recent-h">Recent proposals</h2>
            <Link to="/quotes" className="small">
              All proposals →
            </Link>
          </div>
          {recent.length === 0 ? (
            <EmptyState icon={<FileText size={22} />} title="No proposals yet" />
          ) : (
            <div className="table-wrap">
              <table className="table" data-phone-cards>
                <thead>
                  <tr>
                    <th>Proposal</th>
                    <th>Client</th>
                    <th>Status</th>
                    <th>Valid until</th>
                    <th className="r">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {recent.map((q) => (
                    <tr key={q.id}>
                      <td>
                        <Link className="rowlink" to={`/quotes/${q.id}`}>
                          {q.number} <span className="muted">v{q.version}</span>
                        </Link>
                        <div className="xs muted truncate" style={{ maxWidth: 280 }}>
                          {q.title}
                        </div>
                      </td>
                      <td className="truncate" style={{ maxWidth: 200 }}>
                        {idx.clientOfOpportunity(q.opportunityId)?.name ?? '—'}
                      </td>
                      <td data-phone="end2">
                        <QuoteStatusBadge status={q.status} expired={isQuoteExpired(q, ws.today)} />
                      </td>
                      <td className="num" data-phone="hide">{formatDateOnly(q.expiresOn)}</td>
                      <td className="r" data-phone="end">
                        <Money cents={quoteTotal(q)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card span-2" aria-labelledby="act-h">
          <div className="card-head">
            <h2 id="act-h">Recent activity</h2>
          </div>
          {ws.activity.length === 0 ? (
            <EmptyState icon={<FolderKanban size={22} />} title="No activity yet" />
          ) : (
            <ol className="activity">
              {ws.activity.slice(0, 12).map((a) => {
                const href = activityHref(a.refType, a.refId);
                return (
                  <li key={a.id}>
                    <time className="xs muted num" dateTime={a.at}>
                      {formatInstant(a.at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                    </time>
                    {href ? <Link to={href}>{a.text}</Link> : <span>{a.text}</span>}
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}
