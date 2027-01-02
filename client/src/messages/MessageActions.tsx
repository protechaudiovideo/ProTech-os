import { useEffect, useId, useRef, useState } from 'react';
import { Bookmark, BookmarkMinus, Copy, Ellipsis, Forward, Link2, MessageSquareReply, Pin, PinOff, SmilePlus, Trash2 } from 'lucide-react';
import type { ChatAction, ChatHome, Post, Room } from '@shared/messages';
import { EditIcon } from '@/components/ds/edit-icon';
import { Button } from '@/components/ui/button';
import { ChoiceField } from '@/components/ui/choice-field';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { LayoutRow } from '@/components/ui/layout-stack';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/hooks/use-toast';
import { act } from './api';

const reactions = ['👍', '❤️', '😂', '✅', '👀', '❓'];
type DialogMode = 'edit' | 'delete' | 'forward' | 'emoji';
interface Props {
  home: ChatHome;
  room: Room;
  message: Post;
  onThread?: (id: string) => void;
  refresh: () => void;
}

function MessageConfirmation({ home, message, mode, onClose, refresh }: Pick<Props, 'home' | 'message' | 'refresh'> & {
  mode: DialogMode; onClose: () => void;
}) {
  const [original] = useState(message.text);
  const [text, setText] = useState(original);
  const [destination, setDestination] = useState('');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [emoji, setEmoji] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const field = useId();
  const options = home.rooms.filter(r => r.id !== message.roomId && r.canPost && !r.archived);
  const target = options.find(r => r.id === destination);
  const confirm = { edit: 'Save changes', delete: 'Delete message', forward: 'Forward', emoji: 'React' }[mode];
  const changed = mode !== 'emoji' && original !== message.text;
  const disabled = changed || pending || (mode === 'forward' && !target) || (mode === 'emoji' && !emoji.trim())
    || (mode === 'edit' && (!text.trim() || text === message.text));

  async function submit() {
    if (disabled) return;
    setPending(true);
    setError('');
    try {
      switch (mode) {
        case 'delete': await act({action: 'delete', id: message.id}, home.me); break;
        case 'edit': await act({action: 'edit', id: message.id, text}, home.me); break;
        case 'emoji': await act({action: 'react', id: message.id, emoji: emoji.trim()}, home.me); break;
        case 'forward':
          await act({action: 'send', post: {roomId: destination, text: original, forwardId: message.id, requestId}}, home.me);
          toast({title: 'Message forwarded', description: target?.name});
          break;
      }
      refresh();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Try again.');
      setPending(false);
    }
  }
  return <Dialog open onOpenChange={open => { if (!open && !pending) onClose(); }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{{edit: 'Edit message', delete: 'Delete message?', forward: 'Forward message', emoji: 'Add a reaction'}[mode]}</DialogTitle>
        <DialogDescription>{{
          edit: 'New mentions won’t send a notification.',
          delete: 'This leaves a deleted message marker for everyone. You can’t undo this.',
          forward: 'Everyone in the destination can see the message and its attachments.',
          emoji: 'Choose a reaction or use your emoji keyboard.',
        }[mode]}</DialogDescription>
      </DialogHeader>
      {(mode === 'delete' || mode === 'forward') &&
        <blockquote className="max-h-36 min-w-0 overflow-auto whitespace-pre-wrap border-l-2 border-line pl-3 text-body [overflow-wrap:anywhere]">
          {message.text}{message.files.length > 0 && <p className="text-small text-ink-muted">{message.files.map(f => f.name).join(', ')}</p>}
        </blockquote>}
      {mode === 'edit' && <FieldStack>
        <label htmlFor={field}>Message</label>
        <Textarea id={field} value={text} maxLength={8000} rows={4} disabled={pending} onChange={e => setText(e.target.value)} />
      </FieldStack>}
      {mode === 'forward' && <FieldStack>
        <label htmlFor={field}>Conversation</label>
        <ChoiceField id={field} value={destination} disabled={pending} onChange={e => {
          setDestination(e.target.value);
          setRequestId(crypto.randomUUID());
        }}>
          <option value="">{options.length ? 'Choose a conversation' : 'No other conversations available'}</option>
          {options.map(r => <option key={r.id} value={r.id}>{r.kind === 'channel' || r.kind === 'project' ? '# ' : ''}{r.name}{r.private && r.kind !== 'direct' ? ' (private)' : ''}</option>)}
        </ChoiceField>
        {target && !target.private && <p>All staff can see this channel.</p>}
      </FieldStack>}
      {mode === 'emoji' && <>
        <LayoutRow space="tight">
          {[...reactions, '🎉', '🙌', '👏', '🔥', '🤔', '🙏'].map(item =>
            <Button key={item} variant={emoji === item ? 'secondary' : 'ghost'} size="sm" iconOnly="always"
              aria-pressed={emoji === item} onClick={() => setEmoji(item)}>{item}</Button>)}
        </LayoutRow>
        <FieldStack>
          <label htmlFor={field}>Emoji</label>
          <Input id={field} value={emoji} maxLength={32} disabled={pending} onChange={e => setEmoji(e.target.value)} />
        </FieldStack>
      </>}
      {changed && <p role="alert" className="text-small text-danger">This message changed. Close and review it again.</p>}
      {error && <p role="alert" className="text-small text-danger">{error}</p>}
      <DialogFooter layout="compact">
        <Button variant="outline" disabled={pending} onClick={onClose}>Cancel</Button>
        <Button variant={mode === 'delete' ? 'destructive' : 'default'} onClick={submit} disabled={disabled}>
          {pending ? 'Working…' : confirm}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

async function copy(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast({title: 'Copied to clipboard'});
  } catch {
    toast({title: 'Couldn’t copy. Allow clipboard access and try again.', variant: 'destructive'});
  }
}

export function useMessageActions({ home, room, message, onThread, refresh }: Props) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<DialogMode | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const start = useRef({ x: 0, y: 0 });
  const cancel = () => window.clearTimeout(timer.current);
  useEffect(() => cancel, []);
  const mine = message.authorId === home.me;
  const canDelete = !room.archived && (mine || (!room.private && room.canManage));
  const { id, pinned, saved } = message;
  const link = new URL('/messages', window.location.origin);
  link.searchParams.set('room', room.id);
  link.searchParams.set('post', id);
  async function run(action: ChatAction) {
    if (busy) return;
    setBusy(true);
    try {
      await act(action, home.me);
      refresh();
    } catch (e) {
      toast({title: e instanceof Error ? e.message : 'Change failed. Please try again.', variant: 'destructive'});
    } finally { setBusy(false); }
  }
  const react = (emoji: string) => run({ action: 'react', id, emoji });
  const allowLongPress = (target: EventTarget) =>
    target instanceof Element && !target.closest('a,button,audio,[role=menu],[role=dialog]');
  const gestures = {
    onPointerDown(event: React.PointerEvent) {
      cancel();
      if (event.pointerType === 'mouse' || !event.isPrimary || !allowLongPress(event.target)) return;
      start.current = {x: event.clientX, y: event.clientY};
      timer.current = window.setTimeout(() => setOpen(true), 500);
    },
    onPointerMove(event: React.PointerEvent) {
      if (Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 10) cancel();
    },
    onPointerUp: cancel,
    onPointerLeave: cancel,
    onPointerCancel: cancel,
    onContextMenu(event: React.MouseEvent) {
      if (!allowLongPress(event.target) || !window.getSelection()?.isCollapsed) return;
      event.preventDefault();
      setOpen(true);
    },
  };

  const menu = <>
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" tone="muted" size="sm" iconOnly="always" aria-label={'Message actions for ' + message.author}
          title="Message actions" disabled={busy}><Ellipsis /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={event => { if (mode) event.preventDefault(); }}>
        {mine && message.readBy.length > 0 && <DropdownMenuLabel className="max-w-64 whitespace-normal [overflow-wrap:anywhere]">
          Read by {message.readBy.map(id => home.people.find(p => p.id === id)?.name ?? 'Former employee').join(', ')}
        </DropdownMenuLabel>}
        {!room.archived && <>
          <div className="flex items-center">
            {reactions.map(emoji =>
              <DropdownMenuItem key={emoji} aria-label={'React with ' + emoji} onSelect={() => react(emoji)}>
                <span className="text-heading">{emoji}</span>
              </DropdownMenuItem>)}
            <DropdownMenuItem aria-label="More reactions" onSelect={() => setMode('emoji')}><SmilePlus /></DropdownMenuItem>
          </div>
          <DropdownMenuSeparator />
        </>}
        {onThread && room.canPost && <DropdownMenuItem onSelect={() => onThread(message.parentId ?? id)}><MessageSquareReply />Reply in thread</DropdownMenuItem>}
        <DropdownMenuItem onSelect={() => run({action: 'save', id})}>
          {saved ? <BookmarkMinus /> : <Bookmark />}{saved ? 'Remove from saved' : 'Save for later'}
        </DropdownMenuItem>
        {room.canPost && <DropdownMenuItem onSelect={() => run({action: 'pin', id})}>
          {pinned ? <PinOff /> : <Pin />}{pinned ? 'Unpin message' : 'Pin message'}
        </DropdownMenuItem>}
        <DropdownMenuItem onSelect={() => setMode('forward')}><Forward />Forward</DropdownMenuItem>
        {message.text && <DropdownMenuItem onSelect={() => copy(message.text)}><Copy />Copy text</DropdownMenuItem>}
        <DropdownMenuItem onSelect={() => copy(link.href)}><Link2 />Copy link</DropdownMenuItem>
        {canDelete && <DropdownMenuSeparator />}
        {mine && room.canPost && <DropdownMenuItem onSelect={() => setMode('edit')}><EditIcon />Edit message</DropdownMenuItem>}
        {canDelete && <DropdownMenuItem tone="destructive" onSelect={() => setMode('delete')}><Trash2 />Delete message</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
    {mode && <MessageConfirmation mode={mode} home={home} message={message} onClose={() => setMode(null)} refresh={refresh} />}
  </>;
  return { gestures, menu, react, busy };
}
