import { useEffect, useId, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { LockKeyhole, Paperclip } from 'lucide-react';
import type { ChatHome, SearchInput } from '@shared/messages';
import { EmptyState } from '@/components/ds/empty-state';
import { Button } from '@/components/ui/button';
import { ChoiceField } from '@/components/ui/choice-field';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { search } from './api';

const kinds = {
  mentions: 'Mentions', unread: 'Unread messages', threads: 'My threads', saved: 'Saved messages',
  pins: 'Pinned messages', photos: 'Photos', files: 'Files',
};

export function FilterDialog({ home, value, onClose, apply }: {
  home: ChatHome; value: SearchInput; onClose: () => void; apply: (next: SearchInput) => void;
}) {
  const [draft, setDraft] = useState(value);
  const id = useId();
  const invalid = draft.from && draft.to && draft.from > draft.to;
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Filter messages</DialogTitle>
        <DialogDescription>Search a conversation, sender or date range. Dates use Eastern time.</DialogDescription>
      </DialogHeader>
      <form onSubmit={event => { event.preventDefault(); if (!invalid) { apply(draft); onClose(); } }}>
        <LayoutStack>
          <FieldStack>
            <Label htmlFor={id + 'room'}>Conversation</Label>
            <ChoiceField id={id + 'room'} value={draft.roomId ?? ''} onChange={e => setDraft({ ...draft, roomId: e.target.value || undefined })}>
              <option value="">All conversations</option>
              {home.rooms.map(room => <option key={room.id} value={room.id}>{room.name}{room.archived && ' (archived)'}</option>)}
            </ChoiceField>
          </FieldStack>
          <FieldStack>
            <Label htmlFor={id + 'author'}>Sent by</Label>
            <ChoiceField id={id + 'author'} value={draft.authorId ?? ''} onChange={e => setDraft({ ...draft, authorId: e.target.value || undefined })}>
              <option value="">Everyone</option>
              {home.people.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
            </ChoiceField>
          </FieldStack>
          <FieldStack>
            <Label htmlFor={id + 'type'}>Show</Label>
            <ChoiceField id={id + 'type'} value={draft.filter ?? ''}
              onChange={e => setDraft({ ...draft, filter: (e.target.value || undefined) as SearchInput['filter'] })}>
              <option value="">All messages</option>
              {Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </ChoiceField>
          </FieldStack>
          <div className="grid grid-cols-2 gap-2">
            {(['from', 'to'] as const).map(key => <FieldStack key={key}>
              <Label htmlFor={id + key}>{key === 'from' ? 'From' : 'Through'}</Label>
              <Input type="date" id={id + key} value={draft[key] ?? ''} onChange={e => setDraft({ ...draft, [key]: e.target.value || undefined })} />
            </FieldStack>)}
          </div>
          {invalid && <p role="alert" className="text-small text-danger">The end date must be on or after the start date.</p>}
          <DialogFooter layout="compact">
            <Button type="button" variant="ghost" onClick={() => setDraft({})}>Reset</Button>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!!invalid}>Apply filters</Button>
          </DialogFooter>
        </LayoutStack>
      </form>
    </DialogContent>
  </Dialog>;
}

const dateLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function SearchResults({ home, input, onSelect, clear }: {
  home: ChatHome; input: SearchInput; onSelect: (roomId: string, postId?: string) => void; clear: () => void;
}) {
  const [term, setTerm] = useState<string>();
  useEffect(() => {
    const timeout = setTimeout(() => setTerm(input.q), 250);
    return () => clearTimeout(timeout);
  }, [input.q]);
  const waiting = term !== input.q;
  const rooms = new Map(home.rooms.map(room => [room.id, room]));
  const results = useInfiniteQuery({
    queryKey: ['messages', 'search', home.me, input],
    enabled: !waiting,
    gcTime: 0,
    staleTime: 0,
    initialPageParam: undefined as number | undefined,
    queryFn: async ({ pageParam }) => {
      const page = await search({ ...input, before: pageParam });
      // Conversation-only requests return the timeline in reading order.
      return page.sort((a, b) => b.seq - a.seq);
    },
    refetchInterval: query => (query.state.data?.pages.length ?? 0) > 1 ? false : 5_000,
    getNextPageParam: page => page.length === 50 ? page.at(-1)?.seq : undefined,
  });
  const posts = results.data?.pages.flat().filter(p => !p.deleted && rooms.has(p.roomId)) ?? [];
  const { q, ...filters } = input;
  const matches = q && !Object.values(filters).some(Boolean) ? home.rooms.filter(room =>
    room.name.toLowerCase().includes(q.toLowerCase().replace(/^#/, ''))) : [];
  const empty = !waiting && !results.isPending && !results.isError && !posts.length && !results.hasNextPage && !matches.length;
  const summary = [
    input.filter && kinds[input.filter],
    input.roomId && rooms.get(input.roomId)?.name,
    input.authorId && home.people.find(person => person.id === input.authorId)?.name,
    input.from && 'From ' + input.from, input.to && 'Through ' + input.to,
  ].filter(Boolean).join(' · ');
  return <div>
    <LayoutRow wrap={false} className="px-2 py-2">
      <h2 className="min-w-0 flex-1 text-small font-medium [overflow-wrap:anywhere]">{summary || 'Search results'}</h2>
      {!empty && <Button variant="link" size="inline" onClick={clear}>Clear</Button>}
    </LayoutRow>
    {matches.length > 0 && <section className="border-b border-line pb-1">
      <h3 className="px-2 text-label text-ink-muted">Conversations</h3>
      {matches.map(room => <Button key={room.id} surface="index-row" onClick={() => onSelect(room.id)}>
        {room.private && <LockKeyhole aria-label="Private" className="size-icon shrink-0" />}
        <span className="truncate">{room.name}</span>
        {room.archived && <span className="shrink-0 text-label text-ink-muted">Archived</span>}
      </Button>)}
    </section>}
    {waiting || results.isPending ? <p className="p-2 text-small text-ink-muted" role="status">Searching…</p>
      : results.isError ? <EmptyState density="compact" title="Could not load messages" description={results.error.message}
        action={<Button size="sm" variant="secondary" onClick={() => void results.refetch()}>Try again</Button>} />
      : <>
        {empty && <EmptyState density="compact"
          title={q || !input.filter ? 'No matching messages' : 'No messages here yet'} onClearFilter={clear} />}
        {posts.map(post => <Button key={post.id} surface="index-row" data-testid="messages-search-result" onClick={() => onSelect(post.roomId, post.id)}>
          <span className="min-w-0 flex-1 py-1">
            <span className="flex items-baseline gap-1">
              <span className="min-w-0 flex-1 truncate text-row">{post.author}</span>
              <time className="shrink-0 text-label text-ink-muted" dateTime={post.createdAt}>{dateLabel.format(new Date(post.createdAt))}</time>
            </span>
            <span className="block truncate text-small text-ink-muted">{rooms.get(post.roomId)?.name}{rooms.get(post.roomId)?.archived && ' · Archived'}</span>
            {post.text && <span className="line-clamp-3 font-normal [overflow-wrap:anywhere]">{post.text}</span>}
            {post.files.length > 0 && <span className="block truncate text-small text-ink-muted">
              <Paperclip className="inline size-icon" aria-label="Attachments" /> {post.files.map(f => f.name).join(', ')}
            </span>}
          </span>
        </Button>)}
        {results.hasNextPage && <Button size="sm" variant="secondary" className="w-full" disabled={results.isFetching}
          onClick={() => void results.fetchNextPage()}>{results.isFetchingNextPage ? 'Loading…' : 'Earlier messages'}</Button>}
      </>}
  </div>;
}
