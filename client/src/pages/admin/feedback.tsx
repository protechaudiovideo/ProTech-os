import { Link, useSearch, useLocation } from 'wouter';
import type { FeedbackBug } from '@shared/feedback';
import { BugDetail, BugStatus } from './feedback-bug';
import { useState, useRef, useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bug, ChevronLeft, ChevronRight, MessageSquare, MessageSquarePlus, Reply } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { GroupSection } from '@/components/ds/list';
import { EmptyState } from '@/components/ds/empty-state';
import { SearchField } from '@/components/ui/search-field';
import { Segmented } from '@/components/ds/segmented';
import { StatusBadge } from '@/components/ds/status-badge';
import { LoadError } from '@/components/load-error';
import { Button } from '@/components/ui/button';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { groupedRows, rowPad } from '@/components/ui/collection-styles';
import { useToast } from '@/hooks/use-toast';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { get, patch, post, ApiError } from '@/lib/api';
import { AdminNav } from './nav';
import { canDecide, InboxBuild, CreateFeature, DevelopmentPanel, DevelopmentStatus, developmentEndpoint, useDevelopment } from './feedback-development';

type Note = { bug?: FeedbackBug; id: string; authorName: string; app: string; message: string; createdAt: string; reviewed: boolean; replyCount: number; activityAt?: string; latestReplyByAuthor?: boolean };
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

function activityDay(iso: string) {
  const date = new Date(iso);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return 'Today';
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return monthDay.format(date) + (date.getFullYear() === today.getFullYear() ? '' : ', ' + date.getFullYear());
}

function groupNotes(items: Note[], mine: boolean) {
  const days = new Map<string, Note[]>();
  for (const note of items) {
    const day = mine ? '' : activityDay(note.activityAt ?? note.createdAt);
    if (!days.has(day)) days.set(day, []);
    days.get(day)!.push(note);
  }
  return Array.from(days);
}

export function FeedbackPage({ mine = false }: { mine?: boolean }) {
  const endpoint = mine ? mineInbox : adminInbox;
  const [location, navigate] = useLocation();
  const bugs = new URLSearchParams(useSearch()).get('kind') === 'bug';
  const [tab, setTab] = useState<'pending' | 'reviewed'>('pending');
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const cache = useQueryClient();
  const { toast } = useToast();
  const reviewed = tab === 'reviewed';
  useEffect(() => {
    if (input.trim() === search) return;
    const timer = setTimeout(() => { setSearch(input.trim()); setOffset(0); }, 240);
    return () => clearTimeout(timer);
  }, [input, search]);
  const { data, error, refetch } = useQuery({
    queryKey: [endpoint, offset, tab, search, bugs],
    queryFn: () => {
      const params = new URLSearchParams({ offset: String(offset), limit: String(size) });
      if (bugs) params.set('kind', 'bug');
      if (!mine) params.set('reviewed', String(reviewed));
      if (search) params.set('search', search);
      return get<Inbox>(endpoint + '?' + params);
    },
    gcTime: 0,
    staleTime: 0,
    refetchInterval: mine ? 60_000 : 30_000,
  });
  const done = data && data.total - data.unreviewed;
  const total = mine ? data?.total : reviewed ? done : data?.unreviewed;
  // The last item on a page can leave the tab after an action or a worker update.
  useEffect(() => {
    if (total !== undefined && offset && offset >= total) setOffset(Math.max(0, Math.ceil(total / size) - 1) * size);
  }, [total, offset]);
  const development = useDevelopment(!mine && data ? data.items.map(note => note.id) : undefined);
  const owner = !mine && !development.error && development.data?.owner;
  const review = useMutation({
    networkMode: 'always',
    mutationFn: ({ id, reviewed }: Note) => patch(endpoint + '/' + id, { reviewed: !reviewed }),
    onSuccess: () => cache.invalidateQueries({ queryKey: [endpoint] }),
    onError: () => toast({ variant: 'destructive', title: 'Couldn’t update feedback', description: 'Please try again.' }),
  });

  const toggleBugs = () => {
    setOffset(0);
    navigate(location + (bugs ? '' : '?kind=bug'), { replace: true });
  };
  const bugFilter = <Button size="sm" variant={bugs ? 'secondary' : 'outline'} inset="compact" aria-label="Bugs only"
    aria-pressed={bugs} data-testid="filter-bugs" title="Bugs only" onClick={toggleBugs}>
    <Bug />Bugs{bugs && ' ✓'}
  </Button>;

  return (
    <LayoutStack className="mx-auto max-w-4xl">
      {!mine && <AdminNav />}
      <PageHeader title={mine ? 'My feedback' : 'Feedback'} actions={mine ? bugFilter : owner && <CreateFeature />} />
      {!mine && <LayoutRow className="justify-start">
        <Segmented<'pending' | 'reviewed'> aria-label="Feedback review status" value={tab} size="compact"
          onChange={value => { setTab(value); setOffset(0); }}
          options={[
            { value: 'pending', label: 'Needs review', count: data?.unreviewed, testId: 'tab-pending' },
            { value: 'reviewed', label: 'Reviewed', count: done, testId: 'tab-reviewed' },
          ]} />
        <LayoutRow wrap={false} className="w-full md:w-auto md:flex-1">
          {bugFilter}
          <SearchField className="flex-1 md:ml-auto md:max-w-64" label="Search feedback" value={input} maxLength={200}
            onChange={e => setInput(e.target.value)} />
        </LayoutRow>
      </LayoutRow>}
      {!mine && development.error && <LoadError label="development status" error={development.error} retry={development.refetch} />}
      {error ? <LoadError label="feedback" error={error} retry={refetch} />
        : !data || total === undefined ? <p role="status" className="text-small text-ink-muted">Loading feedback…</p>
        : !total && (search || bugs) ? <EmptyState density="compact"
            title={search ? 'No matches in this tab' : 'No bugs in this view'}
            description={search ? (bugs ? 'Clear the search to see all bugs in this tab.' : 'Try another search or switch tabs.') : 'Remove the Bugs filter to see all feedback.'}
            onClearFilter={search ? () => { setInput(''); setSearch(''); setOffset(0); } : toggleBugs} />
        : !total ? <EmptyState icon={MessageSquarePlus}
            title={mine ? 'No feedback yet' : reviewed ? 'No reviewed requests' : 'Nothing needs review'}
            description={mine ? 'Use Give feedback in the top bar to send a suggestion or report a problem.'
              : reviewed ? 'Reviewed requests will appear here.'
              : 'New requests and follow-ups will appear here.'} />
        : <>
          {groupNotes(data.items, mine).map(([day, notes]) => <section key={day}>
            {day && <h2 className="pb-1 text-small font-semibold text-ink-muted">{day}</h2>}
            <ul className={groupedRows}>
              {notes.map(note => {
                const entry = owner ? development.data?.items[note.id] : undefined;
                const job = entry?.latest;
                const build = !note.bug && !reviewed && entry && canDecide(job) && job?.status !== 'declined';
                const replies = note.replyCount ? note.replyCount + (note.replyCount === 1 ? ' reply' : ' replies') : '';
                const iso = note.activityAt ?? note.createdAt;
                const when = new Date(iso);
                const newReply = !reviewed && note.latestReplyByAuthor && !!replies;
                const href = '/feedback/' + note.id;
                if (mine) return <li key={note.id} data-testid={'row-feedback-' + note.id} className={rowPad}>
                  <LayoutStack space="related">
                    <LayoutRow className="justify-between" wrap={false}>
                      <LayoutStack space="tight" className="[overflow-wrap:anywhere]">
                        <LayoutRow space="tight"><span className="text-row font-semibold">{note.app}</span>{note.bug && <BugStatus bug={note.bug} />}</LayoutRow>
                        <span className="text-small text-ink-muted"><SentTime iso={note.createdAt} /></span>
                      </LayoutStack>
                      <Button asChild size="sm" inset="tight" variant="ghost" tone="brand">
                        <Link href={href} data-testid="feedback-open"><Reply aria-hidden className="max-sm:hidden" />{replies || 'View'}</Link>
                      </Button>
                    </LayoutRow>
                    <p className="whitespace-pre-wrap text-body [overflow-wrap:anywhere]">{note.message}</p>
                  </LayoutStack>
                </li>;
                return <li key={note.id} data-testid={'row-feedback-' + note.id} className="px-3 py-1 sm:py-2">
                  <div className="grid items-center gap-1 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-3">
                    <Link href={href} data-testid="feedback-open"
                      className="group min-w-0 rounded-sm focus-visible:outline-brand [overflow-wrap:anywhere]">
                      <span className="flex flex-col gap-0.5">
                        <span className="line-clamp-2 text-row font-semibold group-hover:text-brand">{note.message}</span>
                        <span className="flex flex-wrap items-center gap-1 text-small text-ink-muted">
                          {note.bug && (job ? <Bug aria-label="Bug" className="size-icon" /> : <BugStatus bug={note.bug} />)}
                          {job ? <DevelopmentStatus job={job} /> : newReply && !note.bug && <StatusBadge tone="warn" density="compact">New reply</StatusBadge>}
                          <span>{note.app} · <span>{note.authorName}</span> · <time className="whitespace-nowrap" dateTime={iso}
                            title={when.toLocaleString()}>{hourMinute.format(when)}</time></span>
                          {replies && <span className="inline-flex items-center gap-1 whitespace-nowrap" title={replies}>
                            {(job || note.bug) && newReply && 'New reply'}<MessageSquare aria-hidden className="size-3" />
                            <span aria-hidden>{note.replyCount}</span><span className="sr-only">{replies}</span>
                          </span>}
                          {activityDay(note.createdAt) !== day && <span className="hidden whitespace-nowrap sm:inline">· Submitted {monthDay.format(new Date(note.createdAt))}</span>}
                        </span>
                      </span>
                    </Link>
                    <LayoutRow className="justify-end">
                      {reviewed && job && !canDecide(job) ? <Button asChild size="sm" variant="outline" inset="compact">
                        <Link href={href}>View</Link>
                      </Button> : <Button size="sm" variant="outline" inset="compact"
                        data-testid={'button-review-feedback-' + note.id}
                        aria-label={(reviewed ? 'Reopen feedback from ' : 'Mark reviewed for ') + note.authorName}
                        disabled={review.isPending} onClick={() => review.mutate(note)}>
                        {reviewed ? 'Reopen' : 'Mark reviewed'}
                      </Button>}
                      {build && <InboxBuild note={note} entry={entry} connected={!!development.data?.connected} />}
                    </LayoutRow>
                  </div>
                </li>;
              })}
            </ul>
          </section>)}
          {total > size && <LayoutRow className="justify-center">
            <Button variant="outline" size="sm" iconOnly="always" aria-label="Newer feedback" disabled={!offset}
              onClick={() => setOffset(offset - size)}><ChevronLeft /></Button>
            <span className="text-small tabular-nums text-ink-muted">{offset + 1}–{offset + data.items.length} of {total}</span>
            <Button variant="outline" size="sm" iconOnly="always" aria-label="Older feedback" disabled={offset + size >= total}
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
    refetchInterval: ({ state: { data } }) => ['queued', 'assessing'].includes(data?.bug?.status ?? '') ? 5000 : 30_000,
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
      <PageHeader title={data?.bug ? 'Bug report' : 'Feedback'} actions={
        <Button asChild size="sm" variant="ghost" tone="brand">
          <Link href={(admin ? '/admin/feedback' : '/feedback') + (data?.bug ? '?kind=bug' : '')}>{data?.bug ? 'Bugs' : admin ? 'All feedback' : 'My feedback'}</Link>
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
          {data.bug && <BugDetail bug={data.bug} endpoint={endpoint} />}
          {admin && <DevelopmentPanel awaitingAssessment={!!data.bug && data.bug.status !== 'assessed'} id={id} replyCount={data.replies.length} refreshThread={refetch} />}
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
