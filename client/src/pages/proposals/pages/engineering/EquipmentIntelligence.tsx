import { DisclosureSummary } from '@/components/ui/disclosure';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ProductLesson } from '@shared/engineering';
import { ErrorState, Loading } from '../../components/ui';
import { osFetch } from '../../lib/osApi';
import { useCanConsult, when } from '../consultations/api';
import { EvidenceList, FindingBadge } from './Evidence';

export function EquipmentIntelligence({ productId }: { productId: string }) {
  const [open, setOpen] = useState(false);
  const allowed = useCanConsult();
  const q = useQuery({
    queryKey: ['engineering', 'product', productId],
    queryFn: () => osFetch<{ lessons: ProductLesson[] }>(`/engineering/products/${encodeURIComponent(productId)}`),
    enabled: allowed && open,
    retry: false,
    gcTime: 0,
  });
  if (!allowed) return null;
  return (
    <details className="eng-source" onToggle={e => setOpen(e.currentTarget.open)}>
      <DisclosureSummary density="row">Equipment intelligence</DisclosureSummary>
      {open && (q.isPending ? <Loading rows={1} /> : q.isError ?
        <ErrorState error={q.error} onRetry={() => void q.refetch()} /> :
        !q.data.lessons.length ? <p className="small muted">No engineering findings saved for this product yet.</p> :
        <ul className="eng-list">
          {q.data.lessons.map((lesson, i) => (
            <li key={i}>
              <div className="row"><FindingBadge status={lesson.status} /><span className="xs muted">{when(lesson.reviewedAt)}</span></div>
              <strong>{lesson.title}</strong>
              <p className="small">{lesson.configuration}</p>
              <p className="small">{lesson.detail}</p>
              {!!lesson.evidence.length && <details className="eng-source">
                <DisclosureSummary density="row">Evidence ({lesson.evidence.length})</DisclosureSummary>
                <EvidenceList items={lesson.evidence} />
              </details>}
            </li>
          ))}
        </ul>)}
    </details>
  );
}
