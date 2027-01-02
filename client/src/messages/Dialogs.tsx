import { useEffect, useId, useState, type ReactNode } from 'react';
import type { ChatAction, ChatHome, ChatPrefs, Room } from '@shared/messages';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ChoiceField } from '@/components/ui/choice-field';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SearchField } from '@/components/ui/search-field';
import { Segmented } from '@/components/ds/segmented';
import { act } from './api';

type Props = { home: ChatHome; onClose: () => void; onRefresh: () => void };

// Keep the draft and surface the server's reason if the room or its permissions changed.
function ConversationForm({ me, onClose, onRefresh, title, description, children, action, onSuccess, submit,
  problem, destructive }: Omit<Props, 'home'> & {
  me: string; title: string; description: string; children: ReactNode; action: ChatAction; submit: string;
  onSuccess?: (id: string) => void; problem?: string; destructive?: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => setError(''), [action.action]);
  return <Dialog open onOpenChange={open => { if (!open && !saving) onClose(); }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle className="[overflow-wrap:anywhere]">{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <form onSubmit={async event => {
        event.preventDefault();
        if (saving || problem) return;
        setSaving(true);
        setError('');
        try {
          const { id } = await act(action, me);
          onRefresh();
          onSuccess?.(id);
          onClose();
        } catch (err) {
          setSaving(false);
          setError(err instanceof Error ? err.message : 'Could not save changes. Try again.');
        }
      }} onChange={() => setError('')}>
        <LayoutStack>
          <fieldset className="min-w-0" disabled={saving}>
            <LayoutStack>{children}</LayoutStack>
          </fieldset>
          {problem && <p className="text-small text-ink-muted">{problem}</p>}
          {error && <p className="text-small text-danger" role="alert">{error}</p>}
          <DialogFooter layout="compact">
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!!problem || saving} variant={destructive ? 'destructive' : 'default'}>
              {saving ? 'Saving…' : submit}
            </Button>
          </DialogFooter>
        </LayoutStack>
      </form>
    </DialogContent>
  </Dialog>;
}

function People({ home, selected, set }: { home: ChatHome; selected: string[]; set: (ids: string[]) => void }) {
  const [query, setQuery] = useState('');
  const people = home.people.filter(p => p.id !== home.me);
  const visible = people.filter(p => p.name.toLowerCase().includes(query.trim().toLowerCase()));
  return <fieldset className="min-w-0">
    <legend className="pb-1 text-control font-medium">People {selected.length > 0 && '(' + selected.length + ')'}</legend>
    {people.length > 8 && <SearchField label="Find a teammate" value={query} onChange={e => setQuery(e.target.value)} />}
    <div className="max-h-52 overflow-y-auto overscroll-contain">
      {visible.map(person => <label key={person.id} className="block cursor-pointer py-1.5">
        <LayoutRow wrap={false}>
          <Checkbox checked={selected.includes(person.id)}
            onCheckedChange={checked => set(checked ? [...selected, person.id] : selected.filter(id => id !== person.id))} />
          <span className="min-w-0 flex-1 text-control [overflow-wrap:anywhere]">{person.name}</span>
          {person.online && <span className="text-small text-ok">Online</span>}
        </LayoutRow>
      </label>)}
      {!visible.length && <p className="py-2 text-small text-ink-muted">{people.length ? 'No matching teammates.' : 'No other teammates yet.'}</p>}
    </div>
  </fieldset>;
}

function ChannelName({ value, change, label }: { value: string; change: (value: string) => void; label: string }) {
  const id = useId();
  return <FieldStack>
    <Label htmlFor={id}>{label}</Label>
    <Input id={id} maxLength={80} value={value} autoComplete="off" onChange={e => change(e.target.value)} />
  </FieldStack>;
}

function Announcement({ checked, set }: { checked: boolean; set: (value: boolean) => void }) {
  return <label className="flex items-center gap-2 text-control">
    <Checkbox checked={checked} onCheckedChange={set} />
    Only managers and administrators can post
  </label>;
}

export function NewConversation({ home, onSelect, ...props }: Props & { onSelect: (roomId: string) => void }) {
  const id = useId();
  const [choice, setChoice] = useState('people');
  const [name, setName] = useState('');
  const [announcement, setAnnouncement] = useState(false);
  const [members, setMembers] = useState<string[]>([]);
  const direct = choice === 'people';
  const channel = choice === 'public' || choice === 'private';
  const kind = direct ? members.length < 2 ? 'direct' : 'group' : channel ? 'channel' : 'project';
  const restricted = choice !== 'public';
  const title = kind === 'direct' ? '' : name.trim();
  const problem = !direct && !title ? 'Enter a name to continue.'
    : restricted && !members.length ? 'Choose at least one teammate.' : undefined;
  return <ConversationForm {...props} me={home.me} title="New conversation" onSuccess={onSelect} problem={problem}
    description={direct ? 'Choose one person for a direct message or several for a group.'
      : restricted ? 'Only you and the people you choose can read this conversation.' : 'Everyone on the team can read this channel.'}
    action={{ action: 'create', name: title, kind, private: restricted, members: restricted ? members : [],
      announcement: channel && announcement }}
    submit={kind === 'direct' ? 'Open conversation' : kind === 'group' ? 'Create group' : 'Create channel'}>
    {home.manager && <FieldStack>
      <Label htmlFor={id}>Conversation type</Label>
      <ChoiceField id={id} value={choice} onChange={e => {
        setChoice(e.target.value); setName(''); setMembers([]); setAnnouncement(false);
      }}>
        <option value="people">Direct or group message</option>
        <option value="public">Public channel</option>
        <option value="private">Private channel</option>
        <option value="project">Project channel</option>
      </ChoiceField>
    </FieldStack>}
    {kind !== 'direct' && <ChannelName value={name} change={setName}
      label={kind === 'group' ? 'Group name (optional)' : kind === 'project' ? 'Project name' : 'Channel name'} />}
    {channel && <Announcement checked={announcement} set={setAnnouncement} />}
    {restricted && <People home={home} selected={members} set={setMembers} />}
  </ConversationForm>;
}

export function RoomDialog({ home, room, ...props }: Props & { room: Room }) {
  const id = useId();
  const [tab, setTab] = useState<'personal' | 'manage'>('personal');
  const [notify, setNotify] = useState(room.notify);
  const [favorite, setFavorite] = useState(room.favorite);
  const [name, setName] = useState(room.name);
  const [announcement, setAnnouncement] = useState(room.announcement);
  const [archive, setArchive] = useState(false);
  const [original] = useState(() => room.members.filter(m => m !== home.me));
  const [members, setMembers] = useState(original);
  const changed = members.length !== original.length || members.some(m => !original.includes(m));
  const managing = room.canManage && tab === 'manage';
  const rosterChanged = room.private && (room.members.length !== original.length + 1 ||
    original.some(id => !room.members.includes(id)));
  const problem = !managing || archive ? undefined : room.archived ? 'Choose Restore channel to allow messages again.'
    : changed && rosterChanged ? 'Someone changed the membership. Reopen settings to review the updated list.'
    : !name.trim() ? 'Enter a name.' : undefined;
  const archiveLabel = room.archived ? 'Restore channel' : 'Archive channel';
  const action: ChatAction = !managing ? { action: 'room', roomId: room.id, favorite, notify }
    : archive ? { action: 'manage', roomId: room.id, archived: !room.archived }
    : { action: 'manage', roomId: room.id, name: name.trim(), ...(room.private && changed ? { members: [...members, home.me] } : {}),
      ...(room.kind === 'channel' ? { announcement } : {}) };
  return <ConversationForm {...props} me={home.me} title={room.name} problem={problem} action={action}
    description={room.archived ? 'Archived conversation' : room.private ? 'Private conversation' : 'Public channel'}
    destructive={managing && archive && !room.archived} submit={managing && archive ? archiveLabel : 'Save changes'}>
    {room.canManage && <Segmented aria-label="Conversation settings" value={tab} onChange={setTab}
      options={[{ value: 'personal', label: 'Preferences' }, { value: 'manage', label: 'Manage' }]} />}
    {managing ? <>
      {!archive && !room.archived && <>
        <ChannelName value={name} change={setName} label="Channel name" />
        {room.kind === 'channel' && <Announcement checked={announcement} set={setAnnouncement} />}
        {room.private && <People home={home} selected={members} set={setMembers} />}
        {room.private && changed && <p className="text-small text-ink-muted">New members can read earlier messages. Removed members lose access.</p>}
      </>}
      <label className="flex items-center gap-2 text-control">
        <Checkbox checked={archive} onCheckedChange={setArchive} />
        {archiveLabel}
      </label>
      {archive && <p className="text-small text-ink-muted">{room.archived ? 'People can post here again.' : 'Keep the history and stop new messages for everyone.'}</p>}
    </> : <>
      <label className="flex items-center gap-2 text-control">
        <Checkbox checked={favorite} onCheckedChange={setFavorite} />Mark as favorite
      </label>
      <FieldStack>
        <Label htmlFor={id}>Notifications</Label>
        <ChoiceField id={id} value={notify} onChange={e => setNotify(e.target.value as Room['notify'])}>
          <option value="default">Use message settings</option>
          <option value="all">All messages</option>
          <option value="mute">Mute conversation</option>
        </ChoiceField>
      </FieldStack>
      {room.private && <div>
        <h3 className="text-control font-medium">Members</h3>
        <p className="text-small text-ink-muted [overflow-wrap:anywhere]">{home.people.filter(p => room.members.includes(p.id)).map(p => p.name).join(', ')}</p>
      </div>}
    </>}
  </ConversationForm>;
}

const notices = [
  ['notifyDM', 'Direct and group messages'], ['notifyMentions', 'Mentions'],
  ['notifyReplies', 'Thread replies'], ['notifyReactions', 'Reactions in the app'],
] as const;
const sharing = [
  ['receipts', 'Direct messages'],
  ['channelReceipts', 'Channels and groups'],
] as const;

export function MessagePreferences({ home, ...props }: Props) {
  const id = useId();
  const [prefs, set] = useState<ChatPrefs>(home.prefs);
  const [quiet, setQuiet] = useState(!!prefs.quietStart);
  const invalid = quiet && (!prefs.quietStart || !prefs.quietEnd || prefs.quietStart === prefs.quietEnd);
  return <ConversationForm {...props} me={home.me} title="Message settings" description="Choose your alerts and who can see read receipts."
    problem={invalid ? 'Choose different start and end times.' : undefined}
    action={{ action: 'prefs', prefs: quiet ? prefs : { ...prefs, quietStart: null, quietEnd: null } }} submit="Save changes">
    {notices.map(([key, label]) => <label key={key} className="flex items-center gap-2 text-control">
      <Checkbox checked={!!prefs[key]} onCheckedChange={value => set({ ...prefs, [key]: value })} />{label}
    </label>)}
    <label className="flex items-center gap-2 text-control">
      <Checkbox checked={quiet} onCheckedChange={setQuiet} />Do not disturb (Eastern time)
    </label>
    {quiet && <div className="grid grid-cols-2 gap-2">
      {(['quietStart', 'quietEnd'] as const).map(key => <FieldStack key={key}>
        <Label htmlFor={id + key}>{key === 'quietStart' ? 'Start' : 'End'}</Label>
        <Input type="time" id={id + key} value={prefs[key] ?? ''} required onChange={e => set({ ...prefs, [key]: e.target.value })} />
      </FieldStack>)}
    </div>}
    <fieldset className="space-y-2 border-t border-line">
      <legend className="pr-2 text-control font-semibold">Share read receipts</legend>
      <p className="text-small text-ink-muted">Only the sender can see that you read a message. You can still see others’ receipts when yours are off.</p>
      {sharing.map(([key, label]) => <label key={key} className="flex items-center gap-2 text-control">
        <Checkbox checked={!!prefs[key]} onCheckedChange={value => set({ ...prefs, [key]: value })} />{label}
      </label>)}
    </fieldset>
    <p className="text-small text-ink-muted">For phone alerts, also enable push in <Button asChild variant="link" size="inline"><a href="/settings/notifications">Notification settings</a></Button>.</p>
  </ConversationForm>;
}
