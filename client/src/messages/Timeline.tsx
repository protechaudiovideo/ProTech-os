import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, Bookmark, Check, CheckCheck, ChevronUp, MessageCircle, MessageSquareReply, Pin } from 'lucide-react';
import type { ChatHome, Post, Room, SearchInput } from '@shared/messages';
import { EmptyState } from '@/components/ds/empty-state';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { search } from './api';
import { MessageFiles, MessageText } from './MessageContent';
import { useMessageActions } from './MessageActions';

type TimelineProps = {
  home: ChatHome;
  room: Room;
  parentId?: string;
  focusId?: string;
  onThread: (id: string) => void;
  onRead: (seq: number) => void;
  revision: number;
};

const date = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', weekday: 'short'});
const clock = new Intl.DateTimeFormat(undefined, {hour: 'numeric', minute: '2-digit'});
function dayLabel(value: Date) {
  const now = new Date();
  if (value.toDateString() === now.toDateString()) return 'Today';
  now.setDate(now.getDate() - 1);
  if (value.toDateString() === now.toDateString()) return 'Yesterday';
  return date.format(value) + (value.getFullYear() === new Date().getFullYear() ? '' : ', ' + value.getFullYear());
}
function Divider({ label, unread }: {label: string; unread?: boolean}) {
  return <div className={cn('flex items-center gap-3 px-4 py-2 text-label', unread ? 'text-brand-ink' : 'text-ink-muted')}>
    <span aria-hidden className={cn('h-px flex-1', unread ? 'bg-brand/50' : 'bg-line')} />
    {label}
    <span aria-hidden className={cn('h-px flex-1', unread ? 'bg-brand/50' : 'bg-line')} />
  </div>;
}

function MessageRow({ home, room, message, onThread, refresh, focused }: {
  home: ChatHome; room: Room; message: Post; onThread?: (id: string) => void;
  refresh: () => void; focused: boolean;
}) {
  const { gestures, menu, react, busy } = useMessageActions({home, room, message, onThread, refresh});
  const mine = message.authorId === home.me;
  const time = new Date(message.createdAt);
  const people = (ids: string[]) => ids.map(id => home.people.find(person => person.id === id)?.name ?? 'Former employee').join(', ');
  const receipts = mine && !message.deleted && message.readBy.length > 0;
  const status = receipts ? 'Read by ' + people(message.readBy) : 'Sent';
  return <article data-message-id={message.id} data-seq={message.seq} data-side={mine ? 'outgoing' : 'incoming'}
    className={cn('flex min-w-0 items-start gap-1 px-3 py-1', mine ? 'flex-row-reverse' : 'flex-row',
      focused && 'bg-brand-soft/50')}
    {...(!message.deleted && gestures)}>
    <LayoutStack space="tight" className={cn('message-block', mine ? 'items-end' : 'items-start')}>
      <LayoutRow space="tight" className={cn('max-w-full px-1', mine && 'justify-end')}>
        {!mine && <span className="mr-1 text-small font-semibold [overflow-wrap:anywhere]">{message.author}</span>}
        {message.pinned && <span role="img" aria-label="Pinned" title="Pinned"><Pin className="size-icon text-brand-ink" /></span>}
        {message.saved && <span role="img" aria-label="Saved" title="Saved"><Bookmark className="size-icon text-brand-ink" /></span>}
        <time className="text-label text-ink-muted" title={time.toLocaleString()} dateTime={message.createdAt}>{clock.format(time)}</time>
        {mine && !message.deleted && (receipts ? <Popover>
          <PopoverTrigger asChild>
            <Button size="inline" variant="link" aria-label={status} title={status}>
              <CheckCheck />Read{message.readBy.length > 1 ? ' · ' + message.readBy.length : ''}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" inset="form" aria-label="Read by">
            <div className="max-h-56 overflow-y-auto text-small [overflow-wrap:anywhere]">
              <p className="font-semibold">Read by</p>
              {message.readBy.map(id => <p key={id}>{people([id])}</p>)}
            </div>
          </PopoverContent>
        </Popover> : <span role="img" className="text-ink-muted" aria-label="Sent" title="Sent"><Check className="size-icon" /></span>)}
      </LayoutRow>
      {message.deleted ? <p className="text-small italic text-ink-muted">Message deleted</p> : <>
        {!!message.text && <div data-message-body className={cn('max-w-full rounded-surface px-3 py-1.5 text-ink',
          mine ? 'rounded-tr-sm bg-brand-soft' : 'rounded-tl-sm bg-surface-sunk',
          focused && 'ring-1 ring-brand')}>
          <MessageText post={message} people={home.people} />
        </div>}
        {message.files.length > 0 && <div className="message-attachments"><MessageFiles files={message.files} /></div>}
        {Object.keys(message.reactions).length > 0 && <LayoutRow space="tight">
          {Object.entries(message.reactions).map(([emoji, ids]) => {
            const selected = ids.includes(home.me);
            return <Button key={emoji} variant={selected ? 'secondary' : 'outline'} size="sm" inset="compact"
              disabled={busy || room.archived} aria-pressed={selected} title={people(ids)}
              aria-label={emoji + ' reaction from ' + people(ids)} onClick={() => react(emoji)}>
              <span>{emoji}</span>{ids.length}
            </Button>;
          })}
        </LayoutRow>}
      </>}
      {onThread && (message.parentId || message.replies > 0) && <div>
        <Button variant="link" size="inline" onClick={() => onThread(message.parentId ?? message.id)}>
          <MessageSquareReply />
          {message.parentId ? 'View thread' : message.replies === 1 ? '1 reply' : message.replies + ' replies'}
        </Button>
      </div>}
    </LayoutStack>
    {!message.deleted && <div className="mt-4 shrink-0">{menu}</div>}
  </article>;
}

type Cursor = Pick<SearchInput, 'around' | 'before' | 'after'>;
type Position = 'start' | 'end' | 'unread' | 'target';
const pageSize = 50;

// A fresh scroll container for each destination. Previous private content must
// never appear while the next room, account, thread or search hit is loading.
export function Timeline(props: TimelineProps) {
  const { home, room, parentId, focusId } = props;
  return <ConversationPage key={[home.me, room.id, parentId, focusId].join('/')} {...props} />;
}

function ConversationPage({ home, room, parentId, focusId, onThread, onRead, revision }: TimelineProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [unreadAfter] = useState(room.unread && !parentId && !focusId ? room.lastRead : null);
  const [cursor, setCursor] = useState<Cursor>(() => {
    if (focusId) return {around: focusId};
    return unreadAfter !== null ? {after: unreadAfter} : {};
  });
  const [rows, setRows] = useState<Post[]>();
  const [oldest, setOldest] = useState<number>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [version, update] = useState(0);
  const [away, setAway] = useState(false);
  const previousRevision = useRef(revision);
  const position = useRef<Position | null>(focusId ? 'target' : unreadAfter === null ? 'end' : 'unread');
  const follow = useRef(true);
  const refresh = () => update(v => v + 1);
  const changePage = (next: Cursor, align: Position) => {
    position.current = align;
    setLoading(true);
    setCursor(next);
  };
  const anchor = useRef(focusId);
  const atLatest = cursor.after === undefined && !cursor.before && !cursor.around;
  useEffect(() => {
    if (previousRevision.current !== revision) {
      previousRevision.current = revision;
      changePage({}, 'end');
    }
  }, [revision]);

  useEffect(() => {
    let stopped = false;
    let pending = false;
    async function load() {
      if (pending || document.hidden) return;
      pending = true;
      let redirected = false;
      try {
        const next = await search({roomId: room.id, parentId, ...cursor});
        if (stopped) return;
        const page = parentId ? next.filter(m => m.id !== parentId) : next;
        if (!page.length && cursor.before) {
          // Exactly 50 messages remained on the previous page. Re-open that
          // page from its first row and suppress the exhausted paging action.
          setRows([]);
          setOldest(cursor.before);
          redirected = true;
          changePage({after: cursor.before - 1}, 'start');
          return;
        }
        if (cursor.after !== undefined && page.length < pageSize) {
          // Return to live updates with the start of this window still in view.
          if (position.current === 'start' && page[0]) {
            anchor.current = page[0].id;
            position.current = 'target';
          }
          redirected = true;
          setCursor({});
          return;
        }
        setRows(next);
        setError('');
      } catch (e) {
        if (stopped) return;
        if (e instanceof ApiError && [401, 403, 404].includes(e.status)) setRows([]);
        setError(e instanceof Error ? e.message : 'Messages are unavailable. Try again.');
      } finally {
        pending = false;
        if (!stopped && !redirected) setLoading(false);
      }
    }
    void load();
    const interval = window.setInterval(load, 2000);
    document.addEventListener('visibilitychange', load);
    window.addEventListener('online', load);
    return () => {
      stopped = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', load);
      window.removeEventListener('online', load);
    };
  }, [room.id, parentId, cursor, version]);

  const unread = unreadAfter === null ? undefined : rows?.find(m => m.seq > unreadAfter && m.authorId !== home.me && !m.deleted);
  const reportRead = useRef(onRead);
  reportRead.current = onRead;
  const measure = useCallback(() => {
    const node = scroller.current;
    if (!node || !node.clientHeight || document.hidden) return;
    const nearEnd = node.scrollHeight - node.scrollTop - node.clientHeight < 40;
    follow.current = nearEnd;
    setAway(!nearEnd);
    // Opening a thread or a search hit must not mark intervening messages read.
    if (parentId || cursor.around || loading || !rows?.length) return;
    const rect = node.getBoundingClientRect();
    const messages = node.querySelectorAll<HTMLElement>('[data-seq]');
    let latest = room.lastRead;
    for (const row of messages) {
      const box = row.getBoundingClientRect();
      if (box.top < rect.bottom && box.bottom > rect.top && box.bottom <= rect.bottom + 1) {
        latest = Math.max(latest, Number(row.dataset.seq));
      }
    }
    if (latest > room.lastRead) reportRead.current(latest);
  }, [rows, loading, parentId, cursor.around, room.lastRead]);

  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node || loading || !rows?.length) return;
    const align = position.current;
    if (align === 'start') node.scrollTop = 0;
    else if (align === 'target' || align === 'unread') {
      const id = align === 'unread' ? unread?.id : anchor.current;
      const target = id && node.querySelector<HTMLElement>('[data-message-id="' + CSS.escape(id) + '"]');
      if (target) {
        const offset = target.getBoundingClientRect().top - node.getBoundingClientRect().top;
        node.scrollTop += offset - (align === 'unread' ? 32 : node.clientHeight / 3);
      } else node.scrollTop = node.scrollHeight;
    } else if (align === 'end' || follow.current) node.scrollTop = node.scrollHeight;
    position.current = null;
    measure();
  }, [rows, loading, unread?.id, measure]);
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const resize = new ResizeObserver(() => {
      if (follow.current && !position.current) node.scrollTop = node.scrollHeight;
      measure();
    });
    resize.observe(node);
    return () => resize.disconnect();
  }, [measure]);

  const page = parentId ? rows?.filter(row => row.id !== parentId) : rows;
  const first = page?.[0];
  const last = page?.at(-1);
  const hasNewer = last && (parentId || last.createdAt !== room.latest);
  const previous = first && oldest !== first.seq && ((cursor.after ?? 0) > 0 || (cursor.after === undefined && page.length >= pageSize));
  return <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
    {error && <LayoutRow role="alert" className="justify-center px-4 py-2 text-small text-danger">
      {error}
      <Button size="inline" variant="link" onClick={refresh}>Retry</Button>
    </LayoutRow>}
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-2"
      tabIndex={0} role="region" aria-label={parentId ? 'Thread messages' : 'Conversation messages'}
      onScroll={measure} data-testid="message-timeline">
      {loading && !rows && <p role="status" className="px-4 text-small text-ink-muted">Loading messages…</p>}
      {!loading && !rows?.length && !error && <EmptyState density="compact" icon={MessageCircle}
        title={cursor.around || parentId ? 'Message unavailable' : room.canPost ? 'Start the conversation' : 'No messages yet'}
        description={cursor.around || parentId ? 'This message may have been removed.' : room.canPost ? 'Send the first message below.' : undefined} />}
      {previous && <div className="flex justify-center">
        <Button size="sm" variant="ghost" disabled={loading} onClick={() => changePage({before: first.seq}, 'end')}>
          <ChevronUp />Earlier messages
        </Button>
      </div>}
      {rows?.map((message, i) => {
        const current = new Date(message.createdAt);
        const showDate = !i || current.toDateString() !== new Date(rows[i - 1].createdAt).toDateString();
        return <div key={message.id}>
          {showDate && <Divider label={dayLabel(current)} />}
          {unread?.id === message.id && <Divider label="New messages" unread />}
          <MessageRow home={home} room={room} message={message} focused={message.id === cursor.around}
            onThread={parentId ? undefined : onThread} refresh={refresh} />
        </div>;
      })}
    </div>
    {!atLatest ? <LayoutRow className="justify-center border-t border-line px-4 py-1">
      {hasNewer && <Button variant="link" size="inline" disabled={loading}
        onClick={() => changePage({after: last.seq}, 'start')}>Newer messages</Button>}
      <Button variant="secondary" size="sm" disabled={loading} onClick={() => changePage({}, 'end')}>{hasNewer ? 'Latest' : 'Back to conversation'}<ArrowDown /></Button>
    </LayoutRow> : away && <div className="absolute bottom-2 right-4">
      <Button size="sm" variant="secondary" onClick={() => {
        const node = scroller.current;
        if (node) node.scrollTop = node.scrollHeight;
      }}><ArrowDown />Latest</Button>
    </div>}
  </div>;
}
