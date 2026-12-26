import { DisclosureSummary } from '@/components/ui/disclosure';
import { ExternalLink } from 'lucide-react';
import type { EngineeringReview, EngineeringSource, Evidence, FindingStatus } from '@shared/engineering';
import { Badge } from '../../components/ui';
import './engineering.css';

export const reviewStatus = {
  local: 'Local check',
  queued: 'Queued',
  researching: 'Researching',
  completed: 'Research complete',
  failed: 'Research failed',
} satisfies Record<EngineeringReview['status'], string>;

const labels = {
  incompatible: ['Incompatible', 'danger'],
  needs_information: ['Needs information', 'signal'],
  testing_required: ['Testing required', 'signal'],
  verified: ['Verified', 'success'],
} as const;

export function FindingBadge({ status }: { status: FindingStatus }) {
  const [label, tone] = labels[status];
  return <Badge tone={tone}>{label}</Badge>;
}

// Even citations in curated product records can originate in untrusted text.
function SourceTitle({ title, url }: { title: string; url?: string }) {
  const href = url && (/^https:\/\//i.test(url) || /^\/(?![\\/])/.test(url)) && !/[\s\\]/.test(url) ? url : null;
  return href
    ? <a href={href} target="_blank" rel="noopener noreferrer">{title} <ExternalLink size={13} aria-label="Opens in a new tab" /></a>
    : <strong>{title}</strong>;
}

export function Source({ source }: { source: EngineeringSource }) {
  return (
    <details className="eng-source">
      <DisclosureSummary density="row">{source.title}{source.leadOnly && <span className="muted"> · Unconfirmed</span>}</DisclosureSummary>
      <div className="xs muted">{[source.speaker, source.date, source.timestamp].filter(Boolean).join(' · ')}</div>
      {source.text && <p className="prewrap">{source.text}</p>}
      {source.url && <SourceTitle url={source.url} title="Open source" />}
    </details>
  );
}

export function EvidenceList({ items, sources }: { items: Evidence[]; sources?: Map<string, EngineeringSource> }) {
  return (
    <ul className="eng-list small">
      {items.map((item, i) => {
        const source = item.sourceId ? sources?.get(item.sourceId) : undefined;
        return (
          <li key={i}>
            <SourceTitle url={item.url ?? source?.url} title={item.title} />
            {item.excerpt && <p className="prewrap">{item.excerpt}</p>}
            {item.checkedAt && <div className="xs muted">Checked {new Date(item.checkedAt).toLocaleDateString()}</div>}
          </li>
        );
      })}
    </ul>
  );
}
