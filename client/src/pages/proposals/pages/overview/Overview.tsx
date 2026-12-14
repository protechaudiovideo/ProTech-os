import { ArrowRight, CalendarClock, CheckCircle2, FileText, FolderKanban, Hourglass, Mic, Target } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { Figure, ListGroup, ListRow, useFab, useIsPhone } from '@/components/ds';
import { QuoteRow } from '../../components/QuoteRow';
import { osHref } from '../../lib/paths';
import { ACTIVE_STAGES, STAGE_LABELS } from '@shared/proposals/constants';
import { formatDateOnly, formatInstant } from '@shared/proposals/dates';
import { formatCents } from '@shared/proposals/money';
import { QuoteStatusBadge } from '../../components/StatusBadges';
import { Badge, Banner, EmptyState, Money, PageHeader } from '../../components/ui';
import { indexWorkspace, useWs } from '../../lib/workspace';
import { bookedValue, isQuoteExpired, pipeline, presentedAwaiting, proposalCounts, quoteTotal, upcomingTasks } from '../../lib/metrics';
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
  const counts = proposalCounts(ws);
  const phone = useIsPhone();
  const navigate = useNavigate();
  useFab({ label: 'Import a call', icon: Mic, onClick: () => navigate('/studio?import=1'), testId: 'button-fab-import-call' });

  const kpis = [
    { to: '/opportunities', label: 'Open pipeline', value: formatCents(pipe.activeBudgetCents, { whole: true }), sub: `${pipe.activeCount} active opportunit${pipe.activeCount === 1 ? 'y' : 'ies'} · budgets` },
    { to: '/quotes?status=presented&waiting=1', label: 'Awaiting decision', value: formatCents(waiting.valueCents, { whole: true }), sub: `${waiting.count} presented proposal${waiting.count === 1 ? '' : 's'}` },
    { to: '/projects', label: 'Booked contracts', value: formatCents(booked, { whole: true }), sub: `${ws.projects.length} project${ws.projects.length === 1 ? '' : 's'} · current contract value` },
    { to: '/projects?status=active', label: 'Active projects', value: String(activeProjects.length), sub: `${tasks.length} outstanding task${tasks.length === 1 ? '' : 's'}` },
  ];
  const actions = [
    { to: draft ? `/quotes/${draft.id}` : '/quotes?new=1', icon: FileText, label: 'Continue a draft', text: draft ? `${draft.number} v${draft.version} · ${draft.title}` : 'No open drafts — start a proposal', empty: !draft },
    { to: '/quotes?status=presented&waiting=1', icon: Hourglass, label: 'Review waiting proposals', text: waiting.count ? `${waiting.count} presented, awaiting a decision` : 'Nothing is waiting on a client', empty: !waiting.count },
    { to: next ? `/projects/${next.project.id}` : '/projects', icon: CalendarClock, label: 'Next task', text: next ? `${next.task.title} · ${next.project.number}` : 'No open project tasks', empty: !next },
  ];

  return (
    <div className="stack-l">
      <PageHeader
        title="Overview"
        sub={`${formatDateOnly(ws.today, 'long')} · every figure here comes from saved records in this workspace.`}
        stats={[
          { value: counts.waiting, label: 'Waiting on client', tone: counts.waiting ? 'warn' : undefined, onClick: () => navigate('/quotes?waiting=1'), testId: 'stat-waiting-on-client' },
          { value: counts.acceptedThisMonth, label: 'Accepted this month', onClick: () => navigate('/quotes?month=1'), testId: 'stat-accepted-this-month' },
          { value: counts.drafts, label: 'Drafts', onClick: () => navigate('/quotes?drafts=1'), testId: 'stat-drafts' },
        ]}
        primaryAction={{ label: 'Import a call', icon: Mic, onClick: () => navigate('/studio?import=1'), testId: 'button-import-call' }}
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

      {phone ? (
        <div className="fl-ds">
          <ListGroup title="Key figures" testId="list-key-figures">
            {kpis.map((k) => (
              <ListRow key={k.label} title={k.label} meta={k.sub} href={osHref(k.to)} end={<Figure>{k.value}</Figure>} />
            ))}
          </ListGroup>
          <ListGroup title="Next actions" testId="list-next-actions">
            {actions.map((a) => (
              <ListRow key={a.label} icon={a.icon} tone={a.empty ? 'neutral' : 'info'} title={a.label} meta={a.text} href={osHref(a.to)} />
            ))}
          </ListGroup>
        </div>
      ) : (
        <>
          <section className="kpis" aria-label="Key figures">
            {kpis.map((k) => (
              <Link key={k.label} to={k.to} className="card kpi">
                <div className="stat">
                  <span className="stat-label">{k.label}</span>
                  <span className="stat-value">{k.value}</span>
                  <span className="stat-sub">{k.sub}</span>
                </div>
              </Link>
            ))}
          </section>

          <section className="next-actions" aria-label="Next actions">
            {actions.map((a) => (
              <Link key={a.label} className={`card action-card ${a.empty ? 'is-empty' : ''}`} to={a.to}>
                <a.icon aria-hidden />
                <div className="grow">
                  <div className="eyebrow">{a.label}</div>
                  <div className="truncate action-title">{a.text}</div>
                </div>
                <ArrowRight aria-hidden />
              </Link>
            ))}
          </section>
        </>
      )}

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
          ) : phone ? (
            <div className="fl-ds overview-rows">
              <ListGroup>
                {recent.map((q) => (
                  <QuoteRow key={q.id} quote={q} clientName={idx.clientOfOpportunity(q.opportunityId)?.name} total={quoteTotal(q)} expired={isQuoteExpired(q, ws.today)} />
                ))}
              </ListGroup>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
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
                      <td>
                        <QuoteStatusBadge status={q.status} expired={isQuoteExpired(q, ws.today)} />
                      </td>
                      <td className="num">{formatDateOnly(q.expiresOn)}</td>
                      <td className="r">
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
