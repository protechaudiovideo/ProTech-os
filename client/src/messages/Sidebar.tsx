import { useState } from 'react';
import { AtSign, BellOff, Bookmark, Inbox, LockKeyhole, Star, MessagesSquare,
  Settings, SlidersHorizontal, UsersRound } from 'lucide-react';
import type { ChatHome, Room, SearchInput } from '@shared/messages';
import { SearchAddButton } from '@/components/ds/search-dock';
import { EmptyState } from '@/components/ds/empty-state';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { DisclosureButton } from '@/components/ui/disclosure';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { peerRow } from '@/components/ui/peer-row';
import { SearchField } from '@/components/ui/search-field';
import { cn } from '@/lib/utils';
import { MessagePreferences, NewConversation } from './Dialogs';
import { FilterDialog, SearchResults } from './Search';

type Props = {
  home: ChatHome;
  roomId?: string;
  onSelect: (roomId: string, postId?: string) => void;
  onRefresh: () => void;
};

const sections = { channel: 'Team', project: 'Projects', direct: 'Direct Messages' };
type Section = keyof typeof sections;
const teamOrder = ['General', 'Announcements', 'Weekly Meeting', 'App Ideas'];
const section = (room: Room): Section => room.kind === 'group' ? 'direct' : room.kind;

function compareRooms(a: Room, b: Room) {
  // Team has stable positions, even while new messages arrive.
  if (a.kind === 'channel' && b.kind === 'channel') {
    const order = (r: Room) => r.private || !teamOrder.includes(r.name) ? teamOrder.length : teamOrder.indexOf(r.name);
    return order(a) - order(b) || a.name.localeCompare(b.name);
  }
  return Number(b.favorite) - Number(a.favorite);
}

const shortcuts = [
  ['unread', 'Unread', Inbox],
  ['mentions', 'Mentions', AtSign],
  ['threads', 'Threads', MessagesSquare],
  ['saved', 'Saved', Bookmark],
] as const;

function ConversationMark({ home, room }: { home: ChatHome; room: Room }) {
  if (room.kind === 'direct') {
    const other = home.people.find(p => p.id !== home.me && room.members.includes(p.id));
    const initials = room.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
    return <span className="relative grid size-6 shrink-0 place-items-center rounded-full bg-surface-sunk text-label text-ink-muted">
      <span aria-hidden>{initials}</span>
      <span title={other?.online ? 'Online' : 'Offline'} className={cn('absolute bottom-0 right-0 size-2 rounded-full ring-1 ring-surface',
        other?.online ? 'bg-ok' : 'bg-ink-muted')}>
        <span className="sr-only">{other?.online ? 'Online' : 'Offline'}</span>
      </span>
    </span>;
  }
  if (!room.private) return null;
  const Icon = room.kind === 'group' ? UsersRound : LockKeyhole;
  return <span className="grid size-6 shrink-0 place-items-center text-ink-muted">
    <Icon className="size-icon" aria-hidden />
    <span className="sr-only">Private</span>
  </span>;
}

function RoomSection({ home, roomId, onSelect, rooms, group }: Omit<Props, 'onRefresh'> & { rooms: Room[]; group: Section }) {
  const [expanded, setExpanded] = useState(true);
  const unread = rooms.reduce((count, room) => count + room.unread, 0);
  return <section aria-label={sections[group]} className="border-b border-line py-1 last:border-0">
    <LayoutRow className="px-2" wrap={false}>
      <DisclosureButton className="min-h-control-compact flex-1 text-small text-ink-muted" expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{sections[group]}</DisclosureButton>
      {!expanded && (unread ? <Badge>{unread} unread</Badge>
        : <span className="text-label tabular-nums text-ink-muted">{rooms.length}</span>)}
    </LayoutRow>
    {expanded && !rooms.length && <p className="px-2 pb-2 text-small text-ink-muted">
      {group === 'project' ? 'No project conversations yet' : group === 'direct' ? 'No direct messages yet' : 'No team channels yet'}
    </p>}
    {expanded && rooms.map(room => <Button key={room.id} surface="index-row" aria-pressed={roomId === room.id}
      data-testid={'messages-room-' + room.id} title={room.name} onClick={() => onSelect(room.id)}>
      <ConversationMark home={home} room={room} />
      <span className="min-w-0 flex-1">
        <span className={cn('block truncate text-control', room.unread > 0 && 'font-semibold')}>{room.name}</span>
        {room.preview && <span className="block truncate text-small font-normal text-ink-muted">{room.preview}</span>}
      </span>
      {room.favorite && <Star aria-label="Favorite" className="size-icon shrink-0 fill-current text-brand-ink" />}
      {room.notify === 'mute' && <BellOff className="size-icon shrink-0 text-ink-muted" aria-label="Muted" />}
      {room.unread > 0 && <Badge variant={room.notify === 'mute' ? 'secondary' : 'default'} aria-label={room.unread + ' unread'}>
        {room.mentions > 0 && <AtSign aria-label="Mentioned" />}{room.unread}
      </Badge>}
    </Button>)}
  </section>;
}

export function Sidebar({ home, roomId, onSelect, onRefresh }: Props) {
  const [modal, setModal] = useState<'new' | 'prefs' | 'filter'>();
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<SearchInput>({});
  const filtered = Object.values(filters).some(Boolean);
  const searching = !!query.trim() || filtered;
  const close = () => setModal(undefined);
  const clear = () => { setQuery(''); setFilters({}); };
  const groups = (Object.keys(sections) as Section[]).map(group => ({ group, rooms: home.rooms.filter(r => !r.archived && section(r) === group).sort(compareRooms) }));
  return <nav aria-label="Conversations" className="flex h-full min-h-0 min-w-0 flex-col text-ink">
    <LayoutStack space="related" className="shrink-0 border-b border-line px-4 py-2">
      <LayoutRow wrap={false}>
        <h1 className="min-w-0 flex-1 text-title">Messages</h1>
        <Button variant="ghost" size="sm" iconOnly="always" title="Message settings" aria-label="Message settings"
          onClick={() => setModal('prefs')}><Settings /></Button>
        <SearchAddButton label="New conversation" onClick={() => setModal('new')} />
      </LayoutRow>
      <LayoutRow wrap={false} space="tight">
        <SearchField className="flex-1" label="Search messages" maxLength={200} value={query}
          onChange={e => setQuery(e.target.value)} onKeyDown={e => {
            if (e.key === 'Escape' && searching) { e.preventDefault(); e.stopPropagation(); clear(); }
          }} />
        <Button size="icon" variant={filtered ? 'secondary' : 'ghost'} aria-label="Filter messages" title="Filter messages"
          onClick={() => setModal('filter')}><SlidersHorizontal /></Button>
      </LayoutRow>
      <div className={peerRow('fill')}>
        {shortcuts.map(([filter, label, Icon]) => <Button key={filter} surface="caption"
          aria-pressed={filters.filter === filter} onClick={() => setFilters({ ...filters,
            filter: filters.filter === filter ? undefined : filter })}>
          <Icon aria-hidden />{label}
        </Button>)}
      </div>
    </LayoutStack>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-4">
      {searching ? <SearchResults home={home} input={{ ...filters, q: query.trim() || undefined }} onSelect={onSelect} clear={clear} />
        : home.rooms.length ? groups.map(({ group, rooms }) =>
          <RoomSection key={group} group={group} rooms={rooms} home={home} roomId={roomId} onSelect={onSelect} />)
        : <EmptyState density="compact" title="No conversations yet" description="Use + to start a conversation with a teammate." />}
    </div>
    {modal === 'new' && <NewConversation home={home} onRefresh={onRefresh} onClose={close}
      onSelect={id => { clear(); onSelect(id); }} />}
    {modal === 'prefs' && <MessagePreferences home={home} onRefresh={onRefresh} onClose={close} />}
    {modal === 'filter' && <FilterDialog home={home} value={filters} apply={setFilters} onClose={close} />}
  </nav>;
}
