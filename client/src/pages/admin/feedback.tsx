import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronLeft, ChevronRight, MessageSquarePlus } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { GroupSection } from '@/components/ds/list';
import { EmptyState } from '@/components/ds/empty-state';
import { StatusBadge } from '@/components/ds/status-badge';
import { LoadError } from '@/components/load-error';
import { Button } from '@/components/ui/button';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { rowPad } from '@/components/ui/collection-styles';
import { useToast } from '@/hooks/use-toast';
import { get, patch } from '@/lib/api';
import { AdminNav } from './nav';

type Note = { id: string; authorName: string; app: string; message: string; createdAt: string; reviewed: boolean };
type Inbox = { items: Note[]; total: number; unreviewed: number };
const size = 30;
const endpoint = '/api/admin/feedback';
const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const hourMinute = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

function SentTime({ iso }: { iso: string }) {
  const date = new Date(iso);
  const now = new Date();
  const day = date.toDateString() === now.toDateString() ? 'Today' : monthDay.format(date);
  const year = date.getFullYear() === now.getFullYear() ? '' : ', ' + date.getFullYear();
  return <time dateTime={iso} title={date.toLocaleString()}>{day}{year} · <span className="whitespace-nowrap">{hourMinute.format(date)}</span></time>;
}

export function FeedbackPage() {
  const [offset, setOffset] = useState(0);
  const cache = useQueryClient();
  const { toast } = useToast();
  const { data, error, refetch } = useQuery({
    queryKey: [endpoint, offset],
    queryFn: () => get<Inbox>(endpoint + '?offset=' + offset + '&limit=' + size),
    staleTime: 0,
  });
  const review = useMutation({
    networkMode: 'always',
    mutationFn: ({ id, reviewed }: Note) => patch(endpoint + '/' + id, { reviewed: !reviewed }),
    onSuccess: () => cache.invalidateQueries({ queryKey: [endpoint] }),
    onError: () => toast({ variant: 'destructive', title: 'Couldn’t update feedback', description: 'Please try again.' }),
  });

  return (
    <LayoutStack className="mx-auto max-w-4xl">
      <AdminNav />
      <PageHeader title="Feedback" actions={data && data.total > 0 &&
        <StatusBadge tone={data.unreviewed ? 'info' : 'ok'}>
          {data.unreviewed ? data.unreviewed + ' to review' : 'All reviewed'}
        </StatusBadge>} />
      {error ? <LoadError label="feedback" error={error} retry={refetch} />
        : !data ? <p role="status" className="text-small text-ink-muted">Loading feedback…</p>
        : !data.total ? <EmptyState icon={MessageSquarePlus} title="No feedback yet"
            description="Team suggestions and bug reports sent from the top bar will appear here." />
        : <>
          <GroupSection bodyAs="ul" divided>
            {data.items.map(note => (
              <li key={note.id} data-testid={'row-feedback-' + note.id} className={rowPad}>
                <LayoutStack space="related">
                  <LayoutRow wrap={false} className="justify-between">
                    <LayoutStack space="tight" className="[overflow-wrap:anywhere]">
                      <span className="text-row font-semibold">{note.authorName}</span>
                      <span className="text-small text-ink-muted">{note.app} · <SentTime iso={note.createdAt} /></span>
                    </LayoutStack>
                    <Button size="sm" variant={note.reviewed ? 'ghost' : 'secondary'} className="shrink-0"
                      data-testid={'button-review-feedback-' + note.id}
                      aria-label={(note.reviewed ? 'Reopen feedback from ' : 'Mark reviewed for ') + note.authorName}
                      title={note.reviewed ? 'Reopen feedback' : 'Mark reviewed'}
                      disabled={review.isPending} onClick={() => review.mutate(note)}>
                      {note.reviewed ? <><Check aria-hidden /> Reviewed</> : 'Mark reviewed'}
                    </Button>
                  </LayoutRow>
                  <p className="whitespace-pre-wrap text-body [overflow-wrap:anywhere]">{note.message}</p>
                </LayoutStack>
              </li>
            ))}
          </GroupSection>
          {data.total > size && <LayoutRow className="justify-center">
            <Button variant="outline" size="sm" iconOnly="always" aria-label="Newer feedback" disabled={!offset}
              onClick={() => setOffset(offset - size)}><ChevronLeft /></Button>
            <span className="text-small tabular-nums text-ink-muted">{offset + 1}–{offset + data.items.length} of {data.total}</span>
            <Button variant="outline" size="sm" iconOnly="always" aria-label="Older feedback" disabled={offset + size >= data.total}
              onClick={() => setOffset(offset + size)}><ChevronRight /></Button>
          </LayoutRow>}
        </>}
    </LayoutStack>
  );
}
