import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Compass, Eye, FileText, Focus, Hand, Layers, LockKeyhole, Minus, Pencil, Plus, Save, Undo2 } from 'lucide-react';
import type { ViewIndex, ViewPage, ViewPeer, ViewRef, Viewport } from '@shared/connect-views';
import { EmptyState } from '@/components/ds/empty-state';
import { Segmented } from '@/components/ds/segmented';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ApiError, get } from '@/lib/api';
import { pathFor, shortDate } from './session';
import { PenSample, ReviewCanvas, zoomLevel } from './review-canvas';
import { loadDocument, pageQuery, samePage, type ReviewDocument } from './review-document';
import { accessChanged, useReviewSync } from './review-sync';

type Source = ViewIndex['sources'][number];
type Props = { jobId: string; sessionId: string; userId: string; notice?: ReactNode; simulated?: boolean; onClose: () => void };
type WorkspaceProps = { root: string; index: ViewIndex; notice?: ReactNode; simulated?: boolean; stop: () => void };
const sourceKey = (s: ViewRef) => JSON.stringify([s.kind, s.id, s.version]);
const sourceName = (s: Source) => (s.kind === 'layout' ? 'Plan' : 'Proposal · ' + s.name) + ' · ' + s.label;
const center = { x: 0.5, y: 0.5, zoom: 1 };
function start(source: Source, page: ViewPage = source.pages[0]!): Viewport {
  return { kind: source.kind, id: source.id, version: source.version, pageId: page.id,
    roomId: source.kind === 'proposal' ? page.rooms[0]?.id ?? null : null, ...center };
}

function heading(live: boolean) {
  return <>
    <DialogTitle>{live ? 'Project review' : 'Review copies'}</DialogTitle>
    <DialogDescription className="sr-only">
      {live ? 'Explore independently or follow a participant. Marks stay in this session. The originals stay unchanged.' :
        'Private copies of the reviewed sheets. Each copy keeps its original revision and marks.'}
    </DialogDescription>
  </>;
}

export default function ReviewSpace({ jobId, sessionId, userId, onClose, notice, simulated }: Props) {
  const root = pathFor(jobId) + '/' + encodeURIComponent(sessionId) + '/views';
  const [attempt, setAttempt] = useState(0);
  const [index, setIndex] = useState<ViewIndex>();
  const [unavailable, setUnavailable] = useState(false);
  const stop = useCallback(() => { setUnavailable(true); setIndex(undefined); }, []);
  useEffect(() => {
    let gone = false;
    get<ViewIndex>(root).then(result => {
      if (gone) return;
      if (result.userId !== userId || result.me.userId !== userId) return stop();
      setIndex({ ...result, sources: result.sources.filter(s => s.pages.length > 0) });
    }).catch(() => { if (!gone) stop(); });
    return () => { gone = true; };
  }, [root, userId, attempt, stop]);

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent closeFirst data-testid="review-space" viewport="preview" inset="none" data-glass-off=""
      onInteractOutside={event => event.preventDefault()} className="flex max-w-none flex-col gap-0 overflow-x-hidden">
      {index?.sources.length ? <Workspace key={root} root={root} index={index} notice={notice} simulated={simulated} stop={stop}/> :
        <LayoutStack className="p-5">
          {heading(index?.live ?? true)}
          {notice}
          {unavailable ? <EmptyState title="This view is unavailable" description="Access or the revision may have changed. Check the documents available to this account."
            action={<Button onClick={() => { setUnavailable(false); setAttempt(n => n + 1); }}>Reload documents</Button>}/> :
            index ? <EmptyState icon={FileText} title={index.live ? 'No documents available' : 'No private review copies'}
              description={index.stale ? 'The revision changed. Start a new session to review the current documents.' :
                index.live ? 'Select an accessible floor plan or proposal when starting a session.' :
                'A saved sheet appears here while you have access to the source and session.'}/> :
              <p role="status" className="text-small text-ink-muted">Checking document access…</p>}
        </LayoutStack>}
    </DialogContent>
  </Dialog>;
}

function Workspace({ root, index, notice, simulated, stop }: WorkspaceProps) {
  const [view, setView] = useState(() => start(index.sources[0]!));
  const [previous, setPrevious] = useState<Viewport>();
  const [following, follow] = useState<string | null>(null);
  const [tool, setTool] = useState<'pan' | 'draw'>('pan');
  const [dismissed, setDismissed] = useState(new Set<string>());
  const [selected, select] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [paper, setPaper] = useState<{ page: string; doc: ReviewDocument }>();
  const [failed, setFailed] = useState(false);
  const positions = useRef(new Map<string, Viewport>());
  const sourceFor = (v: Viewport) => index.sources.find(s => sourceKey(s) === sourceKey(v));
  const pageFor = (v: Viewport) => sourceFor(v)?.pages.find(p => p.id === v.pageId);
  const source = sourceFor(view)!;
  const page = pageFor(view)!;
  const query = pageQuery(view);
  const doc = paper?.page === query ? paper.doc : undefined;
  const live = index.live && !source.readOnly;
  const copyId = selected ?? (!live ? index.copies.find(c => samePage(c.key, view))?.id ?? null : null);
  const channel = useReviewSync({ root, view, index, live, copyId, followingId: following, stop });
  const working = live && !copyId;
  const { peers, offline, message, strokes } = channel;
  const leader = peers.find(p => p.userId === following);
  const offers = peers.filter(p => p.showId && !dismissed.has(p.showId) && p.showView && pageFor(p.showView));

  useEffect(() => {
    const controller = new AbortController();
    let document: ReviewDocument | undefined;
    setFailed(false);
    setPaper(undefined);
    loadDocument(root, source, page, controller.signal).then(result => {
      if (controller.signal.aborted) return result.release?.();
      document = result;
      setPaper({ page: query, doc: document });
      if (source.kind === 'proposal' && document.height > document.width &&
        !positions.current.has(query) && !following && !previous) {
        // Open long scopes at the top, large enough to read. The Fit command
        // still shows the full page, even when it contains dozens of lines.
        const zoom = zoomLevel(document.height / document.width * 1.25);
        const initial = { ...start(source, page), zoom, y: 0.5 / zoom };
        positions.current.set(sourceKey(source), initial);
        positions.current.set(query, initial);
        setView(v => pageQuery(v) === query && v.zoom === 1 ? initial : v);
      }
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (accessChanged(error) || (error instanceof ApiError && error.status === 409)) stop();
      else setFailed(true);
    });
    return () => { controller.abort(); document?.release?.(); };
  }, [root, source, page, query, stop, attempt]);

  // Only independent navigation changes personal bookmarks. A follower never
  // republishes a presenter as the source of a new follow chain.
  function navigate(next: Viewport, remember = true) {
    if (!samePage(next, view)) select(null);
    follow(null);
    positions.current.set(sourceKey(next), next);
    if (remember) positions.current.set(pageQuery(next), next);
    setView(next);
  }
  function switchPage(next: Source, sheet?: ViewPage) {
    const first = start(next, sheet);
    const saved = positions.current.get(sheet ? pageQuery(first) : sourceKey(first));
    // A new page's opening zoom depends on the rendered paper dimensions.
    navigate(saved ?? first, !!saved);
  }
  function explore() {
    if (previous) navigate(previous);
    follow(null);
    setPrevious(undefined);
  }
  function dismiss(peer: ViewPeer) {
    if (peer.showId) setDismissed(old => new Set(old).add(peer.showId!));
  }
  function visit(peer: ViewPeer, track: boolean) {
    const target = track ? peer.view : peer.showView;
    if (!target || !pageFor(target) || (track && peer.followingId)) return;
    dismiss(peer);
    setPrevious(previous ?? view);
    follow(track ? peer.userId : null);
    setView(target);
  }
  useEffect(() => {
    if (!following || channel.waiting || offline) return;
    if (!leader || leader.followingId || !pageFor(leader.view)) {
      explore();
      return;
    }
    setView(leader.view);
  }, [following, leader, channel.waiting, offline]);

  function room(id: string) {
    if (!doc) return;
    const points = doc.plan?.rooms.find(r => r.id === id)?.points;
    if (!points?.length) return navigate({ ...view, ...center, roomId: null });
    const xs = points.map(([x]) => x / doc.width), ys = points.map(([, y]) => y / doc.height);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2, y = (Math.min(...ys) + Math.max(...ys)) / 2;
    const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    if (size >= 0.7) return navigate({ ...view, ...center, roomId: id });
    navigate({ ...view, roomId: id, x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)), zoom: zoomLevel(0.9 / size) });
  }
  function zoomBy(factor: number) {
    const zoom = zoomLevel(view.zoom * factor);
    // Keep the top of a proposal visible while reading from the start.
    const y = view.kind === 'proposal' && view.y * view.zoom <= 0.5
      ? Math.min(0.5, view.y * view.zoom / zoom) : view.y;
    navigate({ ...view, zoom, y });
  }
  function location(v: Viewport) {
    const sheet = pageFor(v);
    const name = sheet?.rooms.find(r => r.id === v.roomId)?.name;
    return [v.kind === 'proposal' ? 'Proposal' : 'Plan', sheet?.name, name !== sheet?.name ? name : null].filter(Boolean).join(' · ');
  }

  return <>
    <LayoutRow className="shrink-0 border-b border-line py-3 pl-4 pr-14" space="group">
      {heading(index.live)}
      {simulated && <span className="text-small text-warn">Simulated providers</span>}
      {working ? <>
        <LayoutRow space="tight" className="text-small">
          <PenSample person={index.me}/>
          <span data-testid="review-mode">{following ? 'Following ' + (leader?.name ?? 'presenter') : 'Exploring'}</span>
        </LayoutRow>
        {previous && <Button size="sm" variant="secondary" data-testid="review-explore" onClick={explore}
          title="Return to your previous view"><Compass/>Explore</Button>}
        <LayoutRow className="ml-auto">
          {!peers.length && <span className="text-small text-ink-muted">
            {offline ? 'Reconnecting…' : channel.waiting ? 'Connecting…' : 'Waiting for others'}
          </span>}
          {peers.map(peer => <LayoutRow key={peer.userId} space="tight">
            <PenSample person={peer}/>
            <span className="max-w-72 truncate text-small text-ink-muted" title={peer.name + " · " + location(peer.view)}>
              {peer.name} · {location(peer.view)}
            </span>
            {peer.userId !== following && <Button size="sm" variant="secondary" data-testid={'review-follow-' + peer.userId}
              aria-label={'Follow ' + peer.name} disabled={!!peer.followingId || !pageFor(peer.view)} onClick={() => visit(peer, true)}>
              <Eye/>{peer.followingId === index.userId ? 'Following you' : 'Follow'}
            </Button>}
          </LayoutRow>)}
          <Button size="sm" variant="secondary" data-testid="review-show" title="Offer this view to the other participants"
            disabled={!doc || offline || !!following || channel.showing || channel.waiting} onClick={channel.show}>
            <Focus/>{channel.showing ? 'Offering…' : 'Show'}
          </Button>
        </LayoutRow>
      </> : <span className="inline-flex items-center gap-1 text-small text-ink-muted"><LockKeyhole className="size-icon"/>Private copy · View only</span>}
    </LayoutRow>
    {notice && <div className="shrink-0 px-4 py-2 empty:hidden">{notice}</div>}
    {index.stale && <p className="bg-warn-soft px-4 py-2 text-small text-warn">
      A source changed. Start a new session to review the latest revision.
    </p>}
    {offers.map(peer => <LayoutRow role="status" key={peer.showId} className="shrink-0 bg-brand-soft px-4 py-2 text-control text-brand-ink">
      <span>{peer.name} offered a view of {location(peer.showView!)}.</span>
      <Button data-testid="review-open-offer" size="sm" onClick={() => visit(peer, false)}>Open view</Button>
      <Button size="sm" variant="ghost" onClick={() => dismiss(peer)}>Dismiss</Button>
    </LayoutRow>)}
    <LayoutRow className="shrink-0 px-4 py-2">
      <LayoutRow wrap={false} className="flex-1 basis-96">
        <Select value={sourceKey(source)} onValueChange={key => switchPage(index.sources.find(s => sourceKey(s) === key)!)}>
          <SelectTrigger data-testid="review-source-select" density="compact" aria-label="Document and revision"
            title={sourceName(source)} className="max-w-sm">
            {source.kind === 'layout' ? <Layers className="shrink-0"/> : <FileText className="shrink-0"/>}
            <span className="flex-1"><SelectValue>{source.kind === 'layout' ? source.name : source.label}</SelectValue></span>
            {source.kind === 'layout' && <span className="shrink-0">v{source.version}</span>}
          </SelectTrigger>
          <SelectContent className="max-w-lg">{index.sources.map(s =>
            <SelectItem key={sourceKey(s)} value={sourceKey(s)}>{sourceName(s)}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={page.id} onValueChange={id => switchPage(source, source.pages.find(p => p.id === id))}>
          <SelectTrigger data-testid="review-page-select" density="compact" aria-label={source.kind === 'layout' ? 'Floor' : 'Proposal section'}
            className="max-w-48" title={page.name}><SelectValue/></SelectTrigger>
          <SelectContent className="max-w-lg">{source.pages.map(p => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent>
        </Select>
        {source.kind === 'layout' && page.rooms.length > 0 &&
          <Select value={view.roomId ?? '*'} onValueChange={room} disabled={!doc}>
            <SelectTrigger data-testid="review-room-select" density="compact" aria-label="Room" className="max-w-40"><SelectValue/></SelectTrigger>
            <SelectContent className="max-w-lg">
              <SelectItem value="*">All rooms</SelectItem>
              {page.rooms.map(r => <SelectItem key={r.id} value={r.id} disabled={!doc?.plan?.rooms.some(x => x.id === r.id && x.points.length)}>
                {r.name}
              </SelectItem>)}
            </SelectContent>
          </Select>}
      </LayoutRow>
      {working && <LayoutRow className="ml-auto">
        <Segmented<'pan' | 'draw'> aria-label="Review tool" size="compact" fill={false} value={tool} onChange={setTool}
          options={[
            { value: 'pan', label: <><Hand/>Pan</>, testId: 'review-pan', tabIndex: 0 },
            { value: 'draw', label: <><Pencil/>Draw</>, testId: 'review-draw', tabIndex: 0, disabled: offline || !doc },
          ]}/>
        <Button data-testid="review-undo" size="sm" variant="outline" disabled={channel.busy || !channel.undo}
          onClick={channel.undo} title="Undo my last mark"><Undo2/>Undo</Button>
      </LayoutRow>}
    </LayoutRow>
    {offline || channel.loadingCopy ? <p role="status" className="grid flex-1 place-items-center bg-surface-sunk text-small text-ink-muted">
      {offline ? 'Reconnecting to the private session…' : 'Opening private copy…'}</p> :
      failed ? <EmptyState className="my-auto" title="This sheet could not be opened" description="Check the source file or choose a different sheet."
        action={<Button variant="secondary" onClick={() => setAttempt(x => x + 1)}>Retry</Button>}/> :
        doc ? <ReviewCanvas key={query + copyId} doc={doc} me={index.me} peers={peers} strokes={strokes}
          busy={channel.penLocked} drawing={working && tool === 'draw'} preview={channel.preview} view={view}
          draw={channel.draw} point={channel.point} navigate={navigate}/> :
          <p role="status" className="grid flex-1 place-items-center bg-surface-sunk text-small text-ink-muted">Opening sheet…</p>}
    {message && <LayoutRow role="status" className="shrink-0 border-t border-line px-4 py-1 text-small">
      <span>{message}</span>
      {channel.retry && <Button size="sm" variant="secondary" onClick={channel.retry}>Retry</Button>}
      <Button size="sm" variant="ghost" onClick={channel.dismiss}>Dismiss</Button>
    </LayoutRow>}
    <LayoutRow className="shrink-0 border-t border-line px-4 py-2">
      <LayoutRow space="tight" wrap={false}>
        <Button size="sm" iconOnly="always" variant="outline" aria-label="Zoom out" data-testid="review-zoom-out"
          disabled={view.zoom <= 0.1} onClick={() => zoomBy(1 / 1.25)}><Minus/></Button>
        <span className="w-14 text-center text-small tabular-nums">{Math.round(view.zoom * 100)}%</span>
        <Button size="sm" iconOnly="always" variant="outline" aria-label="Zoom in" data-testid="review-zoom-in"
          disabled={view.zoom >= 32} onClick={() => zoomBy(1.25)}><Plus/></Button>
        <Button size="sm" variant="ghost" data-testid="review-fit" onClick={() => navigate(start(source, page))}>Fit</Button>
      </LayoutRow>
      <span className="text-small text-ink-muted" role="status">
        {strokes.length === 1 ? '1 mark' : strokes.length + ' marks'} · {working ? 'Original unchanged' : 'Saved review'}
      </span>
      <LayoutRow className="ml-auto">
        {channel.copies.length > 0 && <Select value={copyId ?? 'live'} onValueChange={value => {
          follow(null); setPrevious(undefined); select(value === 'live' ? null : value); setTool('pan');
        }}>
          <SelectTrigger data-testid="review-copy-select" density="compact" aria-label="Review copies" className="w-auto max-w-64">
            <SelectValue/>
          </SelectTrigger>
          <SelectContent>
            {live && <SelectItem value="live">Live marks</SelectItem>}
            {channel.copies.map((c, i) => <SelectItem key={c.id} value={c.id}>Copy {channel.copies.length - i} · {c.name} · {shortDate(c.createdAt)}</SelectItem>)}
          </SelectContent>
        </Select>}
        {working && source.canSave && <Button size="sm" data-testid="review-save" onClick={channel.save}
          title="Keep a private copy of this sheet and its marks" disabled={!channel.save || channel.busy || !doc}>
          <Save/>Save review copy
        </Button>}
      </LayoutRow>
    </LayoutRow>
  </>;
}
