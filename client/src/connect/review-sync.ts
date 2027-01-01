import { useCallback, useEffect, useRef, useState } from 'react';
import type { SavedView, ViewCopy, ViewIndex, ViewKey, ViewPoint, Viewport, ViewStroke, ViewSync, ViewSyncInput } from '@shared/connect-views';
import { ApiError, get, post } from '@/lib/api';
import { pageKey, pageQuery, samePage } from './review-document';

export const accessChanged = (error: unknown) => error instanceof ApiError && [401, 403, 404].includes(error.status);
type Snapshot = ViewSync & { page: string; strokes: ViewStroke[] };
type Pending = { path: 'stroke' | 'copy' | 'undo'; key: ViewKey; requestId?: string; points?: ViewPoint[]; expectedVersion?: number; strokeId?: string };

type Options = {
  root: string;
  index: ViewIndex;
  view: Viewport;
  followingId: string | null;
  live: boolean;
  copyId: string | null;
  stop: () => void;
};

// No shared query cache or local storage. One in-flight poll per workspace.
// Replies for another revision, sheet or viewing mode cannot replace this one.
export function useReviewSync({ root, index, view, followingId, live, copyId, stop }: Options) {
  const page = pageQuery(view);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [knownCopies, setKnownCopies] = useState<ViewCopy[]>(index.copies);
  const [offline, setOffline] = useState(false);
  const [queue, setQueue] = useState<Pending[]>([]);
  const pending = queue[0];
  const [retry, setRetry] = useState<Pending>();
  const [message, setMessage] = useState('');
  const [copy, setCopy] = useState<SavedView>();
  const [showing, setShowing] = useState(false);
  const latest = useRef({ view, followingId, live, copyId, page });
  latest.current = { view, followingId, live, copyId, page };
  const offer = useRef<{ showId: string; view: Viewport } | null>(null);
  const pointer = useRef<{ point: ViewPoint; at: number } | null>(null);
  const snapshotRef = useRef<Snapshot | undefined>(undefined);
  const wake = useRef(() => {});
  const current = snapshot?.page === page ? snapshot : undefined;
  const waiting = live && !current;
  const copies = knownCopies.filter(item => samePage(item.key, view));

  useEffect(() => {
    const controller = new AbortController();
    let timer = 0, expiry = 0, running = false, again = false;
    const { signal } = controller;
    function kick() {
      if (running) { again = true; return; }
      window.clearTimeout(timer);
      timer = window.setTimeout(poll, 0);
    }
    async function poll() {
      if (signal.aborted || document.hidden) return;
      running = true;
      const sent = latest.current;
      const request = offer.current;
      const start = performance.now();
      const active = sent.live && !sent.copyId;
      let delay = active ? 650 : 4_000;
      try {
        if (!active) {
          // Private copies have no presence. Revalidate the source and the
          // selected copy even while the session's live functions are off.
          const check = await get<ViewIndex>(root);
          if (signal.aborted || latest.current.page !== sent.page || latest.current.copyId !== sent.copyId) return;
          if (check.userId !== index.userId || !check.sources.some(source =>
            source.kind === sent.view.kind && source.id === sent.view.id && source.version === sent.view.version &&
            source.pages.some(p => p.id === sent.view.pageId)) ||
            (sent.copyId && !check.copies.some(c => c.id === sent.copyId))) return stop();
        } else {
          const prior = snapshotRef.current;
          const p = pointer.current;
          const input: ViewSyncInput = {
            view: request?.view ?? sent.view,
            pointer: p && start - p.at < 1_200 && !request ? p.point : null,
            followingId: sent.followingId,
            showId: request?.showId,
            knownVersion: prior?.page === sent.page ? prior.version : undefined,
          };
          const res = await fetch(root + '/sync', {
            method: 'POST', credentials: 'same-origin', cache: 'no-store',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
            signal: AbortSignal.any([signal, AbortSignal.timeout(7_000)]),
          });
          if (signal.aborted) return;
          if (!res.ok) throw new ApiError(res.status, 'Unable to refresh this sheet');
          const result = await res.json() as ViewSync;
          if (signal.aborted || sent.page !== latest.current.page || latest.current.copyId || document.hidden) return;
          if (request && request === offer.current) {
            offer.current = null;
            setShowing(false);
            setMessage('View offered. Everyone chooses whether to open it.');
          }
          // Clear the last position even when the following request stalls.
          window.clearTimeout(expiry);
          const remaining = 2_000 - (performance.now() - start);
          const withoutPointers = () => result.peers.map(peer => ({ ...peer, pointer: null }));
          if (remaining <= 0) result.peers = withoutPointers();
          else if (result.peers.some(peer => peer.pointer)) {
            expiry = window.setTimeout(() => {
              setSnapshot(old => old?.peers === result.peers ? { ...old, peers: withoutPointers() } : old);
            }, remaining);
          }
          const next = { ...result, page: sent.page, strokes: result.strokes ?? prior?.strokes ?? [] };
          snapshotRef.current = next;
          setSnapshot(next);
          setKnownCopies(all => [...result.copies, ...all.filter(c => !samePage(c.key, sent.view))]);
          if (!result.peers.length && !p) delay = 1_500;
        }
        setOffline(false);
      } catch (error) {
        if (signal.aborted || sent.page !== latest.current.page) return;
        if (error instanceof ApiError && error.status < 500 && error.status !== 429) return stop();
        // Release peer positions and re-read all current marks on reconnect.
        snapshotRef.current = undefined;
        setSnapshot(undefined);
        setOffline(true);
        delay = 2_500;
      } finally {
        running = false;
        if (!signal.aborted) {
          timer = window.setTimeout(poll, again ? 0 : delay);
          again = false;
        }
      }
    }
    function visibility() {
      pointer.current = null;
      snapshotRef.current = undefined;
      setSnapshot(undefined);
      setOffline(true);
      kick();
    }
    wake.current = kick;
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('online', kick);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.clearTimeout(expiry);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('online', kick);
      wake.current = () => {};
    };
  }, [root, index.userId, stop]);

  useEffect(() => {
    pointer.current = null;
    offer.current = null;
    snapshotRef.current = undefined;
    setSnapshot(undefined);
    setShowing(false);
    setRetry(undefined);
    if (retry) setQueue(old => old.filter(item => item !== retry));
    setMessage('');
    setCopy(undefined);
    let gone = false;
    if (copyId) get<SavedView>(root + '/copies/' + encodeURIComponent(copyId)).then(data => {
      if (gone) return;
      if (data.id !== copyId || pageQuery(data.key) !== page) return stop();
      setCopy(data);
    }).catch(() => { if (!gone) stop(); });
    wake.current();
    return () => { gone = true; };
  }, [page, root, copyId, stop]);

  function show() {
    if (offer.current || !live || copyId) return;
    offer.current = { showId: crypto.randomUUID(), view };
    setShowing(true);
    setMessage('');
    wake.current();
  }

  const point = useCallback((position: ViewPoint | null) => {
    pointer.current = position ? { point: position, at: performance.now() } : null;
  }, []);

  // Serial writes preserve author order, including when a second pen stroke
  // starts before the first round trip ends. Keep queued marks visible and
  // pause the queue on an uncertain result to retry the exact same request.
  function enqueue(operation: Pending) {
    if (!live || copyId || retry || !samePage(operation.key, view)) return;
    setQueue(old => [...old, operation]);
    setMessage('');
  }
  useEffect(() => {
    if (!pending || retry) return;
    let gone = false;
    const { path, ...body } = pending;
    const target = pageQuery(body.key);
    const active = () => !gone && latest.current.page === target && !latest.current.copyId;
    function next() { if (!gone) setQueue(old => old.slice(1)); }
    post<{ id: string }>(root + '/' + path, body).then(result => {
      if (active()) {
        if (path === 'copy') setMessage('Private review copy saved for this sheet.');
        if (path === 'stroke' && body.points) {
          // Bridge only the acknowledgement-to-poll interval. Never overwrite
          // the authoritative stroke version used by the private copy check.
          const stroke = { id: result.id, ...index.me, points: body.points };
          setSnapshot(prev => !prev || prev.page !== target || prev.strokes.some(s => s.id === result.id)
            ? prev : { ...prev, strokes: [...prev.strokes, stroke] });
        }
      }
      next();
    }).catch(error => {
      if (!active()) return next();
      if (accessChanged(error)) return stop();
      const canRetry = !(error instanceof ApiError) || error.status >= 500 || error.status === 429;
      if (canRetry) setRetry(pending);
      else next();
      setMessage(canRetry ? 'The change could not be confirmed. Retry to check the same change.'
        : error instanceof ApiError ? error.message : 'Please reload the sheet.');
    }).finally(() => wake.current());
    return () => { gone = true; };
  }, [pending, retry, root, index.me, stop]);

  const working = current?.strokes ?? [];
  const strokes = copyId ? (copy?.id === copyId ? copy.strokes : []) : working;
  const mine = working.findLast(s => s.userId === index.userId);
  const preview = queue.flatMap(op => op.points && samePage(op.key, view) && !copyId ? [op.points] : []);
  const key = pageKey(view);
  return {
    offline, waiting: waiting && !copyId, showing, show, point, message, copies,
    loadingCopy: !!copyId && copy?.id !== copyId,
    strokes, peers: copyId ? [] : current?.peers ?? [], preview,
    penLocked: !!retry || offline || !current || (!!pending && pending.path !== 'stroke'),
    busy: !!pending || !!retry || offline || !current,
    retry: retry ? () => { setRetry(undefined); setMessage(''); } : undefined,
    dismiss: () => {
      if (retry) setQueue(old => old.slice(1));
      setRetry(undefined);
      setMessage('');
    },
    draw: (points: ViewPoint[]) => enqueue({ path: 'stroke', key, requestId: crypto.randomUUID(), points }),
    undo: mine ? () => enqueue({ path: 'undo', key, strokeId: mine.id }) : undefined,
    save: current && working.length > 0 && current.strokes === snapshotRef.current?.strokes
      ? () => enqueue({ path: 'copy', key, requestId: crypto.randomUUID(), expectedVersion: current.version }) : undefined,
  };
}
