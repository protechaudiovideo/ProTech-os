// The proposal editor's "Drafted from consultation — review" banner (CNS-052): links back to the transcript and
// shows the open questions at the top. Shown only to people who can see consultations (Proposals edit).
import { useQuery } from '@tanstack/react-query';
import { AudioLines } from 'lucide-react';
import { Link } from 'react-router';
import { Banner } from '../../components/ui';
import { osFetch } from '../../lib/osApi';
import { useCanConsult } from './api';

interface Found { id: string; title: string; recordedAt: string | null; openQuestions: string[]; latest: boolean }

export function ConsultationBanner({ quoteId }: { quoteId: string }) {
  const can = useCanConsult();
  const q = useQuery({
    queryKey: ['consultation-for-quote', quoteId],
    queryFn: () => osFetch<{ consultation: Found | null }>(`/consultations/by-quote/${encodeURIComponent(quoteId)}`),
    enabled: can,
    staleTime: 60_000,
  });
  const c = q.data?.consultation;
  if (!c) return null;
  return (
    <div data-testid="banner-consultation">
      <Banner
        kind="warn"
        title={<span className="row" style={{ gap: 6 }}><AudioLines size={14} aria-hidden /> Drafted from a consultation — review before sending</span>}
        action={<Link className="btn btn-s" to={`/consultations/${c.id}`}>Open the transcript</Link>}
      >
        Claude drafted this from “{c.title}” using catalog products only. Check quantities, rooms and labor.
        {c.openQuestions.length > 0 && (
          <>
            <strong style={{ display: 'block', marginTop: 6 }}>Open questions</strong>
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              {c.openQuestions.map((x) => <li key={x}>{x}</li>)}
            </ul>
          </>
        )}
      </Banner>
    </div>
  );
}
