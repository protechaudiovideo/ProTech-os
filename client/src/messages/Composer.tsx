import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowUp, AtSign, Bold, Camera, Code, FileText, ImagePlus, Italic, Mic,
  Paperclip, Plus, Smile, Square, Strikethrough, Type, X,
} from 'lucide-react';
import type { ChatHome, ChatPerson, Room } from '@shared/messages';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Progress } from '@/components/ui/progress';
import { SuggestionMenu, SuggestionOption } from '@/components/ui/suggestion-menu';
import { Textarea } from '@/components/ui/textarea';
import { ApiError } from '@/lib/api';
import { act } from './api';
import { ACCEPT_MESSAGE_FILE, MAX_MESSAGE_BYTES, cancelMessageFile, uploadMessageFile } from './upload';

type Props = { home: ChatHome; room: Room; parentId?: string; onSent: (id: string) => void };
type Attachment = { key: string; name: string; source?: File; uploaded?: string };
type Draft = { text: string; mentions: string[]; files: Attachment[]; requestId?: string };
const empty = (): Draft => ({ text: '', mentions: [], files: [] });
const prefix = 'pt-chat-draft:';
const drafts = new Map<string, Draft>();
const maxFiles = 12;
const maxText = 8000;

// Keep private source files in the current tab's memory only. A refresh retains
// the text and staged upload IDs. Require replacement for any missing original.
function load(key: string): Draft {
  const cached = drafts.get(key);
  if (cached) return cached;
  try {
    const data = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (typeof data?.text === 'string' && Array.isArray(data.mentions) && Array.isArray(data.files)) return data;
  } catch { /* Storage can be disabled. */ }
  return empty();
}

function save(key: string, draft: Draft) {
  const keep = draft.text || draft.files.length;
  if (keep) drafts.set(key, draft);
  else drafts.delete(key);
  try {
    if (!keep) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(draft, (name, value) => name === 'source' ? undefined : value));
  } catch { /* Switching conversations still keeps this draft in memory. */ }
}

export function clearMessageDrafts() {
  drafts.clear();
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(prefix)) sessionStorage.removeItem(key);
  } catch { /* Storage is disabled. */ }
}

function Preview({ item, busy, remove }: { item: Attachment; busy: boolean; remove: () => void }) {
  const [url, setUrl] = useState('');
  const file = item.source;
  useEffect(() => {
    if (!file || !/^(image|audio)\//.test(file.type)) return;
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return <LayoutRow space="tight" wrap={false} className="max-w-full shrink-0 rounded-surface bg-surface-sunk p-1">
    {url && file?.type.startsWith('audio/')
      ? <audio aria-label={item.name} className="w-48 max-w-full min-w-0" src={url} controls />
      : url
        ? <img src={url} className="size-12 rounded-choice object-cover" title={item.name} alt={item.name} />
        : <>
            {!item.source && !item.uploaded ? <span className="text-small text-danger">Reattach</span> : <FileText className="size-icon shrink-0" aria-hidden />}
            <span className="max-w-32 truncate text-small" title={item.name}>{item.name}</span>
          </>}
    <Button type="button" variant="ghost" size="sm" iconOnly="always" disabled={busy}
      aria-label={'Remove ' + item.name} onClick={remove}><X /></Button>
  </LayoutRow>;
}

// This captures audio locally only. Stopping adds a playable draft attachment.
function Recorder({ finish }: { finish: (file?: File, error?: string) => void }) {
  const recorder = useRef<MediaRecorder | null>(null);
  const [seconds, setSeconds] = useState<number | null>(null);
  const done = useRef(finish);
  done.current = finish;
  useEffect(() => {
    let active = true;
    let hidden = false;
    let stream: MediaStream | undefined;
    let timer: number | undefined;
    function release() {
      window.clearInterval(timer);
      if (recorder.current?.state === 'recording') recorder.current.stop();
      stream?.getTracks().forEach(track => track.stop());
    }
    // Stop capture when the app is backgrounded. An outstanding permission
    // prompt must never start a recording after its composer has disappeared.
    function visibility() {
      if (!document.hidden) return;
      hidden = true;
      if (recorder.current) release();
      else done.current();
    }
    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!active || hidden) { release(); return; }
        const mimeType = ['audio/mp4', 'audio/webm', 'audio/ogg'].find(type => MediaRecorder.isTypeSupported(type));
        if (!mimeType) throw new Error('Unsupported audio format');
        const rec = recorder.current = new MediaRecorder(stream, { mimeType });
        const parts: Blob[] = [];
        rec.ondataavailable = event => { if (event.data.size) parts.push(event.data); };
        rec.onerror = () => {
          if (!active) return;
          active = false;
          release();
          done.current(undefined, 'Recording stopped unexpectedly. Please try again.');
        };
        rec.onstop = () => {
          if (!active) return;
          release();
          const ext = mimeType === 'audio/mp4' ? 'm4a' : mimeType.split('/')[1];
          if (!parts.length) done.current(undefined, 'No audio captured. Try recording again.');
          else done.current(new File(parts, 'Voice message.' + ext, { type: mimeType }));
        };
        rec.start();
        const started = Date.now();
        setSeconds(0);
        timer = window.setInterval(() => {
          const elapsed = Math.floor((Date.now() - started) / 1000);
          setSeconds(elapsed);
          if (elapsed >= 300) release();
        }, 1000);
      } catch {
        release();
        if (active) done.current(undefined, 'Could not record. Allow microphone access or attach an audio file.');
      }
    }
    document.addEventListener('visibilitychange', visibility);
    void start();
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      active = false;
      release();
    };
  }, []);
  return <LayoutRow className="p-1">
    <Mic aria-hidden className="size-icon text-danger" />
    <span className="min-w-0 flex-1 text-small tabular-nums">{seconds === null
      ? 'Starting microphone…' : 'Recording ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')}</span>
    <Button type="button" size="sm" variant="ghost" onClick={() => finish()}>Cancel</Button>
    <Button type="button" size="sm" disabled={seconds === null} onClick={() => {
      if (recorder.current?.state === 'recording') recorder.current.stop();
    }}><Square />Stop</Button>
  </LayoutRow>;
}

const formatting = [
  ['Bold', '**', Bold], ['Italic', '_', Italic], ['Strikethrough', '~', Strikethrough], ['Code', '\x60', Code],
] as const;
const emojis = ['👍', '❤️', '😂', '✅', '👀', '🙌', '🙏', '🙂', '❓', '🎉', '👏', '🔥'];

// Match complete names, longest first. Typing the exact full name also
// works, but an ambiguous name needs a deliberate choice from the picker.
function mentioned(text: string, people: ChatPerson[], picked: string[]) {
  const names = [...new Set(people.map(p => p.name))].sort((a, b) => b.length - a.length);
  const result = new Set<string>();
  for (const match of text.matchAll(/(?:^|[^\p{L}\p{N}_@])@/gu)) {
    const tail = text.slice(match.index! + match[0].length);
    const name = names.find(name => tail.startsWith(name) && !/^[\p{L}\p{N}_]/u.test(tail.slice(name.length)));
    if (!name) continue;
    const matches = people.filter(p => p.name === name);
    const choice = matches.length === 1 ? matches[0] : matches.find(p => picked.includes(p.id));
    if (choice) result.add(choice.id);
  }
  return [...result];
}

// Remount the editor when the target changes, including thread and account
// switches. Never let one frame of a private draft appear in another room.
export function Composer(props: Props) {
  const { home, room, parentId } = props;
  if (room.archived || !room.canPost) return <p className="shrink-0 p-3 text-center text-small text-ink-muted">
    {room.archived ? 'This conversation is archived.' : room.announcement ? 'Only managers can post announcements.' : 'This conversation is read-only.'}
  </p>;
  const key = [prefix + home.me, room.id, parentId || 'main'].join(':');
  return <Editor {...props} key={key} draftKey={key} />;
}

function Editor({ home, room, parentId, onSent, draftKey }: Props & { draftKey: string }) {
  const [draft, setDraft] = useState(() => load(draftKey));
  const { text, files } = draft;
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [recording, setRecording] = useState(false);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [tray, setTray] = useState<'format' | 'emoji' | null>(null);
  const [dropping, setDropping] = useState(false);
  const [position, setPosition] = useState(-1);
  const [selected, setSelected] = useState(0);
  const host = useRef<HTMLDivElement>(null);
  const focusAfterMenu = useRef(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const inFlight = useRef<AbortController | null>(null);
  const menu = useId();
  const target = parentId ? 'Reply in thread' : 'Message ' + (['channel', 'project'].includes(room.kind) ? '#' : '') + room.name;
  const missing = files.some(item => !item.source && !item.uploaded);
  const ready = !busy && !missing && !recording && !!(text.trim() || files.length);
  const people = home.people.filter(p => p.id !== home.me && room.members.includes(p.id));
  const candidates = (home.manager || home.admin) ? [...people, { id: 'everyone', name: 'everyone' }] : people;
  const query = position < 0 || busy ? null : text.slice(0, position).match(/(?:^|\s)@([^@\s]*)$/u)?.[1];
  const matches = query == null ? [] : candidates.filter(p => p.name.toLowerCase().includes(query.toLowerCase()));
  const current = Math.min(selected, matches.length - 1);
  const everyone = /(?:^|\s)@everyone\b/i.test(text);
  const restricted = everyone && !(home.manager || home.admin);

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener('offline', update);
    window.addEventListener('online', update);
    return () => {
      window.removeEventListener('offline', update);
      window.removeEventListener('online', update);
      inFlight.current?.abort();
    };
  }, []);

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const resize = () => {
      el.style.height = 'auto';
      const line = parseFloat(getComputedStyle(el).lineHeight);
      // A long placeholder shouldn't push older messages out of view.
      if (!el.value) {
        el.placeholder = target;
        if (el.scrollHeight > line * 1.5) el.placeholder = parentId ? 'Reply…' : 'Message…';
      }
      el.style.height = Math.min(el.scrollHeight, line * 6 || Infinity) + 'px';
    };
    resize();
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== width) { width = el.clientWidth; resize(); }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, recording, target, parentId]);

  function update(changes: Partial<Draft>) {
    const next = { ...draft, requestId: undefined, ...changes };
    setError('');
    setRetry(false);
    setDraft(next);
    save(draftKey, next);
  }
  function place(next: string, start: number, end = start, mentions = draft.mentions) {
    if (next.length > maxText) { setError('The message is too long. Remove some text first.'); return; }
    update({ text: next, mentions });
    setPosition(-1);
    area.current?.focus();
    requestAnimationFrame(() => area.current?.setSelectionRange(start, end));
  }
  function insert(mark: string, wrap = false) {
    const el = area.current;
    if (!el) return;
    const { selectionStart: a, selectionEnd: b } = el;
    const body = wrap ? text.slice(a, b) : '';
    const start = a + mark.length;
    place(text.slice(0, a) + mark + body + (wrap ? mark : '') + text.slice(b), start, start + body.length);
  }
  function tag(index: number) {
    const person = matches[index];
    if (!person || query == null) return;
    const before = text.slice(0, position - query.length) + person.name + ' ';
    place(before + text.slice(position), before.length, before.length, [...new Set([...draft.mentions, person.id])]);
  }
  function attach(incoming: File[]) {
    if (!incoming.length || busy) return;
    setRetry(false);
    if (files.length + incoming.length > maxFiles) { setError('Attach up to 12 files in one message.'); return; }
    if (incoming.some(file => !file.size || file.size > MAX_MESSAGE_BYTES)) {
      setError('Choose nonempty files up to ' + Math.floor(MAX_MESSAGE_BYTES / 1048576) + ' MB each.');
      return;
    }
    update({ files: [...files, ...incoming.map(source => ({ source, name: source.name, key: crypto.randomUUID() }))] });
  }
  // A drop over the history belongs to that pane, including a split thread.
  const acceptDrop = useRef(attach);
  acceptDrop.current = attach;
  useEffect(() => {
    const pane = host.current?.closest('section') || host.current;
    if (!pane) return;
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      if (!recording && !busy) setDropping(true);
    };
    const leave = (e: DragEvent) => {
      if (!pane.contains(e.relatedTarget as Node | null)) setDropping(false);
    };
    const drop = (e: DragEvent) => {
      setDropping(false);
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      if (!recording && !busy) acceptDrop.current(Array.from(e.dataTransfer.files));
    };
    pane.addEventListener('dragover', over);
    pane.addEventListener('dragleave', leave);
    pane.addEventListener('drop', drop);
    return () => {
      pane.removeEventListener('dragover', over);
      pane.removeEventListener('dragleave', leave);
      pane.removeEventListener('drop', drop);
    };
  }, [recording, busy]);

  function remove(item: Attachment) {
    update({ files: files.filter(f => f.key !== item.key) });
    if (item.uploaded) void cancelMessageFile(item.uploaded).catch(() => { /* Staging expires automatically. */ });
  }
  function pick(input: HTMLInputElement) {
    attach(Array.from(input.files || []));
    input.value = '';
  }

  async function send() {
    if (!ready || restricted || inFlight.current) return;
    if (!navigator.onLine) { setRetry(true); setError('Offline. Your draft is here. Retry when connected.'); return; }
    const controller = inFlight.current = new AbortController();
    const { signal } = controller;
    let pending = { ...draft, requestId: draft.requestId || crypto.randomUUID() };
    save(draftKey, pending);
    setDraft(pending);
    setBusy(true);
    setRetry(false);
    setError('');
    setTray(null);
    setPosition(-1);
    let sent: string | undefined;
    try {
      const fileIds: string[] = [];
      for (const [i, file] of files.entries()) {
        if (file.uploaded) { fileIds.push(file.uploaded); continue; }
        const progressOfAll = (fraction: number) => setProgress(Math.round((i + fraction) / files.length * 100));
        progressOfAll(0);
        const upload = await uploadMessageFile(room.id, file.source!, progressOfAll, signal, home.me);
        if (signal.aborted) return;
        fileIds.push(upload.id);
        pending = { ...pending, files: pending.files.map(f => f.key === file.key ? { ...f, uploaded: upload.id } : f) };
        save(draftKey, pending);
        setDraft(pending);
      }
      setProgress(null);
      const result = await act({ action: 'send', post: {
        roomId: room.id, text: text.trim(), parentId, requestId: pending.requestId,
        mentions: mentioned(text, people, draft.mentions), everyone, fileIds,
      } }, home.me);
      if (drafts.get(draftKey)?.requestId === pending.requestId) save(draftKey, empty());
      if (!signal.aborted) {
        setDraft(empty());
        sent = result.id;
      }
    } catch (e) {
      if (!signal.aborted) {
        setRetry(true);
        const uploading = pending.files.some(file => !file.uploaded);
        setError((e instanceof ApiError || (uploading && e instanceof Error)) ? e.message : 'Send unconfirmed. Retry to check without sending twice.');
      }
    } finally {
      inFlight.current = null;
      setBusy(false);
      setProgress(null);
    }
    if (sent) onSent(sent);
  }

  function keydown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || busy) return;
    const { key } = event;
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Tab'].includes(key)) setPosition(-1);
    if (key === 'Escape' && (matches.length || tray)) {
      event.preventDefault();
      event.stopPropagation();
      setPosition(-1);
      setTray(null);
    } else if (matches.length && (key === 'ArrowUp' || key === 'ArrowDown')) {
      event.preventDefault();
      setSelected((current + (key === 'ArrowUp' ? -1 : 1) + matches.length) % matches.length);
    } else if (key === 'Enter' && !event.shiftKey && matches.length) {
      event.preventDefault();
      tag(current);
    } else if (event.metaKey || event.ctrlKey) {
      if (key === 'Enter') { event.preventDefault(); void send(); }
      if (['b', 'i'].includes(key.toLowerCase())) {
        event.preventDefault();
        insert(key.toLowerCase() === 'b' ? '**' : '_', true);
      }
    } else if (key === 'Enter' && !event.shiftKey && window.matchMedia('(pointer: fine)').matches) {
      event.preventDefault();
      void send();
    }
  }

  return <LayoutStack ref={host} data-testid="message-composer" space="tight" className="shrink-0 px-3 py-2">
    {dropping && <p role="status" className="text-small text-brand-ink">Drop to attach files here</p>}
    <Input type="file" hidden disabled={busy} ref={camera} accept="image/*" capture="environment"
      onChange={e => pick(e.currentTarget)} data-testid="message-camera" />
    <Input type="file" hidden disabled={busy} ref={library} accept="image/*" multiple
      onChange={e => pick(e.currentTarget)} data-testid="message-library" />
    <Input type="file" hidden disabled={busy} ref={picker} accept={ACCEPT_MESSAGE_FILE} multiple
      onChange={e => pick(e.currentTarget)} data-testid="message-files" />
    {!!files.length && <LayoutRow wrap={false} className="overflow-x-auto py-1" aria-label="Attachments">
      {files.map(item => <Preview key={item.key} item={item} busy={busy} remove={() => remove(item)} />)}
    </LayoutRow>}
    {missing && <p role="alert" className="text-small text-danger">Remove and reattach files that were waiting to upload before this page reloaded.</p>}
    {text.length >= maxText - 200 && <p className="text-small text-ink-muted">{maxText - text.length} characters left</p>}
    {restricted ? <span role="alert" className="text-small text-danger">Only managers can mention everyone. Remove @everyone to send.</span>
      : everyone && <span className="text-small text-ink-muted">This mentions everyone in the conversation.</span>}
    {error ? <LayoutRow>
      <span role="alert" className="min-w-0 flex-1 text-small text-danger [overflow-wrap:anywhere]">{error}</span>
      {ready && retry && <Button type="button" variant="link" size="inline" data-testid="message-retry" onClick={() => void send()}>Retry</Button>}
    </LayoutRow> : busy ? <LayoutRow wrap={false}>
      <span role="status" className="shrink-0 text-small text-ink-muted">{progress === null ? 'Sending…' : 'Uploading ' + progress + '%'}</span>
      {progress !== null && <>
        <Progress value={progress} aria-label="Uploading files" />
        <Button type="button" size="inline" variant="link" onClick={() => {
          inFlight.current?.abort();
          setRetry(true);
          setError('Upload canceled. Your draft is here.');
        }}>Cancel</Button>
      </>}
    </LayoutRow> : offline && <p role="status" className="text-small text-ink-muted">Offline. Keep this tab open to retain attached files.</p>}
    {recording ? <Recorder finish={(audio, message) => {
      setRecording(false);
      if (audio) attach([audio]);
      if (message) setError(message);
    }} /> : <>
      {tray && <LayoutRow space="tight">
        {tray === 'format' ? formatting.map(([name, mark, Icon]) =>
          <Button type="button" size="sm" iconOnly="always" variant="ghost" key={name} aria-label={name} title={name}
            onClick={() => insert(mark, true)}><Icon /></Button>) : emojis.map(emoji =>
          <Button type="button" size="sm" iconOnly="always" variant="ghost" key={emoji} onClick={() => {
            insert(emoji); setTray(null);
          }}>{emoji}</Button>)}
        <Button type="button" size="sm" iconOnly="always" variant="ghost" aria-label="Close tools" onClick={() => setTray(null)}><X /></Button>
      </LayoutRow>}
      <SuggestionMenu id={menu} testId="message-mentions" label="Mention someone" open={current >= 0}
        onDismiss={() => setPosition(-1)} activeId={current >= 0 ? menu + current : undefined} anchor={
          <LayoutRow wrap={false} space="tight" className="rounded-pane bg-secondary p-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" size="icon" disabled={busy} aria-label="Add to message" title="Add to message" data-testid="message-add"><Plus /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" onCloseAutoFocus={e => {
                if (focusAfterMenu.current) {
                  e.preventDefault();
                  focusAfterMenu.current = false;
                  area.current?.focus();
                }
              }}>
                <DropdownMenuItem onSelect={() => camera.current?.click()}><Camera />Take a photo</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => library.current?.click()}><ImagePlus />Photo library</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => picker.current?.click()}><Paperclip />Attach files</DropdownMenuItem>
                <DropdownMenuItem disabled={files.length >= maxFiles} onSelect={() => { setTray(null); setRecording(true); }}><Mic />Voice message</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => {
                  focusAfterMenu.current = true;
                  const pos = area.current?.selectionStart ?? text.length;
                  const mark = pos && !/\s/.test(text[pos - 1]) ? ' @' : '@';
                  insert(mark);
                  setSelected(0);
                  setPosition(pos + mark.length);
                }}><AtSign />Mention someone</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setTray('format')}><Type />Format text</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setTray('emoji')}><Smile />Emoji</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Textarea rows={1} aria-label={target} ref={area} placeholder={target} variant="embedded" value={text}
              className="flex-1" data-testid="message-input" readOnly={busy} maxLength={maxText}
              aria-autocomplete="list" aria-controls={current >= 0 ? menu : undefined}
              aria-activedescendant={current >= 0 ? menu + current : undefined}
              onPaste={event => {
                if (event.clipboardData.files.length) { event.preventDefault(); attach(Array.from(event.clipboardData.files)); }
                else if (event.clipboardData.getData('text/plain').length + text.length -
                  (event.currentTarget.selectionEnd - event.currentTarget.selectionStart) > maxText) {
                  event.preventDefault();
                  setRetry(false);
                  setError('Paste a shorter selection. Messages can be up to 8,000 characters.');
                }
              }}
              onChange={event => {
                update({ text: event.target.value });
                setPosition(event.target.selectionStart);
                setSelected(0);
              }}
              onKeyDown={keydown}
              onClick={e => setPosition(e.currentTarget.selectionStart)}
            />
            {!ready && !busy && !files.length && <Button type="button" size="icon" variant="ghost" tone="muted"
              data-testid="message-voice" aria-label="Voice message" title="Voice message" onClick={() => { setTray(null); setRecording(true); }}>
              <Mic />
            </Button>}
            <Button type="button" size="icon" variant={ready && !restricted ? 'default' : 'ghost'} disabled={!ready || restricted}
              aria-label="Send message" title="Send message" data-testid="message-send"
              onMouseDown={e => e.preventDefault()} onClick={() => void send()}><ArrowUp /></Button>
          </LayoutRow>
        }>
        {matches.map((person, i) => <SuggestionOption key={person.id} id={menu + i} active={i === current}
          leading={<AtSign className="size-icon text-ink-muted" aria-hidden />} onMouseMove={() => setSelected(i)}
          onClick={() => tag(i)}>{person.name}</SuggestionOption>)}
      </SuggestionMenu>
    </>}
  </LayoutStack>;
}
