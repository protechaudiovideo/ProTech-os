import { Table } from '@/components/ui/table';
import { useMemo } from 'react';
import { ArrowRight, FileText, FolderKanban, Hourglass, Target } from 'lucide-react';
import { Link } from 'react-router';
import { ACTIVE_STAGES } from '@shared/proposals/constants';
import { formatDateOnly, formatInstant, todayIn } from '@shared/proposals/dates';
import { formatCents } from '@shared/proposals/money';
import type { Workspace } from '@shared/proposals/schemas';
import { QuoteStatusBadge } from '../../components/StatusBadges';
import { ButtonLink, Banner, EmptyState, Money, PageHeader } from '../../components/ui';
import { indexWorkspace, useWs } from '../../lib/workspace';
import { isQuoteExpired, latestVersions, presentedAwaiting, quoteTotal, versionKey } from '../../lib/metrics';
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

// Count a contract when it was booked, and only the signed-off changes applied
// during this year. A new change on an older job doesn't rebook the whole project.
function salesYtd(ws: Workspace) {
  const jan1 = ws.today.slice(0, 4) + '-01-01';
  const inYear = (timestamp: string) => {
    const date = todayIn(ws.timeZone, new Date(timestamp));
    return date >= jan1 && date <= ws.today;
  };
  let cents = 0;
  for (const p of ws.projects) {
    if (inYear(p.accepted.acceptedAt ?? p.createdAt)) cents += p.baseContractCents;
  }
  for (const change of ws.changeOrders) {
    if (change.appliedAt && inYear(change.appliedAt)) cents += change.deltaCents;
  }
  return cents;
}

export default function Overview() {
  const ws = useWs();
  const idx = indexWorkspace(ws);
  const opportunities = ws.opportunities.filter(o => ACTIVE_STAGES.includes(o.stage));
  const waiting = presentedAwaiting(ws);
  const sales = useMemo(() => salesYtd(ws), [ws]);
  const activeProjects = ws.projects.filter((p) => p.status !== 'complete');
  const latest = latestVersions(ws.quotes);
  const proposals = ws.quotes.filter(q => q.version === latest.get(versionKey(q))).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const drafts = proposals.filter(q => q.status === 'open');
  const draft = drafts.find(q => {
    const stage = idx.opportunities.get(q.opportunityId)?.stage;
    return !q.importedFrom && stage !== 'won' && stage !== 'lost';
  });
  const recent = proposals.slice(0, 6);
  const empty = ws.clients.length === 0 && ws.opportunities.length === 0;

  return (
    <div className="stack-l">
      <PageHeader
        eyebrow={formatDateOnly(ws.today, 'long')}
        title="Overview"
      />
      {ws.sampleData && (
        <Banner kind="test" title="Fictional sample data">
          This workspace contains clearly labeled TEST records for demonstration. Names, prices and approvals are not real.
        </Banner>
      )}
      <section className="kpis" aria-label="Key figures">
        <Link to="/projects?status=all" className="card kpi" title="Contracts booked this year plus applied changes">
          <div className="stat">
            <span className="stat-label">Sales YTD</span>
            <span className="stat-value">{formatCents(sales, { whole: true })}</span>
          </div>
        </Link>
        <Link to="/opportunities" className="card kpi">
          <div className="stat">
            <span className="stat-label">Opportunities</span>
            <span className="stat-value">{opportunities.length}</span>
          </div>
        </Link>
        <Link to="/quotes?status=open" className="card kpi">
          <div className="stat">
            <span className="stat-label">Drafts</span>
            <span className="stat-value">{drafts.length}</span>
          </div>
        </Link>
        <Link to="/projects?status=active" className="card kpi">
          <div className="stat">
            <span className="stat-label">Active projects</span>
            <span className="stat-value">{activeProjects.length}</span>
          </div>
        </Link>
      </section>

      {empty ? (
        <div className="card">
          <EmptyState
            icon={<Target size={22} />}
            title="Start with a client and an opportunity"
            action={
              <div className="row" style={{ justifyContent: 'center' }}>
                <ButtonLink variant="primary"><Link to="/clients?new=1">
                  Add client
                </Link></ButtonLink>
                <ButtonLink><Link to="/catalog">
                  Set up catalog
                </Link></ButtonLink>
              </div>
            }
          >
            Add a client, then open an opportunity to start a proposal.
          </EmptyState>
        </div>
      ) : null}

      <section className="next-actions" aria-label="Next actions">
        <Link className={`card action-card ${draft ? '' : 'is-empty'}`} to={draft ? `/quotes/${draft.id}` : '/quotes?new=1'}>
          <FileText aria-hidden />
          <div className="grow">
            <div className="eyebrow">{draft ? 'Continue a draft' : 'New proposal'}</div>
            <div className="truncate action-title">{draft ? `${draft.number} v${draft.version} · ${draft.title}` : 'Start a proposal'}</div>
          </div>
          <ArrowRight aria-hidden />
        </Link>
        <Link className={`card action-card ${waiting.count ? '' : 'is-empty'}`} to="/quotes?status=presented&waiting=1">
          <Hourglass aria-hidden />
          <div className="grow">
            <div className="eyebrow">Review waiting proposals</div>
            <div className="truncate action-title">{waiting.count ? `${waiting.count} awaiting a decision · ${formatCents(waiting.valueCents, { whole: true })}` : 'Nothing is waiting on a client'}</div>
          </div>
          <ArrowRight aria-hidden />
        </Link>
      </section>

      <div className="overview-grid">
        <section className="card" aria-labelledby="recent-h">
          <div className="card-head">
            <h2 id="recent-h">Recent proposals</h2>
          </div>
          {recent.length === 0 ? (
            <p className="card-body small muted">No proposals yet.</p>
          ) : (
            <div className="table-wrap">
              <Table layout="directory" density="compact" phoneCards>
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
              </Table>
            </div>
          )}
        </section>

        <section className="card" aria-labelledby="act-h">
          <div className="card-head">
            <h2 id="act-h">Recent activity</h2>
          </div>
          {ws.activity.length === 0 ? (
            <EmptyState icon={<FolderKanban size={22} />} title="No activity yet" />
          ) : (
            <ol className="activity">
              {ws.activity.slice(0, 12).map((a) => {
                const removed = (a.refType === 'opportunity' && !idx.opportunities.has(a.refId)) ||
                  (a.refType === 'quote' && !idx.quotes.has(a.refId));
                const href = removed ? null : activityHref(a.refType, a.refId);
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
