import { Input } from '@/components/ui/input';
import { Button, DialogButtonScope } from '@/components/ui/button';
import { fieldClass } from '@/components/ui/kit-styles';
import { Textarea } from '@/components/ui/textarea';
import { AskEngineering } from '@/components/engineering/AskEngineering';
// The photo viewer (PHO-054, PHO-110..118): a true full-screen, iOS Photos-style viewer. Black, edge to edge, above
// everything (a modal layer in a portal: the page behind cannot scroll, the phone's bottom bar is covered). Swipe
// left and right between photos, pinch or double-tap to zoom (and drag while zoomed), swipe down to close, swipe up
// for the details, tap to hide the bars. Top: close, the date and position, share and download. Bottom: small icons for Mark up, Tag, Info,
// Original (and Compare for a drawing), Delete. Caption, tags (small chips with an add-a-tag chip), when and who,
// the project, the customer, the map and CompanyCam's comments are in an info sheet that slides up from the bottom
// (a side panel on wide screens), never a form under the photo.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'wouter';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronLeft, ChevronRight, Columns2, Download, Info, Layers, MapPin, MessageSquarePlus, MessageSquare, PenLine, Plus, RotateCcw, Share, Tag, Trash2, X,
} from 'lucide-react';
import type { Markup, PhotoView } from '@shared/photos';
import { useToast } from '@/hooks/use-toast';
import { del, patch, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { EditIcon } from '@/components/ds/edit-icon';
import { iosMotion } from '@/components/ds/motion';
import { MarkupEditor } from './markup';
import { dismissUploadNotice } from './upload-notice';
import { PhotoPublish, useCanPublishPhoto } from './PhotoPublish';
import { errText, invalidatePhotos, useFacets, usePhotoAccess, when } from './data';

interface PhotoDetail extends PhotoView { streetAddress: string | null; markup: Markup | null; extra: { comments?: Array<{ author: string | null; text: string; at: string | null } | string> } }

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function PhotoViewer({ photos, index, onIndex, onClose, total, opener, planMode = false }: { planMode?: boolean; opener?: HTMLButtonElement | null; photos: PhotoView[]; index: number; onIndex: (i: number) => void; onClose: () => void; total?: number }) {
  useLayoutEffect(dismissUploadNotice, []);
  const p = photos[index]!;
  const qc = useQueryClient();
  const { toast } = useToast();
  const access = usePhotoAccess();
  const [current, setCurrent] = useState<PhotoView>(p);
  const mayPublish = useCanPublishPhoto() && !planMode && !!current.jobId && !current.deletedAt && !current.videoType;
  const [publish, setPublish] = useState<PhotoView>();
  const [showOriginal, setShowOriginal] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [marking, setMarking] = useState(false);
  const dismissMarkupNotice = useRef<(() => void) | null>(null);
  const [sheet, setSheet] = useState<null | 'info' | 'tag'>(null);
  const [chrome, setChrome] = useState(true);
  const viewer = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const infoButton = useRef<HTMLButtonElement>(null);
  const restoreAction = useRef<HTMLButtonElement | null>(null);
  const openDetails = (kind: 'tag' | 'info', trigger: HTMLButtonElement | null) => {
    restoreAction.current = trigger;
    setChrome(true);
    setSheet(kind);
  };
  useLayoutEffect(() => {
    if (marking || sheet || publish) return;
    if (!chrome) {
      // Opacity and pointer-events alone still leave invisible actions in the Tab order.
      viewer.current?.focus({ preventScroll: true });
    } else if (restoreAction.current) {
      const action = restoreAction.current;
      restoreAction.current = null;
      (action.isConnected ? action : closeButton.current)?.focus({ preventScroll: true });
    }
  }, [chrome, marking, sheet, publish]);
  useEffect(() => { setCurrent(p); if (p.videoType) setChrome(true); setShowOriginal(false); setComparing(false); }, [p]);
  const detail = useQuery<PhotoDetail>({ enabled: !planMode, queryKey: [`/api/photos/${p.id}`] });
  const count = Math.max(total ?? 0, photos.length);
  const go = (d: number) => { const i = index + d; if (i >= 0 && i < photos.length) onIndex(i); };
  const changed = (np: PhotoView) => { setCurrent(np); void invalidatePhotos(qc); };
  const openMarkup = (event: React.MouseEvent<HTMLButtonElement>) => {
    restoreAction.current = event.currentTarget;
    // A quick return to editing can put the previous save notice over the canvas.
    dismissMarkupNotice.current?.();
    dismissMarkupNotice.current = null;
    setMarking(true);
  };
  const markupSaved = (photo: PhotoView, postNote: boolean) => {
    if (postNote) setPublish(photo);
    else dismissMarkupNotice.current = toast({ title: photo.hasMarkup ? 'Markup saved' : 'Markup removed' }).dismiss;
    setMarking(false);
    setShowOriginal(false);
    changed(photo);
    void qc.invalidateQueries({ queryKey: [`/api/photos/${photo.id}`] });
  };

  // Nothing behind the viewer scrolls (iOS Safari ignores a body-only lock, so the page root is locked too).
  useEffect(() => {
    const els = [document.documentElement, document.body];
    const before = els.map((el) => [el.style.overflow, el.style.overscrollBehavior] as const);
    for (const el of els) { el.style.overflow = 'hidden'; el.style.overscrollBehavior = 'none'; }
    return () => els.forEach((el, i) => { el.style.overflow = before[i]![0]; el.style.overscrollBehavior = before[i]![1]; });
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (marking || publish || (e.target as HTMLElement)?.closest('input, textarea, video')) return;
      if (e.key === 'ArrowRight') go(1);
      if (e.key === 'ArrowLeft') go(-1);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  const restoreOrDelete = async () => {
    try {
      if (current.deletedAt) { changed(await post<PhotoView>(`/api/photos/${current.id}/restore`)); toast({ title: 'Photo restored' }); return; }
      if (!window.confirm('Delete this photo? Admins can restore it later.')) return;
      await del(`/api/photos/${current.id}`);
      toast({ title: 'Photo deleted' });
      await invalidatePhotos(qc);
      onClose();
    } catch (err) { toast({ title: 'Not changed', description: errText(err), variant: 'destructive' }); }
  };
  const share = async () => {
    try {
      const blob = await (await fetch(current.urls.annotated && !showOriginal ? current.urls.annotated : current.urls.original, { credentials: 'same-origin' })).blob();
      const file = new File([blob], `${(current.caption || current.jobName || 'photo').replace(/[^\w .-]+/g, ' ').trim().slice(0, 60) || 'photo'}.${current.videoType?.split('/')[1] ?? 'jpg'}`, { type: blob.type || 'image/jpeg' });
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: current.caption ?? current.jobName ?? 'Photo' });
      else await navigator.share({ title: current.caption ?? 'Photo', url: window.location.href });
    } catch (err) { if ((err as Error)?.name !== 'AbortError') toast({ title: 'Not shared', description: errText(err), variant: 'destructive' }); }
  };
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const markup = detail.data?.id === current.id ? detail.data.markup : null;
  const sameShape = !planMode && !!current.urls.annotated && !!markup && !(markup.rotate ?? 0) && !markup.crop;
  const taken = new Date(current.takenAt);
  const description = [current.jobName || current.customerName, current.takenByName,
    current.tags.map(tag => '#' + tag).join(' ')].filter(Boolean).join(' · ');

  return (
    <DialogPrimitive.Root open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          aria-describedby={undefined}
          // Covers the phone's floating bar (D-51) and is the whole screen, not a dialog kept inside it.
          data-covers-bar=""
          data-full-height=""
          onEscapeKeyDown={(e) => { if (marking) { e.preventDefault(); return; } if (sheet) { e.preventDefault(); setSheet(null); } }}
          ref={viewer}
          onOpenAutoFocus={event => {
            event.preventDefault();
            viewer.current?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={event => {
            if (!opener?.isConnected) return;
            event.preventDefault();
            opener.focus({ preventScroll: true });
          }}
          onKeyDownCapture={event => {
            if (event.key === 'Tab' && !chrome && !marking && !sheet) {
              // A hardware keyboard should recover the controls after a touch hides them.
              event.preventDefault();
              restoreAction.current = closeButton.current;
              setChrome(true);
            }
          }}
          className="fixed inset-0 z-[100] flex select-none bg-black text-white outline-none md:flex-row"
          // The phone rule that keeps dialogs inside the screen (index.css) does not apply: this one is the screen.
          style={{ maxHeight: 'none', overflow: 'hidden', overscrollBehavior: 'none' }}
          data-testid="photo-viewer"
        >
          <DialogButtonScope.Provider value>
          <DialogPrimitive.Title className="sr-only">Photo {index + 1} of {count}</DialogPrimitive.Title>
          <div className="relative min-w-0 flex-1 overflow-hidden" inert={marking}>
            {current.videoType ? (
              <video key={current.id} controls playsInline preload="metadata" data-testid="video-photo-full"
                className="absolute w-full object-contain" poster={current.urls.display} src={current.urls.original}
                style={{ top: 'var(--shell-header-height)', height: 'calc(100% - var(--shell-header-height) - env(safe-area-inset-bottom) - 120px)' }} />
            ) : <Stage
              photos={photos} index={index} current={current} showOriginal={showOriginal} onGo={go} onClose={onClose}
              onTap={() => { if (sheet) setSheet(null); else setChrome((c) => !c); }}
              onSwipeUp={() => { if (!planMode) openDetails('info', infoButton.current); }}
            />}
            {comparing && sameShape && <Compare before={current.urls.display} after={current.urls.annotated!} onDone={() => setComparing(false)} />}

            {/* Top bar: close, the date and where we are, share and download. */}
            <div
              inert={!chrome}
              className={cn('pointer-events-none absolute inset-x-0 top-0 z-10 bg-gradient-to-b from-black/70 via-black/30 to-transparent pb-6 motion-safe:transition-opacity duration-200 focus-within:transition-none', !chrome && 'opacity-0')}
            >
              <div className={cn('top-row gap-1 px-2', planMode ? 'grid grid-cols-[1fr_auto_1fr]' : 'flex', chrome && 'pointer-events-auto')}>
                <Button surface="media-tool" ref={closeButton} onClick={onClose} aria-label="Close" data-testid="button-close-viewer"><X aria-hidden /></Button>
                <div className="min-w-0 flex-1 text-center leading-tight">
                  <div className="truncate text-[15px] font-semibold" data-testid="text-viewer-date">{taken.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}</div>
                  <div className="truncate text-[12px] text-white/70">
                    {taken.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })} · <span data-testid="text-viewer-position">{index + 1} of {count}</span>
                  </div>
                </div>
                {!planMode && canShare && <Button surface="media-tool" onClick={share} aria-label="Share" data-testid="button-share-photo"><Share aria-hidden /></Button>}
                {!planMode && <Button surface="media-tool" asChild>
                  <a tabIndex={0} href={`${current.urls.original}${current.urls.original.includes('?') ? '&' : '?'}download=1`} aria-label="Download" title="Download the original" data-testid="button-download-photo"><Download aria-hidden /></a>
                </Button>}
              </div>
            </div>

            {/* Keep the swipe gesture discoverable on touch screens. */}
            <Button variant="media" size="row" iconOnly="always" className={cn('absolute left-2 top-1/2 z-10 -translate-y-1/2 [&_svg]:size-5', (!chrome || index === 0) && 'invisible')} onClick={() => go(-1)} disabled={index === 0} aria-label="Previous photo" data-testid="button-prev-photo"><ChevronLeft className="size-5" /></Button>
            <Button variant="media" size="row" iconOnly="always" className={cn('absolute right-2 top-1/2 z-10 -translate-y-1/2 [&_svg]:size-5', (!chrome || index >= photos.length - 1) && 'invisible')} onClick={() => go(1)} disabled={index === photos.length - 1} aria-label="Next photo" data-testid="button-next-photo"><ChevronRight className="size-5" /></Button>

            {/* Bottom: the caption and project in one or two lines, then the toolbar of small icons. */}
            <div
              inert={!chrome || !!sheet}
              className={cn('pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/75 via-black/40 to-transparent pt-10 motion-safe:transition-opacity duration-200 focus-within:transition-none', (!chrome || sheet) && 'opacity-0')}
              style={{ paddingBottom: 'max(0.375rem, env(safe-area-inset-bottom))' }}
            >
              {planMode && current.caption && <p className="mx-auto line-clamp-2 max-w-xl px-4 text-center text-small [overflow-wrap:anywhere]">{current.caption}</p>}
              {!planMode && (current.caption?.trim() || description) && <Button surface="cell" type="button" tabIndex={0}
                className={cn('mx-auto mb-1 block max-w-[min(36rem,calc(100%-2rem))] text-center', chrome && !sheet && 'pointer-events-auto')}
                onClick={event => openDetails('info', event.currentTarget)} data-testid="viewer-caption"
              >
                {current.caption && <span className="line-clamp-2 text-[14px] leading-[18px] text-white" data-testid="text-viewer-caption">{current.caption}</span>}
                {description && <span className="block truncate text-[12px] leading-4 text-white/65">{description}</span>}
              </Button>}
              {current.deletedAt && <div className="mb-1 text-center"><span className="rounded-full bg-red-500/90 px-2 py-0.5 text-[11px] font-semibold">Deleted</span></div>}
              <div className={cn('mx-auto flex max-w-md items-center justify-around px-1 sm:px-2', chrome && !sheet && 'pointer-events-auto')} role="toolbar" aria-label="Photo actions" data-testid="viewer-toolbar">
                {current.canEdit && !current.videoType && <Button surface="media-caption" type="button" tabIndex={0} onClick={openMarkup} data-testid="button-markup">{current.hasMarkup ? <EditIcon /> : <PenLine />}<span>{current.hasMarkup ? 'Edit' : 'Mark up'}</span></Button>}
                {mayPublish && <Button surface="media-caption" type="button" tabIndex={0} onClick={event => {
                  dismissMarkupNotice.current?.();
                  restoreAction.current = event.currentTarget;
                  setPublish(current);
                }} aria-label="Publish to project notes" data-testid="button-publish-photo">
                  <MessageSquarePlus /><span>Publish</span>
                </Button>}
                {!planMode && <Button surface="media-caption" type="button" tabIndex={0} onClick={event => openDetails('tag', event.currentTarget)} data-testid="button-photo-tags"><Tag /><span>Tags</span></Button>}
                {!planMode && <Button surface="media-caption" type="button" tabIndex={0} ref={infoButton} onClick={event => openDetails('info', event.currentTarget)} aria-pressed={sheet === 'info'} data-testid="button-photo-info"><Info /><span>Info</span></Button>}
                {current.urls.annotated && (
                  <Button surface="media-caption" type="button" tabIndex={0} onClick={() => setShowOriginal((s) => !s)} aria-pressed={showOriginal} data-testid="button-show-original"><Layers /><span>{showOriginal ? 'Markup' : 'Original'}</span></Button>
                )}
                {sameShape && <Button surface="media-caption" type="button" tabIndex={0} onClick={() => setComparing((c) => !c)} aria-pressed={comparing} data-testid="button-compare"><Columns2 /><span>Compare</span></Button>}
                {!planMode && access.admin && (
                  <Button surface="media-caption" type="button" tabIndex={0} className={cn(!current.deletedAt && 'text-red-400')} onClick={restoreOrDelete} data-testid={current.deletedAt ? 'button-restore-photo' : 'button-delete-photo'}>
                    {current.deletedAt ? <><RotateCcw /><span>Restore</span></> : <><Trash2 /><span>Delete</span></>}
                  </Button>
                )}
              </div>
            </div>
          </div>

          {sheet && <InfoSheet photo={current} loading={detail.isPending} detail={detail.data?.id === current.id ? detail.data : undefined} focusTag={sheet === 'tag'} onChanged={changed} onClose={() => setSheet(null)} onNavigate={onClose} />}
          {publish && <PhotoPublish photo={publish} onClose={() => setPublish(undefined)} />}
          {marking && <MarkupEditor photo={current} canPublish={mayPublish} onClose={() => setMarking(false)} onSaved={markupSaved} />}
          </DialogButtonScope.Provider>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

// ---------- The stage: swipe, pinch, double-tap, swipe down ----------

interface G {
  pointers: Map<number, { x: number; y: number }>;
  mode: 'none' | 'pending' | 'x' | 'y' | 'up' | 'pan' | 'pinch';
  startX: number; startY: number; startT: number;
  dx: number; dy: number;
  scale: number; tx: number; ty: number;
  pinch?: { d: number; mx: number; my: number; scale: number; tx: number; ty: number };
  lastTap: { t: number; x: number; y: number } | null;
  tapTimer: number | null;
  moved: boolean;
}

function Stage({ photos, index, current, showOriginal, onGo, onClose, onTap, onSwipeUp }: {
  photos: PhotoView[]; index: number; current: PhotoView; showOriginal: boolean; onGo: (d: number) => void; onClose: () => void; onTap: () => void; onSwipeUp: () => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const zoomEl = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLDivElement>(null);
  const [zoomed, setZoomed] = useState(false);
  const g = useRef<G>({ pointers: new Map(), mode: 'none', startX: 0, startY: 0, startT: 0, dx: 0, dy: 0, scale: 1, tx: 0, ty: 0, lastTap: null, tapTimer: null, moved: false });
  const cb = useRef({ onGo, onClose, onTap, onSwipeUp });
  cb.current = { onGo, onClose, onTap, onSwipeUp };
  const hasPrev = index > 0;
  const hasNext = index < photos.length - 1;
  const edges = useRef({ hasPrev, hasNext });
  edges.current = { hasPrev, hasNext };

  const paint = (animate: boolean) => {
    const settle = animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timing = settle ? `${iosMotion.centered.enter}ms ${iosMotion.easeOut}` : '';
    const s = g.current;
    if (track.current) {
      track.current.style.transition = settle ? `transform ${timing}` : 'none';
      track.current.style.transform = `translate3d(${s.dx}px, 0, 0)`;
    }
    if (zoomEl.current) {
      zoomEl.current.style.transition = settle ? `transform ${timing}` : 'none';
      const down = s.dy > 0 ? s.dy : 0;
      const shrink = 1 - Math.min(0.25, down / 1600);
      zoomEl.current.style.transform = `translate3d(${s.tx}px, ${s.ty + down}px, 0) scale(${s.scale * shrink})`;
    }
    if (shade.current) {
      shade.current.style.transition = settle ? `opacity ${timing}` : 'none';
      shade.current.style.opacity = String(1 - Math.min(0.85, Math.max(0, s.dy) / 400));
    }
  };
  const reset = (animate: boolean) => { const s = g.current; s.dx = 0; s.dy = 0; s.scale = 1; s.tx = 0; s.ty = 0; setZoomed(false); paint(animate); };
  // Commit the index immediately. Offset the rebased slides by the distance
  // still on screen, including a partially completed swipe, then settle to zero.
  const lastIndex = useRef(index);
  useLayoutEffect(() => {
    const delta = index - lastIndex.current;
    lastIndex.current = index;
    const el = track.current!;
    const rect = stage.current!.getBoundingClientRect();
    const offset = el.getBoundingClientRect().left - rect.left;
    const from = clamp(offset + delta * rect.width, -rect.width, rect.width);
    const s = g.current;
    if (s.tapTimer) window.clearTimeout(s.tapTimer);
    s.lastTap = null;
    s.tapTimer = null;
    reset(false);
    if (Math.abs(delta) === 1 && Math.abs(from) > 0.5 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.style.transform = `translate3d(${from}px, 0, 0)`;
      // Establish the correct starting frame once per navigation, never per pointer move.
      el.getBoundingClientRect();
      paint(true);
    }
    const slide = zoomEl.current;
    return () => {
      if (s.tapTimer) window.clearTimeout(s.tapTimer);
      if (slide) {
        slide.style.transition = 'none';
        slide.style.transform = '';
      }
    };
  }, [index]); // eslint-disable-line react-hooks/exhaustive-deps

  const bounds = (scale: number) => {
    const r = stage.current?.getBoundingClientRect();
    const img = zoomEl.current?.querySelector('img[data-current]') as HTMLImageElement | null;
    if (!r || !img || !img.naturalWidth) return { x: 0, y: 0 };
    const fit = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
    const w = img.naturalWidth * fit * scale; const h = img.naturalHeight * fit * scale;
    return { x: Math.max(0, (w - r.width) / 2), y: Math.max(0, (h - r.height) / 2) };
  };
  const zoomTo = (scale: number, cx: number, cy: number, animate = true) => {
    const s = g.current;
    const r = stage.current!.getBoundingClientRect();
    // Keep the point under (cx, cy) where it is.
    const px = cx - r.left - r.width / 2; const py = cy - r.top - r.height / 2;
    const k = scale / s.scale;
    s.tx = px - (px - s.tx) * k; s.ty = py - (py - s.ty) * k; s.scale = scale;
    const b = bounds(scale);
    s.tx = clamp(s.tx, -b.x, b.x); s.ty = clamp(s.ty, -b.y, b.y);
    if (scale <= 1.001) { s.scale = 1; s.tx = 0; s.ty = 0; }
    setZoomed(s.scale > 1.001);
    paint(animate);
  };

  useEffect(() => {
    const el = stage.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const s = g.current;
      if (e.ctrlKey || Math.abs(e.deltaY) > Math.abs(e.deltaX)) zoomTo(clamp(s.scale * Math.exp(-e.deltaY / 300), 1, 5), e.clientX, e.clientY, false);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const down = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const s = g.current;
    stage.current?.setPointerCapture?.(e.pointerId);
    s.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (s.pointers.size === 2) {
      const [a, b] = [...s.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      s.mode = 'pinch';
      s.dx = 0; s.dy = 0;
      s.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, scale: s.scale, tx: s.tx, ty: s.ty };
      paint(true);
      return;
    }
    s.mode = s.scale > 1.001 ? 'pan' : 'pending';
    s.startX = e.clientX; s.startY = e.clientY; s.startT = performance.now(); s.moved = false;
  };
  const move = (e: React.PointerEvent) => {
    const s = g.current;
    const prev = s.pointers.get(e.pointerId);
    if (!prev) return;
    s.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (s.mode === 'pinch' && s.pinch && s.pointers.size >= 2) {
      const [a, b] = [...s.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const scale = clamp(s.pinch.scale * (d / s.pinch.d), 0.8, 6);
      const r = stage.current!.getBoundingClientRect();
      const mx = (a.x + b.x) / 2 - r.left - r.width / 2; const my = (a.y + b.y) / 2 - r.top - r.height / 2;
      const m0x = s.pinch.mx - r.left - r.width / 2; const m0y = s.pinch.my - r.top - r.height / 2;
      const k = scale / s.pinch.scale;
      s.scale = scale; s.tx = mx - (m0x - s.pinch.tx) * k; s.ty = my - (m0y - s.pinch.ty) * k;
      s.moved = true;
      paint(false);
      return;
    }
    const dx = e.clientX - s.startX; const dy = e.clientY - s.startY;
    if (Math.hypot(dx, dy) > 8) s.moved = true;
    if (s.mode === 'pan') {
      s.tx += e.clientX - prev.x; s.ty += e.clientY - prev.y;
      const b = bounds(s.scale);
      s.tx = clamp(s.tx, -b.x - 40, b.x + 40); s.ty = clamp(s.ty, -b.y - 40, b.y + 40);
      paint(false);
      return;
    }
    if (s.mode === 'pending' && s.moved) {
      s.mode = Math.abs(dx) > Math.abs(dy) ? 'x' : dy > 0 ? 'y' : 'up';
      if (s.mode === 'x') {
        // A second drag takes over at the track's current visual position.
        s.dx = track.current!.getBoundingClientRect().left - stage.current!.getBoundingClientRect().left;
      }
    }
    if (s.mode === 'up') { s.dy = dy; return; }
    if (s.mode === 'x') {
      // Rubber band at the first and last photo.
      const blocked = (dx > 0 && !edges.current.hasPrev) || (dx < 0 && !edges.current.hasNext);
      s.dx += (e.clientX - prev.x) / (blocked ? 3 : 1);
      paint(false);
    } else if (s.mode === 'y') {
      s.dy = dy;
      paint(false);
    }
  };
  const up = (e: React.PointerEvent) => {
    const s = g.current;
    if (!s.pointers.has(e.pointerId)) return;
    s.pointers.delete(e.pointerId);
    if (s.mode === 'pinch') {
      if (s.pointers.size === 1) { const [rest] = [...s.pointers.values()]; s.mode = 'pan'; s.startX = rest!.x; s.startY = rest!.y; }
      else s.mode = 'none';
      if (s.scale <= 1.02) reset(true);
      else { const r = stage.current!.getBoundingClientRect(); zoomTo(Math.min(s.scale, 5), r.left + r.width / 2 + 0, r.top + r.height / 2, true); setZoomed(true); }
      return;
    }
    if (s.pointers.size) return;
    const dt = Math.max(1, performance.now() - s.startT);
    const w = stage.current?.getBoundingClientRect().width ?? window.innerWidth;
    const mode = s.mode;
    s.mode = 'none';
    if (mode === 'x') {
      const travel = e.clientX - s.startX;
      const fast = Math.abs(travel) / dt > 0.45;
      const dir = travel < 0 ? 1 : -1;
      const can = dir === 1 ? edges.current.hasNext : edges.current.hasPrev;
      if (e.type !== 'pointercancel' && can && (Math.abs(travel) > w * 0.25 || (fast && Math.abs(travel) > 30))) {
        cb.current.onGo(dir);
      } else { s.dx = 0; paint(true); }
      return;
    }
    if (mode === 'up') {
      // Swipe up shows the details, as in Photos.
      if (s.dy < -50) cb.current.onSwipeUp();
      s.dy = 0;
      return;
    }
    if (mode === 'y') {
      if (s.dy > 110 || (s.dy > 40 && s.dy / dt > 0.5)) { cb.current.onClose(); return; }
      s.dy = 0; paint(true);
      return;
    }
    if (mode === 'pan') {
      const b = bounds(s.scale);
      s.tx = clamp(s.tx, -b.x, b.x); s.ty = clamp(s.ty, -b.y, b.y);
      paint(true);
      if (s.moved) return;
    }
    if (s.moved) return;
    // A tap: a second one soon after zooms in (or back out); a single one shows or hides the bars.
    const now = performance.now();
    if (s.lastTap && now - s.lastTap.t < 300 && Math.hypot(e.clientX - s.lastTap.x, e.clientY - s.lastTap.y) < 30) {
      if (s.tapTimer) window.clearTimeout(s.tapTimer);
      s.tapTimer = null; s.lastTap = null;
      if (s.scale > 1.001) reset(true); else zoomTo(2.5, e.clientX, e.clientY);
      return;
    }
    s.lastTap = { t: now, x: e.clientX, y: e.clientY };
    s.tapTimer = window.setTimeout(() => { s.tapTimer = null; cb.current.onTap(); }, 260);
  };

  const slides = [index - 1, index, index + 1].filter((i) => i >= 0 && i < photos.length);
  return (
    <div
      ref={stage}
      className="absolute inset-0 overflow-hidden"
      style={{ touchAction: 'none' }}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      data-testid="photo-viewer-stage" data-zoomed={zoomed || undefined}
    >
      <div ref={shade} className="absolute inset-0 bg-black" />
      <div ref={track} className="absolute inset-0 will-change-transform">
        {slides.map((i) => {
          const isCurrent = i === index;
          // `current` (edits made in the viewer) catches up with a new index one render later: never key two slides alike.
          const ph = isCurrent && current.id === photos[i]!.id ? current : photos[i]!;
          const annotated = !!ph.urls.annotated && !(isCurrent && showOriginal);
          // Zoomed in: the full-size copy (the marked-up render is already full size).
          const src = annotated ? ph.urls.annotated! : isCurrent && zoomed ? ph.urls.original : ph.urls.display;
          return (
            <div key={ph.id} className="absolute inset-0" style={{ transform: `translateX(${(i - index) * 100}%)` }}>
              <div ref={isCurrent ? zoomEl : undefined} className="absolute inset-0 will-change-transform" style={{ transformOrigin: '50% 50%' }}>
                <FullImage
                  key={src} thumb={ph.urls.thumb} src={src} alt={ph.caption ?? 'Photo'} current={isCurrent}
                  testId={isCurrent ? 'img-photo-full' : undefined} variant={annotated ? 'annotated' : 'display'}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The thumbnail at once (already cached from the grid), the sharp copy over it once loaded. */
function FullImage({ thumb, src, alt, current, testId, variant }: { thumb: string; src: string; alt: string; current: boolean; testId?: string; variant: string }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <>
      {!loaded && <img src={thumb} alt="" aria-hidden className="absolute inset-0 size-full object-contain blur-[2px]" draggable={false} />}
      <img
        src={src} alt={alt} draggable={false} onLoad={() => setLoaded(true)} decoding="async"
        className={cn('absolute inset-0 size-full object-contain transition-opacity duration-150', loaded ? 'opacity-100' : 'opacity-0')}
        data-current={current || undefined} data-testid={testId} data-variant={variant}
      />
    </>
  );
}

/** Before and after: the original on the left of a handle you drag, the marked-up copy on the right. */
function Compare({ before, after, onDone }: { before: string; after: string; onDone: () => void }) {
  const [at, setAt] = useState(0.5);
  const box = useRef<HTMLDivElement>(null);
  const drag = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    setAt(clamp((e.clientX - r.left) / r.width, 0, 1));
  };
  return (
    <div
      ref={box} className="absolute inset-0 z-[5] bg-black" style={{ touchAction: 'none' }} data-testid="photo-compare"
      onPointerDown={(e) => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); drag(e); }}
      onPointerMove={(e) => { if (e.buttons || e.pointerType !== 'mouse') drag(e); }}
    >
      <img src={after} alt="Marked up" className="absolute inset-0 size-full object-contain" draggable={false} />
      <img src={before} alt="Original" className="absolute inset-0 size-full object-contain" style={{ clipPath: `inset(0 ${(1 - at) * 100}% 0 0)` }} draggable={false} />
      <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-white/90 shadow" style={{ left: `${at * 100}%` }}>
        <span className="absolute left-1/2 top-1/2 flex size-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white text-black shadow"><Columns2 className="size-4" /></span>
      </div>
      <span className="pointer-events-none absolute left-3 top-24 rounded-full bg-black/55 px-2 py-0.5 text-[11px]">Before</span>
      <span className="pointer-events-none absolute right-3 top-24 rounded-full bg-black/55 px-2 py-0.5 text-[11px]">After</span>
      <Button type="button" variant="media" size="sm" tabIndex={0} className="absolute bottom-24 left-1/2 -translate-x-1/2" onPointerDown={(e) => e.stopPropagation()} onClick={onDone} data-testid="button-compare-done">Done</Button>
    </div>
  );
}

// ---------- Info sheet ----------

function InfoSheet({ photo, detail, loading, focusTag, onChanged, onClose, onNavigate }: {
  photo: PhotoView; detail?: PhotoDetail; loading: boolean; focusTag: boolean; onChanged: (p: PhotoView) => void; onClose: () => void; onNavigate: () => void;
}) {
  const hasPin = photo.lat != null && Math.abs(photo.lat) <= 90 && photo.lng != null && Math.abs(photo.lng) <= 180
    && (photo.lat !== 0 || photo.lng !== 0);
  // Viewing thumbnails, swiping through the viewer and editing tags must not send GPS.
  const lookupId = !focusTag && hasPin && detail && !detail.streetAddress && !detail.deletedAt ? detail.id : null;
  const [readyId, setReadyId] = useState<string | null>(null);
  useEffect(() => {
    setReadyId(null);
    if (!lookupId) return;
    const timer = setTimeout(() => setReadyId(lookupId), 350);
    return () => clearTimeout(timer);
  }, [lookupId]);
  const lookup = useQuery<{ streetAddress: string | null; approximate: boolean }>({
    queryKey: ['photo-street-address', lookupId],
    queryFn: () => post(`/api/photos/${lookupId}/street-address`),
    enabled: !!lookupId && readyId === lookupId,
    retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false, staleTime: 86_400_000,
  });
  const address = detail?.streetAddress || lookup.data?.streetAddress;
  const finding = loading || (!!lookupId && lookup.isPending);
  const mapQuery = hasPin ? `${photo.lat},${photo.lng}` : address && encodeURIComponent(address.replace(/\n/g, ', '));
  const mapUrl = mapQuery ? `https://www.google.com/maps/search/?api=1&query=${mapQuery}` : null;
  const comments = (detail?.extra?.comments ?? []).map((c) => (typeof c === 'string' ? { author: null, text: c, at: null } : c));
  const startY = useRef<number | null>(null);
  const [drag, setDrag] = useState(0);
  const projectHref = photo.jobId ? `/photos/job-${photo.jobId}` : photo.customerId ? `/photos/customer-${photo.customerId}` : '/photos/none';
  return (
    <div
      className={cn(
        'absolute inset-x-0 bottom-0 z-20 flex max-h-[64dvh] flex-col rounded-t-[18px] bg-surface text-ink shadow-[0_-8px_30px_rgba(0,0,0,0.35)] motion-safe:animate-in motion-safe:slide-in-from-bottom',
        'md:static md:inset-auto md:max-h-none md:w-[340px] md:shrink-0 md:rounded-none md:border-l md:border-line md:shadow-none md:motion-safe:slide-in-from-right',
      )}
      style={{
        transform: drag ? `translateY(${drag}px)` : undefined,
        paddingBottom: 'env(safe-area-inset-bottom)',
        animationDuration: 'var(--pt-panel-enter)', animationTimingFunction: 'var(--pt-ease-out)',
        transition: drag ? 'none' : 'transform var(--pt-results-enter) var(--pt-ease-out)',
      }}
      data-testid="photo-details"
    >
      {/* Grab here to pull the sheet down. */}
      <div
        className="flex shrink-0 cursor-grab items-center gap-2 px-4 pb-1 pt-2 md:pt-3" style={{ touchAction: 'none' }}
        onPointerDown={(e) => { startY.current = e.clientY; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); }}
        onPointerMove={(e) => { if (startY.current != null) setDrag(Math.max(0, e.clientY - startY.current)); }}
        onPointerUp={() => { if (drag > 80) onClose(); setDrag(0); startY.current = null; }}
        onPointerCancel={() => { setDrag(0); startY.current = null; }}
      >
        <span aria-hidden className="absolute left-1/2 top-1.5 h-1 w-9 -translate-x-1/2 rounded-full bg-ink-muted/35 md:hidden" />
        <div className="min-w-0 flex-1 pt-1.5">
          <div className="truncate text-[15px] font-semibold" data-testid="text-photo-when">{when(photo.takenAt)}</div>
          <div className="truncate text-[12px] text-ink-muted">{[photo.takenByName, photo.source === 'companycam' ? 'Imported' : null].filter(Boolean).join(' · ') || 'Photo'}</div>
        </div>
        <Button size="sm" iconOnly="always" variant="outline" autoFocus={!focusTag || !photo.canEdit} onClick={onClose} onPointerDown={(e) => e.stopPropagation()} className="mt-1" aria-label="Close details" data-testid="button-close-info"><X className="size-4" /></Button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 pb-4 pt-1">
        {photo.deletedAt && <span className="inline-block rounded-md bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">Deleted</span>}
        <CaptionField photo={photo} onChanged={onChanged} />
        <TagChips photo={photo} onChanged={onChanged} autoFocus={focusTag} />
        <div className="divide-y divide-line overflow-hidden rounded-xl bg-surface-sunk/70 text-[14px]">
          {(photo.jobId || photo.customerId) && (
            <InfoRow label="Photo folder">
              <Link href={projectHref} className="font-medium text-brand hover:underline" onClick={onNavigate} data-testid="link-photo-project">{photo.jobName ?? photo.customerName}</Link>
            </InfoRow>
          )}
          {photo.jobId && !photo.videoType && !photo.deletedAt && <AskEngineering jobId={photo.jobId} photoId={photo.id} />}
          {photo.jobId && (
            <InfoRow label="Job">
              <Link href={`/projects/${photo.jobId}?tab=photos`} className="text-brand hover:underline" onClick={onNavigate} data-testid="link-photo-job">Open job</Link>
            </InfoRow>
          )}
          {photo.customerId && (
            <InfoRow label="Customer">
              <Link href={`/customers/${photo.customerId}?tab=photos`} className="text-brand hover:underline" onClick={onNavigate} data-testid="link-photo-customer">{photo.customerName}</Link>
            </InfoRow>
          )}
          <InfoRow label={hasPin ? "Photo location" : "Address"} wrap>
            {finding ? <span className="text-ink-muted">Finding address…</span> : mapUrl ? (
              <a href={mapUrl} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-start justify-end gap-1.5 text-brand hover:underline" data-testid="link-photo-map">
                <MapPin className="mt-0.5 size-4 shrink-0" />
                <span className="min-w-0 whitespace-pre-line [overflow-wrap:anywhere]">
                  {address || 'Address unavailable'}
                  {!address && <span className="block text-xs">View pin on map</span>}
                </span>
              </a>
            ) : <span className="text-ink-muted">Address unavailable</span>}
            {address && lookup.data?.approximate && (
              <span className="mt-0.5 block text-xs text-ink-muted">
                Approximate · <a className="underline" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>
              </span>
            )}
          </InfoRow>
          {photo.width && photo.height && <InfoRow label="Size"><span className="text-ink-muted">{photo.width} × {photo.height}</span></InfoRow>}
        </div>
        {comments.length > 0 && (
          <div data-testid="photo-comments">
            <div className="mb-1 flex items-center gap-1.5 text-[12px] font-medium text-ink-muted"><MessageSquare className="size-3.5" /> Imported comments</div>
            <ul className="space-y-1.5">
              {comments.map((c, i) => (
                <li key={i} className="rounded-xl bg-surface-sunk/70 px-3 py-2 text-[13px]">
                  <div className="text-[12px] text-ink-muted">{[c.author, c.at ? when(c.at) : null].filter(Boolean).join(' · ')}</div>
                  <div className="whitespace-pre-wrap">{c.text}</div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

function InfoRow({ label, children, wrap }: { label: string; children: ReactNode; wrap?: boolean }) {
  return (
    <div className="flex min-h-10 items-center justify-between gap-3 px-3 py-2">
      <span className="shrink-0 text-ink-muted">{label}</span>
      <span className={cn('min-w-0 text-right', !wrap && 'truncate')}>{children}</span>
    </div>
  );
}

function CaptionField({ photo, onChanged }: { photo: PhotoView; onChanged: (p: PhotoView) => void }) {
  const { toast } = useToast();
  const [value, setValue] = useState(photo.caption ?? '');
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { setValue(photo.caption ?? ''); }, [photo.id, photo.caption]);
  // Grows with the text, like Notes.
  useLayoutEffect(() => { const el = ref.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight + el.offsetHeight - el.clientHeight, 160)}px`; } }, [value]);
  if (!photo.canEdit) return <p className="whitespace-pre-wrap text-[15px]" data-testid="text-photo-caption">{photo.caption || <span className="text-ink-muted">No caption</span>}</p>;
  const save = async () => {
    if (value.trim() === (photo.caption ?? '')) return;
    setSaving(true);
    try { onChanged(await patch<PhotoView>(`/api/photos/${photo.id}`, { caption: value.trim() || null })); toast({ title: 'Caption saved' }); } catch (err) { toast({ title: 'Not saved', description: errText(err), variant: 'destructive' }); } finally { setSaving(false); }
  };
  return (
    <div className="relative">
      <Textarea
        ref={ref} id={`caption-${photo.id}`} value={value} onChange={(e) => setValue(e.target.value)} onBlur={save} maxLength={2000} rows={1}
        placeholder="Add a caption" aria-label="Caption"
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void save(); } }}
        className="block min-h-0 resize-none leading-[22px]"
        data-testid="input-photo-caption"
      />
      {saving && <span className="absolute right-2 top-2 text-[11px] text-ink-muted">Saving…</span>}
    </div>
  );
}

/** Tags as small chips; the last chip is a text field for a new one, with the company's tags as suggestions. */
function TagChips({ photo, onChanged, autoFocus }: { photo: PhotoView; onChanged: (p: PhotoView) => void; autoFocus?: boolean }) {
  const { toast } = useToast();
  const { data: facets } = useFacets();
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(!!autoFocus);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (autoFocus) input.current?.focus(); }, [autoFocus]);
  const save = async (tags: string[]) => {
    try { onChanged(await patch<PhotoView>(`/api/photos/${photo.id}`, { tags })); } catch (err) { toast({ title: 'Tags not saved', description: errText(err), variant: 'destructive' }); }
  };
  const add = (raw = text) => {
    const t = raw.trim().replace(/^#/, '').toLowerCase();
    setText('');
    if (t && !photo.tags.includes(t)) void save([...photo.tags, t]);
  };
  const suggestions = useMemo(
    () => (facets?.tags ?? []).map((t) => t.tag).filter((t) => !photo.tags.includes(t) && (!text || t.includes(text.trim().toLowerCase()))).slice(0, 8),
    [facets, photo.tags, text],
  );
  const chip = 'inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[13px] leading-none';
  return (
    <div data-testid="photo-tags">
      <div className="flex flex-wrap items-center gap-1.5">
        {photo.tags.map((t) => (
          <span key={t} className={cn(chip, 'bg-brand-soft text-brand-ink', photo.canEdit && 'pr-1')} data-testid={`tag-${t}`}>
            <Tag className="size-3 opacity-70" />{t}
            {photo.canEdit && (
              <Button surface="remove" type="button" tabIndex={0} onClick={() => save(photo.tags.filter((x) => x !== t))} aria-label={`Remove tag ${t}`} className="size-5 hover:bg-black/10" data-tap="inline"><X className="size-3" /></Button>
            )}
          </span>
        ))}
        {!photo.tags.length && !photo.canEdit && <span className="text-[13px] text-ink-muted">No tags</span>}
        {photo.canEdit && (
          <form className={cn(chip, fieldClass, 'kit-filter max-w-full pl-2 pr-0.5 text-ink-muted')} onSubmit={(e) => { e.preventDefault(); add(); }}>
            <Plus className="size-3.5 shrink-0" />
            <Input variant="embedded"
              ref={input} value={text} onChange={(e) => setText(e.target.value)} onFocus={() => setFocused(true)} onBlur={() => setTimeout(() => setFocused(false), 150)}
              placeholder="Add tag" maxLength={40} aria-label="Add a tag" enterKeyHint="done"
              className="h-6 text-ink placeholder:text-ink-muted" style={{ width: `${Math.max(5.5, text.length * 0.6 + 1.5)}rem`, maxWidth: '12rem' }}
              data-testid="input-photo-tag"
            />
            {text.trim() && <Button type="submit" size="inline" inset="compact" data-tap="inline" className="shrink-0" data-testid="button-add-tag">Add</Button>}
          </form>
        )}
      </div>
      {photo.canEdit && (focused || text) && suggestions.length > 0 && (
        <div className="no-scrollbar -mx-4 mt-2 flex gap-1.5 overflow-x-auto px-4" data-testid="tag-suggestions">
          {suggestions.map((t) => (
            <Button surface="status" type="button" tabIndex={0} key={t} onMouseDown={(e) => e.preventDefault()} onClick={() => add(t)} className={cn(chip, 'shrink-0 border border-line text-ink-muted hover:text-ink')} data-testid={`suggest-tag-${t}`}>{t}</Button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Renders children into document.body (for overlays that must sit above the shell). */
export function BodyPortal({ children }: { children: ReactNode }) {
  return typeof document === 'undefined' ? null : createPortal(children, document.body);
}
