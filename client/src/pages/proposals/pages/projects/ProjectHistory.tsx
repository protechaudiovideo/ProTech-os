import { ChevronRight, ExternalLink, UserRound } from 'lucide-react';
import { Link } from 'react-router';
import type { DToolsProject } from '@shared/proposals/dtools-projects';
import { ProjectStatusBadge, QuoteStatusBadge } from '../../components/StatusBadges';
import { ButtonLink, Badge, Dialog, Money } from '../../components/ui';
import type { Quote } from '@shared/proposals/schemas';
import { jobName } from '@shared/proposals/opportunities';

export function historyPath(p: DToolsProject) {
  return `/history/project/${encodeURIComponent(p.id)}`;
}

// A project may be named for the client alone. Don't repeat that name or invent a scope.
export function projectLabel(client: string | null | undefined, name: string, versions: Quote[]) {
  const title = client?.trim() || name;
  const subtitle = jobName(name.trim(), title, versions);
  return { title, subtitle };
}

export function HistoryStatus({ status }: Pick<DToolsProject, 'status'>) {
  return status === 'archived' || status === 'history'
    ? <Badge>{status === 'history' ? 'History' : 'Archived'}</Badge>
    : <ProjectStatusBadge status={status} />;
}

export function ProjectVersions({ quotes }: { quotes: Quote[] }) {
  return (
    <div className="project-versions">
      {quotes.map(q => (
        <Link key={q.id} to={`/quotes/${encodeURIComponent(q.id)}`} className="small">
          <span className="grow">
            <strong>{q.title || q.number}</strong>
            {q.title && <span className="xs muted block">{q.number}</span>}
          </span>
          <QuoteStatusBadge status={q.status} />
          <strong className="num" aria-label={`Version ${q.version}`}>v{q.version}</strong>
          <ChevronRight size={16} aria-hidden />
        </Link>
      ))}
    </div>
  );
}

export function ProjectHistory({ project: p, quotes, onClose }: {
  project: DToolsProject; quotes: Quote[]; onClose: () => void;
}) {
  const { title, subtitle } = projectLabel(p.customer, p.name, quotes);
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }} title={title} focusTitle pinnedHeader
      description={<span className="[overflow-wrap:anywhere]">{[subtitle, p.number, 'D-Tools', p.manager].filter(Boolean).join(' · ')}</span>}>
      <div className="stack">
        <div className="row-between">
          <div className="row">
            <HistoryStatus status={p.status} />
            {p.stage && <span className="small muted [overflow-wrap:anywhere]">{p.stage}</span>}
          </div>
          {p.priceCents != null && <Money cents={p.priceCents} />}
        </div>
        <section aria-labelledby="project-versions-title">
          <h3 id="project-versions-title">Proposals</h3>
          {quotes.length ? <ProjectVersions quotes={quotes} /> : <p className="small muted">No proposal is linked to this project.</p>}
        </section>
        <div className="row">
          {p.customerId && <ButtonLink size="s"><a href={`/customers/${encodeURIComponent(p.customerId)}`}><UserRound aria-hidden /> View client</a></ButtonLink>}
          {p.jobId && <ButtonLink size="s"><a href={`/projects/${encodeURIComponent(p.jobId)}`}>Open job <ExternalLink aria-hidden /></a></ButtonLink>}
          {p.materials.map(m => (
            <ButtonLink key={m.id} size="s"><a href={`/jobs/projects/${encodeURIComponent(m.id)}`}>
              {p.materials.length > 1 ? m.name : 'Materials'} <ExternalLink aria-hidden />
            </a></ButtonLink>
          ))}
          {p.opportunityIds.map((id, i) => (
            <ButtonLink key={id} size="s"><Link to={`/opportunities?focus=${encodeURIComponent(id)}`}>
              Opportunity{p.opportunityIds.length > 1 && ` ${i + 1}`}
            </Link></ButtonLink>
          ))}
          {p.published && <ButtonLink size="s"><Link to={historyPath(p)}>D-Tools record</Link></ButtonLink>}
        </div>
      </div>
    </Dialog>
  );
}
