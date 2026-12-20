import { ExternalLink } from 'lucide-react';
import { Link } from 'react-router';
import type { DToolsProject } from '@shared/proposals/dtools-projects';
import { ProjectStatusBadge, QuoteStatusBadge } from '../../components/StatusBadges';
import { Badge, Dialog, Money } from '../../components/ui';
import type { Quote } from '@shared/proposals/schemas';

function historyPath(p: DToolsProject) {
  return `/history/project/${encodeURIComponent(p.id)}`;
}

export function HistoryRow({ project: p, quoteCount, index, href }: {
  project: DToolsProject; quoteCount: number; index: number; href: string;
}) {
  return (
    <tr data-alpha-index={index} data-testid="dtools-project-row">
      <td>
        <Link className="rowlink" to={p.published ? historyPath(p) : href}>{p.name}</Link>
        <div className="xs muted">{[p.number, 'D-Tools'].filter(Boolean).join(' · ')}</div>
      </td>
      <td className="small">{p.customer || '—'}</td>
      <td data-phone="end2">
        {p.status === 'archived' || p.status === 'history' ? <Badge>{p.status === 'history' ? 'History' : 'Archived'}</Badge> : <ProjectStatusBadge status={p.status} />}
      </td>
      <td className="r" data-phone="end">{p.priceCents == null ? '—' : <Money cents={p.priceCents} />}</td>
      <td className="small" data-phone="hide">
        {quoteCount ? <Link to={href}>{quoteCount} proposal{quoteCount === 1 ? '' : 's'}</Link> : '—'}
      </td>
      <td className="small" data-phone="meta">
        <Link to={href}>Project links</Link>
      </td>
    </tr>
  );
}

export function ProjectHistory({ project: p, quotes, onClose }: {
  project: DToolsProject; quotes: Quote[]; onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }} title={p.name} focusTitle pinnedHeader
      description={[p.number, 'D-Tools', p.stage, p.manager].filter(Boolean).join(' · ')}>
      <div className="stack-l">
        {p.customer && <div className="row-between">
          {p.customerId ? <a href={`/customers/${p.customerId}`}>{p.customer}</a> : p.customer}
          {p.priceCents != null && <Money cents={p.priceCents} />}
        </div>}
        <div className="row">
          {p.published && <Link className="btn btn-s" to={historyPath(p)}>D-Tools record</Link>}
          {p.jobId && <a className="btn btn-s" href={`/projects/${p.jobId}`}>Open job <ExternalLink aria-hidden /></a>}
          {p.materials.map(m => (
            <a key={m.id} className="btn btn-s" href={`/jobs/projects/${encodeURIComponent(m.id)}`}>
              {p.materials.length > 1 ? m.name : 'Materials'} <ExternalLink aria-hidden />
            </a>
          ))}
          {p.opportunityIds.map((id, i) => (
            <Link key={id} className="btn btn-s" to={`/opportunities?focus=${encodeURIComponent(id)}`}>
              Opportunity{p.opportunityIds.length > 1 && ` ${i + 1}`}
            </Link>
          ))}
        </div>
        <div className="stack">
          <h3>Proposals and revisions</h3>
          {quotes.length === 0 && <p className="small muted">No proposal is linked to this project.</p>}
          {quotes.map(q => (
            <div key={q.id} className="row-between">
              <Link to={`/quotes/${encodeURIComponent(q.id)}`} className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <strong>{q.number} · v{q.version}</strong>
                <div className="small muted">{q.title}</div>
              </Link>
              <QuoteStatusBadge status={q.status} />
            </div>
          ))}
        </div>
      </div>
    </Dialog>
  );
}
