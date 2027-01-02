import { Link } from 'wouter';
import { useState, useRef, useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CircleCheck, ChevronLeft, ChevronRight, Inbox as InboxIcon, MessageSquarePlus, Reply } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { GroupSection } from '@/components/ds/list';
import { EmptyState } from '@/components/ds/empty-state';
import { StatusBadge } from '@/components/ds/status-badge';
import { LoadError } from '@/components/load-error';
import { Button } from '@/components/ui/button';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { rowPad } from '@/components/ui/collection-styles';
import { useToast } from '@/hooks/use-toast';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { get, patch, post, ApiError } from '@/lib/api';
import { AdminNav } from './nav';
import { canDecide, InboxBuild, CreateFeature, DevelopmentPanel, DevelopmentStatus, developmentEndpoint, useDevelopment } from './feedback-development';

type Note = { id: string; authorName: string; app: string; message: string; createdAt: string; reviewed: boolean; replyCount: number };
type Inbox = { items: Note[]; total: number; unreviewed: number };
const size = 30;
const adminInbox = '/api/admin/feedback';
const mineInbox = '/api/feedback';
const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const hourMinute = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

function SentTime({ iso }: { iso: string }) {
  const date = new Date(iso);
  const now = new Date();
  const day = date.toDateString() === now.toDateString() ? 'Today' : monthDay.format(date);
  const year = date.getFullYear() === now.getFullYear() ? '' : ', ' + date.getFullYear();
  return <time dateTime={iso} title={date.toLocaleString()}>{day}{year} · <span className="whitespace-nowrap">{hourMinute.format(date)}</span></time>;
}

export function FeedbackPage({ mine = false }: { mine?: boolean }) {
  const endpoint = mine ? mineInbox : adminInbox;
  const [offset, setOffset] = useState(0);
  const cache = useQueryClient();
  const { toast } = useToast();
  const { data, error, refetch } = useQuery({
    queryKey: [endpoint, offset],
    queryFn: () => get<Inbox>(endpoint + '?offset=' + offset + '&limit=' + size),
    gcTime: 0,
    staleTime: 0,
    refetchInterval: 60_000,
  });
  const development = useDevelopment(!mine && data ? data.items.map(note => note.id) : undefined);
  const owner = !mine && !development.error && development.data?.owner;
  const review = useMutation({
    networkMode: 'always',
    mutationFn: ({ id, reviewed }: Note) => patch(endpoint + '/' + id, { reviewed: !reviewed }),
    onSuccess: () => cache.invalidateQueries({ queryKey: [endpoint] }),
    onError: () => toast({ variant: 'destructive', title: 'Couldn’t update feedback', description: 'Please try again.' }),
  });

  return (
    <LayoutStack className="mx-auto max-w-4xl">
      {!mine && <AdminNav />}
      <PageHeader title={mine ? "My feedback" : "Feedback"} actions={!mine && data && <>
        {data.total > 0 && <StatusBadge tone={data.unreviewed ? 'info' : 'ok'} dot={!owner}
          density={owner ? 'compact' : undefined} className={owner ? 'max-[350px]:sr-only' : undefined}
          title={data.unreviewed ? data.unreviewed + ' to review' : 'All reviewed'}>
          {owner && (data.unreviewed ? <InboxIcon aria-hidden className="min-[430px]:hidden" /> : <Check aria-hidden className="min-[430px]:hidden" />)}
          {data.unreviewed || null}<span className={owner ? 'max-[430px]:sr-only' : undefined}>{data.unreviewed ? ' to review' : 'All reviewed'}</span>
        </StatusBadge>}
        {owner && <CreateFeature />}
      </>} />
      {!mine && development.error && <LoadError label="development status" error={development.error} retry={development.refetch} />}
      {error ? <LoadError label="feedback" error={error} retry={refetch} />
        : !data ? <p role="status" className="text-small text-ink-muted">Loading feedback…</p>
        : !data.total ? <EmptyState icon={MessageSquarePlus} title="No feedback yet"
            description={mine ? "Use Give feedback in the top bar to send a suggestion or report a problem." : "Team suggestions and bug reports sent from the top bar will appear here."} />
        : <>
          <GroupSection bodyAs="ul" divided>
            {data.items.map(note => {
              const entry = owner ? development.data?.items[note.id] : undefined;
              const job = entry?.latest;
              const build = entry && canDecide(job) && job?.status !== 'declined';
              return <li key={note.id} data-testid={'row-feedback-' + note.id} className={rowPad}>
                <LayoutStack space="related">
                  <div className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1 [overflow-wrap:anywhere] ${mine ? '' : 'max-[360px]:grid-cols-1'}`}>
                    <LayoutRow space="tight">
                      <span className="text-row font-semibold">{mine ? note.app : note.authorName}</span>
                      {job && <DevelopmentStatus job={job} />}
                    </LayoutRow>
                    <LayoutRow space="tight" wrap={false} className={`${build ? 'sm:row-span-2' : 'row-span-2'} self-center ${mine ? '' : 'max-[360px]:order-last max-[360px]:row-span-1 max-[360px]:justify-between'}`}>
                      <Button asChild size="sm" inset="tight" variant="ghost" tone="brand">
                        <Link href={'/feedback/' + note.id} data-testid="feedback-open">
                          <Reply aria-hidden className="max-sm:hidden" />
                          {note.replyCount ? note.replyCount + (note.replyCount === 1 ? ' reply' : ' replies') : owner ? 'Open' : mine ? 'View' : 'Reply'}
                        </Link>
                      </Button>
                      {!mine && <Button size="sm" iconOnly={build ? 'below-sm' : undefined}
                        variant={note.reviewed ? 'ghost' : 'secondary'} inset="compact"
                        data-testid={'button-review-feedback-' + note.id}
                        aria-label={(note.reviewed ? 'Reopen feedback from ' : 'Mark reviewed for ') + note.authorName}
                        title={note.reviewed ? 'Reopen feedback' : 'Mark reviewed'}
                        disabled={review.isPending} onClick={() => review.mutate(note)}>
                        {note.reviewed ? <Check aria-hidden /> : build && <CircleCheck aria-hidden className="sm:hidden" />}
                        <span className={build ? 'max-sm:hidden' : undefined}>{note.reviewed ? 'Reviewed' : 'Mark reviewed'}</span>
                      </Button>}
                      {build && <InboxBuild note={note} entry={entry} connected={!!development.data?.connected} />}
                    </LayoutRow>
                    <span className={`text-small text-ink-muted ${build ? 'max-sm:col-span-full' : ''}`}>{!mine && note.app + ' · '}<SentTime iso={note.createdAt} /></span>
                  </div>
                  <p className="whitespace-pre-wrap text-body [overflow-wrap:anywhere]">{note.message}</p>
                </LayoutStack>
              </li>;
            })}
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

type Answer = Pick<Note, 'id' | 'authorName' | 'message' | 'createdAt'>;
type Thread = Omit<Note, 'replyCount'> & { canReply: boolean; replies: Answer[] };

export function FeedbackThread({ id, admin }: { id: string; admin: boolean }) {
  const valid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id);
  const endpoint = mineInbox + '/' + encodeURIComponent(id);
  const cache = useQueryClient();
  const [draft, setDraft] = useState('');
  const attempt = useRef<{ clientId: string; message: string } | null>(null);
  const lastReply = useRef<HTMLLIElement>(null);
  const { data, error, refetch } = useQuery({
    queryKey: [endpoint],
    queryFn: () => get<Thread>(endpoint),
    gcTime: 0,
    staleTime: 0,
    refetchInterval: 30_000,
    enabled: valid,
  });
  const send = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: (body: { message: string; clientId: string }) => post<Answer>(endpoint + '/replies', body),
    onSuccess: async answer => {
      attempt.current = null;
      setDraft('');
      await cache.cancelQueries({ queryKey: [endpoint] });
      cache.setQueryData<Thread>([endpoint], current => !current || current.replies.some(r => r.id === answer.id)
        ? current : { ...current, replies: [...current.replies, answer] });
      void cache.invalidateQueries({ queryKey: [endpoint] });
      void cache.invalidateQueries({ queryKey: [adminInbox] });
      void cache.invalidateQueries({ queryKey: [mineInbox] });
      void cache.invalidateQueries({ queryKey: [developmentEndpoint] });
      lastReply.current?.scrollIntoView({ block: 'nearest' });
    },
  });
  const unavailable = !valid || (error instanceof ApiError && [401, 403, 404].includes(error.status));
  const ready = !!data && !unavailable;
  useEffect(() => {
    if (ready) lastReply.current?.scrollIntoView({ block: 'nearest' });
  }, [ready]);
  return (
    <LayoutStack className="mx-auto max-w-3xl">
      <PageHeader title="Feedback" actions={
        <Button asChild size="sm" variant="ghost" tone="brand">
          <Link href={admin ? '/admin/feedback' : '/feedback'}>{admin ? 'All feedback' : 'My feedback'}</Link>
        </Button>
      } />
      {unavailable ? <EmptyState icon={MessageSquarePlus} title="Feedback unavailable"
        description="You can only open feedback you submitted or have permission to review." />
        : !data ? error ? <LoadError label="feedback" error={error} retry={refetch} />
          : <p role="status" className="text-small text-ink-muted">Loading feedback…</p>
        : <>
          <GroupSection bodyAs="ul" divided>
            {[data, ...data.replies].map((item, index) => (
              <li key={item.id} ref={index && index === data.replies.length ? lastReply : null} className={rowPad}>
                <LayoutStack space="tight" className="[overflow-wrap:anywhere]">
                  <LayoutRow>
                    <span className="text-row font-semibold">{item.authorName}</span>
                    <span className="text-small text-ink-muted">{index === 0 && data.app + ' · '}<SentTime iso={item.createdAt} /></span>
                  </LayoutRow>
                  <p className="whitespace-pre-wrap text-body">{item.message}</p>
                </LayoutStack>
              </li>
            ))}
          </GroupSection>
          {admin && <DevelopmentPanel id={id} replyCount={data.replies.length} refreshThread={refetch} />}
          {!data.canReply && <p className="text-small text-ink-muted">
            {admin ? 'The sender’s account is no longer available.' : 'You can respond here when an admin replies.'}
          </p>}
          {data.canReply && <form onSubmit={event => {
            event.preventDefault();
            const message = draft.trim();
            if (!message || send.isPending) return;
            // Retrying a lost response must not send a second notification.
            if (attempt.current?.message !== message) attempt.current = { message, clientId: crypto.randomUUID() };
            send.mutate(attempt.current);
          }}>
            <LayoutStack space="related">
              <FieldStack>
                <Label className="text-ink" htmlFor="feedback-reply">Reply</Label>
                <Textarea id="feedback-reply" data-testid="input-reply" rows={3} maxLength={2000}
                  placeholder="Write a reply…" value={draft} readOnly={send.isPending}
                  onChange={event => { setDraft(event.target.value); if (send.isError) send.reset(); }} />
                {draft.length >= 1800 && <span role="status" className="text-small text-ink-muted">{2000 - draft.length} characters left</span>}
                {send.isError && <p role="alert" className="text-small text-danger">Couldn’t confirm delivery. Please try again.</p>}
              </FieldStack>
              <LayoutRow wrap={false} className="justify-between">
                <span className="text-small text-ink-muted">{admin ? 'Visible to the sender and admins.' : 'Visible to you and admins.'}</span>
                <Button type="submit" variant={admin ? 'secondary' : 'default'} className="shrink-0" data-testid="send-reply" disabled={!draft.trim() || send.isPending}>
                  {send.isPending ? 'Sending…' : 'Send reply'}
                </Button>
              </LayoutRow>
            </LayoutStack>
          </form>}
        </>}
    </LayoutStack>
  );
}
