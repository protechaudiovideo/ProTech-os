import { DisclosureSummary } from '@/components/ui/disclosure';
// Technical checks belong alongside the engineering review.
import { useQuery } from '@tanstack/react-query';
import { AudioLines } from 'lucide-react';
import { Link } from 'react-router';

import { osFetch } from '../../lib/osApi';
import { useCanConsult } from './api';

interface Found { id: string; title: string; recordedAt: string | null; openQuestions: string[]; latest: boolean }

export function ConsultationBanner({ quoteId, calculations }: { quoteId: string; calculations: string[] }) {
  const can = useCanConsult();
  const q = useQuery({
    queryKey: ['consultation-for-quote', quoteId],
    queryFn: () => osFetch<{ consultation: Found | null }>(`/consultations/by-quote/${encodeURIComponent(quoteId)}`),
    enabled: can,
    staleTime: 60_000,
  });
  const c = q.data?.consultation;
  if (!can || (!c && !calculations.length)) return null;
  const questions = c?.openQuestions ?? [];
  return (
    <details data-testid="banner-consultation" className="rounded-xl border bg-card px-3 text-sm [overflow-wrap:anywhere]">
      <DisclosureSummary className="font-semibold">
        {c ? 'Consultation' : 'Estimate'} · {questions.length > 0 && `${questions.length} open question${questions.length===1?'':'s'}`}
        {questions.length > 0 && calculations.length > 0 && ' · '}
        {calculations.length > 0 && 'Design calculations'}
        {!questions.length && !calculations.length && 'Source transcript'}
      </DisclosureSummary>
      {c && <Link to={`/consultations/${c.id}`} className="inline-flex items-center gap-2 pb-2">
        <AudioLines size={14} aria-hidden /> Open transcript · {c.title}
      </Link>}
      {!!questions.length && <ul className="list-disc space-y-1 pb-3 pl-5">
        {questions.map((x,i) => <li key={i}>{x.replace(/^Design review · /, '')}</li>)}
      </ul>}
      {!!calculations.length && <ul className="space-y-1 pb-3">{calculations.map((x,i)=><li key={i}>{x}</li>)}</ul>}
    </details>
  );
}
