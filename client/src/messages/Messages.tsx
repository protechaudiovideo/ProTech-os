import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useLocation, useSearch } from 'wouter';
import { ChevronLeft, Hash, LockKeyhole, MessagesSquare, Paperclip, Pin, Settings2, UsersRound, X } from 'lucide-react';
import type { ChatHome, Room } from '@shared/messages';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';
import { ApiError, post } from '@/lib/api';
import { act, search } from './api';
import { Sidebar } from './Sidebar';
import { Composer, clearMessageDrafts } from './Composer';
import { RoomDialog } from './Dialogs';
import { Timeline } from './Timeline';
import { MessageFiles } from './MessageContent';
import { dismissMessageAlerts } from './dismiss';
import './messages.css';

window.addEventListener('protech:messages-logout', clearMessageDrafts);

type Target = (roomId?: string, postId?: string, thread?: string) => void;
type PageProps = {panel?:string; onTarget?:(url:string)=>void};
type View = { home:ChatHome; room:Room; select:Target; refresh:()=>void };

function SharedItems({ room, select, home, filter, close }: Omit<View,'refresh'> & {
  filter:'pins'|'files'; close:()=>void;
}) {
  const items = useInfiniteQuery({
    queryKey:['message-items',home.me,room.id,filter], initialPageParam:undefined as number|undefined,
    queryFn:({pageParam})=>search({roomId:room.id,filter,before:pageParam}),
    getNextPageParam:page=>page.length===50 ? page.at(-1)?.seq : undefined,
    refetchInterval:10_000, gcTime:0, retry:false,
  });
  const posts = items.data?.pages.flat() ?? [];
  return <>
    <div className="flex items-center gap-2 border-b border-line px-3 py-2">
      <Button size="icon" variant="ghost" aria-label="Back to conversation" onClick={close}><ChevronLeft /></Button>
      <h2 className="min-w-0 flex-1 truncate text-pane-title">{filter==='pins' ? 'Pinned messages' : 'Shared files'} · {room.name}</h2>
    </div>
    <div className="min-h-0 flex-1 divide-y divide-line overflow-y-auto px-4">
      {items.isError ? <Button variant="outline" className="my-3" onClick={()=>void items.refetch()}>Try again</Button>
        : !posts.length ? <p className="py-6 text-center text-control text-ink-muted" role="status">
          {items.isPending ? 'Loading…' : filter==='pins' ? 'No pinned messages yet.' : 'No files shared yet.'}</p>
        : posts.map(item=><div className="space-y-2 py-3" key={item.id}>
          <Button surface="line" onClick={()=>{close(); select(room.id,item.id);}}>
            <span className="text-control font-semibold">{item.author}</span>
            <span className="ml-2 text-small text-ink-muted">{new Date(item.createdAt).toLocaleDateString()}</span>
            <span className="block line-clamp-3 text-control [overflow-wrap:anywhere]">{item.text || 'View message'}</span>
          </Button>
          {!!item.files.length && <MessageFiles files={item.files}/>}
        </div>)}
      {items.hasNextPage && <Button variant="outline" disabled={items.isFetching} onClick={()=>void items.fetchNextPage()}>Show older messages</Button>}
    </div>
  </>;
}

function Conversation({home,room,select,refresh,thread,focusId,narrow}:View & {thread?:string;focusId?:string;narrow:boolean}) {
  const [dialog, setDialog] = useState(false);
  const [collection, setCollection] = useState<'pins'|'files'>();
  const [revision,bump] = useState(0);
  const sent = () => { bump(n=>n+1); if (focusId) select(room.id,undefined,thread); };
  const last = useRef(room.lastRead);
  const read = useCallback((seq:number) => {
    if (document.hidden || seq <= Math.max(last.current,room.lastRead)) return;
    last.current = seq;
    void act({action:'read', roomId:room.id,seq},home.me).catch(()=>{
      if (last.current === seq) last.current = room.lastRead;
    });
  },[room.id,room.lastRead,home.me]);
  const Icon = room.kind==='direct' ? MessagesSquare : room.kind==='group' ? UsersRound : room.private ? LockKeyhole : Hash;
  const label = room.kind==='direct'
    ? home.people.some(person=>room.members.includes(person.id) && person.id!==home.me && person.online) ? 'Online' : 'Offline'
    : (room.private ? 'Private · ' : '') + room.members.length + (room.members.length===1 ? ' member' : ' members');
  const closeThread = () => select(room.id);
  const editor = (parentId?:string) => room.canPost
    ? <Composer home={home} room={room} parentId={parentId} onSent={sent}/>
    : <p className="border-t border-line p-3 text-center text-small text-ink-muted">{room.archived ? 'This conversation is archived.' : room.announcement ? 'Only managers can post announcements.' : 'This conversation is read-only.'}</p>;
  return <>
    <section aria-label={room.name} className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface" data-testid="message-conversation">
      {collection ? <SharedItems {...{home,room,select}} filter={collection} close={()=>setCollection(undefined)}/> : <>
        <div className="flex items-center gap-1 border-b border-line px-3 py-2">
          {narrow ? <Button variant="ghost" size="icon" aria-label="Back to conversations" onClick={()=>select()}><ChevronLeft /></Button>
            : <Icon className="mr-2 size-icon-tool shrink-0 text-ink-muted" aria-hidden />}
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-pane-title" title={room.name}>{room.name}</h2>
            <p className="truncate text-small text-ink-muted">{label}</p>
          </div>
          <Button size="icon" variant="ghost" aria-label="Pinned messages" title="Pinned messages" onClick={()=>setCollection('pins')}><Pin /></Button>
          <Button size="icon" variant="ghost" aria-label="Shared files" title="Shared files" onClick={()=>setCollection('files')}><Paperclip /></Button>
          <Button size="icon" variant="ghost" aria-label="Conversation settings" title="Conversation settings" onClick={()=>setDialog(true)}><Settings2 /></Button>
        </div>
        <Timeline home={home} room={room} revision={revision} focusId={focusId} onRead={read} onThread={id=>select(room.id,undefined,id)}/>
        {editor()}
      </>}
      {dialog && <RoomDialog home={home} room={room} onClose={()=>setDialog(false)} onRefresh={refresh}/>}
    </section>
    {thread && <section key={thread} className="message-thread flex min-h-0 min-w-0 flex-col border-l border-line bg-surface" aria-label="Thread">
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <h2 className="text-pane-title">Thread</h2>
        <Button size="icon" variant="ghost" aria-label="Close thread" onClick={closeThread}><X /></Button>
      </div>
      <Timeline home={home} room={room} revision={revision} parentId={thread} onRead={()=>{}} onThread={closeThread}/>
      {editor(thread)}
    </section>}
  </>;
}

export default function Messages({panel,onTarget}:PageProps) {
  const {user} = useAuth();
  const [,navigate] = useLocation();
  const url = useSearch();
  const query = new URLSearchParams(panel ? panel.split('?')[1] : url);
  const requested = query.get('room') || undefined;
  const thread = query.get('thread') || undefined;
  const focusId = query.get('post') || undefined;
  const wrap = useRef<HTMLDivElement>(null);
  const [width,setWidth] = useState(0);
  useLayoutEffect(()=>{
    const node = wrap.current!;
    const measure = () => {
      setWidth(node.clientWidth);
      if (!panel) node.style.setProperty('--messages-height', (window.visualViewport?.height ?? window.innerHeight)+'px');
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    window.visualViewport?.addEventListener('resize',measure);
    measure();
    return ()=>{observer.disconnect();window.visualViewport?.removeEventListener('resize',measure);};
  },[!!panel]);
  const narrow = width<680;
  const select:Target = (room,postId,parent) => {
    const params = new URLSearchParams();
    if (room) params.set('room',room);
    if (postId) params.set('post',postId);
    if (parent) params.set('thread',parent);
    const target = '/messages'+(room ? '?'+params.toString() : '');
    if (onTarget) onTarget(target);
    else navigate(target);
  };
  const [active,setActive] = useState<string>();
  const state = useQuery({
    queryKey:['message-home',user?.id], gcTime:0, retry:false, enabled:!!user,
    queryFn:async()=>{
      const home = await post<ChatHome>('/api/messages/home',{roomId:active});
      if (home.me!==user?.id) throw new ApiError(403,'Your account changed. Reload Messages.');
      return home;
    }, refetchInterval:5000,
  });
  const refresh = state.refetch;
  const home = state.error instanceof ApiError && [401,403].includes(state.error.status) ? undefined : state.data;
  const room = requested ? home?.rooms.find(r=>r.id===requested)
    : !narrow ? home?.rooms.find(r=>r.name==='general' && !r.archived && !r.private) ?? home?.rooms.find(r=>!r.archived) : undefined;
  useEffect(()=>{setActive(thread || focusId ? undefined : room?.id);},[room?.id,thread,focusId]);
  useEffect(()=>{
    const update = () => { if (!document.hidden) void refresh(); };
    const clear = () => {
      if (active && user) void fetch('/api/messages/away',{method:'POST',keepalive:true,
        headers:{'Content-Type':'application/json','X-Message-User':user.id},body:JSON.stringify({roomId:active})}).catch(()=>{});
    };
    const visible = () => document.hidden ? clear() : update();
    if (active) update();
    window.addEventListener('protech:messages-change',update);
    document.addEventListener('visibilitychange',visible);
    return ()=>{
      clear();
      window.removeEventListener('protech:messages-change',update);
      document.removeEventListener('visibilitychange',visible);
    };
  },[active,refresh,user?.id]);

  const reads = useRef(new Map<string,number>());
  useEffect(()=>{
    for (const r of home?.rooms ?? []) {
      if (r.lastRead > (reads.current.get(r.id)??0)) {
        reads.current.set(r.id,r.lastRead);
        void dismissMessageAlerts(r.id,r.lastRead);
      }
    }
  },[home]);
  return <div className={panel ? 'flex min-h-0 flex-1' : 'messages-page flex min-h-0'} ref={wrap} data-testid="messages-page">
    {!home ? <div className="m-auto p-4 text-control" role="status">
      {state.isError ? <Button variant="outline" onClick={()=>void refresh()}>Retry loading messages</Button> : 'Opening messages…'}
    </div> : <>
      <div className={narrow && requested ? 'hidden' : narrow ? 'w-full bg-surface' : 'w-74 shrink-0 border-r border-line bg-surface'}>
        <Sidebar home={home} roomId={room?.id} onSelect={select} onRefresh={()=>void refresh()}/>
      </div>
      {room ? <div className="message-columns flex min-h-0 min-w-0 flex-1" data-collapse={thread && width<1024 ? '' : undefined}>
        <Conversation key={room.id} home={home} room={room} narrow={narrow} select={select} refresh={()=>void refresh()} thread={thread} focusId={focusId}/>
      </div> : requested && <div className="m-auto p-4 text-center text-control">
        <p>Conversation unavailable.</p>
        <Button className="mt-2" variant="outline" onClick={()=>select()}>Back to messages</Button>
      </div>}
    </>}
  </div>;
}
