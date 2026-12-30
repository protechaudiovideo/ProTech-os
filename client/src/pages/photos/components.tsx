import { SearchField } from '@/components/ui/search-field';
// Photos UI pieces shared by the job tab, the customer tab and the Photos page (docs/features/photos.md):
// the timeline (grouped by day, newest first), selection with saving and move, the "Take photos" button with
// its job picker, and the upload queue dock. The full-screen viewer is in viewer.tsx, the data hooks in data.ts.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { InAppCamera } from './Camera';
import { PhotoPublish, useCanPublishPhoto } from './PhotoPublish';
import type { CaptureDetails } from './prepare';
import { SavePhotos } from './SavePhotos';
import type * as React from 'react';
import { useLocation } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Camera, Check, CloudUpload, Download, FolderInput, ImagePlus, MapPin, PenLine, Play, RotateCcw, Trash2, X,
} from 'lucide-react';
import type { PhotoView } from '@shared/photos';
import { Button } from '@/components/ui/button';
import { ClientResult } from '@/components/ds/client-result';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Input } from '@/components/ui/input';
import { compareNames } from '@/components/alphabet-index';
import { OverlayLayersProvider, useOverlayLayers } from '@/components/ui/overlay-layers';
import { useToast } from '@/hooks/use-toast';
import { post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { type PhotoProject, type ProjectPage, usePhotoProjects, dayKey, dayLabel, errText, invalidatePhotos, usePhotoAccess, usePhotoList, when } from './data';
import { PhotoViewer } from './viewer';
import { addPhotos, onUploaded, queuePhotos, remove, retry, retryAll, startQueue, useUploadQueue, type QueueItem } from './queue';

// ---------- Access and data (data.ts) ----------

export { invalidatePhotos, useFacets, usePhotoAccess, usePhotoList, when, type Facets } from './data';
export { PhotoViewer } from './viewer';

// ---------- Timeline ----------

const MAX_SELECTION = 500;
const photoCount = (n: number) => `${n} photo${n === 1 ? '' : 's'}`;
const batchButton = 'min-w-0 flex-1 gap-1 aria-disabled:pointer-events-none aria-disabled:opacity-50';

/**
 * Photos grouped by day, newest first: a tight grid of square thumbnails (edge to edge on phones, like Photos),
 * more loading as you scroll. Select several (or a day) to save, move to another Photos folder or delete.
 * `showJob` puts the project's name on each tile (the All photos view, where photos of many projects mix).
 */
export function PhotoTimeline({ params, folderKey, onFolderMoved, emptyText, showJob = false, testId = 'photo-timeline', toolbar, bleed = false }: {
  folderKey?: string; onFolderMoved?: (count: number, destination: PhotoProject) => void;
  params: Record<string, string | undefined>; emptyText: string; showJob?: boolean; testId?: string; toolbar?: React.ReactNode;
  /** Phones: the grid runs edge to edge (the page's 16px gutter is pulled back). Only where the page has that gutter. */
  bleed?: boolean;
}) {
  const q = usePhotoList(params);
  const qc = useQueryClient();
  const { toast } = useToast();
  const photos = useMemo(() => q.data?.pages.flatMap((p) => p.photos) ?? [], [q.data]);
  const total = q.data?.pages[0]?.total ?? 0;
  const [open, setOpen] = useState<number | null>(null);
  const viewerTrigger = useRef<HTMLButtonElement | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const groups = useMemo(() => {
    const out: Array<{ key: string; label: string; items: Array<{ p: PhotoView; index: number }> }> = [];
    photos.forEach((p, index) => {
      const k = dayKey(p.takenAt);
      let g = out[out.length - 1];
      if (!g || g.key !== k) { g = { key: k, label: dayLabel(p.takenAt), items: [] }; out.push(g); }
      g.items.push({ p, index });
    });
    return out;
  }, [photos]);
  // More photos load as the end of the grid comes near (the Load more button stays for keyboards and old phones).
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !q.hasNextPage || q.isFetchNextPageError || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting) && !q.isFetchingNextPage) void q.fetchNextPage({ cancelRefetch: false }); }, { rootMargin: '800px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [q.hasNextPage, q.isFetchingNextPage, q.isFetchNextPageError, photos.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const permissions = q.data?.pages[0]?.permissions;
  const canSelect = params.deleted !== '1' && params.deleted !== 'true';
  const [gathering, setGathering] = useState(false);
  const [action, setAction] = useState<'save' | 'move' | 'delete' | null>(null);
  const [deleting, setDeleting] = useState(false);
  const generation = useRef(0);
  const reset = () => {
    generation.current++;
    setGathering(false);
    setAction(null);
    setSelecting(false);
    setSelected(new Set());
  };
  const scope = JSON.stringify(params);
  useEffect(() => {
    reset();
    return () => { generation.current++; };
  }, [scope]);

  // Only act on photos still in this result, even after a background refresh.
  const chosen = useMemo(() => Array.from(new Map(photos.filter(p => selected.has(p.id)).map(p => [p.id, p])).values()), [photos, selected]);
  const ids = useMemo(() => chosen.map(p => p.id), [chosen]);
  const firstJob = chosen[0]?.jobId;
  const sourceKey = folderKey ?? (firstJob && chosen.every(p => p.jobId === firstJob) ? `job-${firstJob}` : undefined);
  const blockedMove = chosen.some(p => !p.canEdit);
  // Close any confirmation if a selected ID disappears during a refresh.
  useEffect(() => {
    if (q.data && ids.length !== selected.size && !deleting) {
      setAction(null);
      setSelected(new Set(ids));
      if (!photos.length) setSelecting(false);
    }
  }, [q.data, selected, deleting, photos.length, ids]);
  const limitNotice = () => toast({ title: 'Select up to 500 photos at a time.' });
  const toggle = (id: string) => {
    if (gathering || action) return;
    if (!selected.has(id) && ids.length >= MAX_SELECTION) { limitNotice(); return; }
    setSelecting(true);
    const next = new Set(ids);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  // A day can cross the 60-photo page boundary. Use the same filtered query,
  // stop as soon as the requested range is complete, and discard a cancelled run.
  const selectRange = async (day?: string) => {
    const version = ++generation.current;
    setGathering(true);
    try {
      let rows = photos;
      let more = q.hasNextPage;
      const matches = (p: PhotoView) => !day || dayKey(p.takenAt) === day;
      while (more && rows.length && matches(rows[rows.length - 1]!) &&
        (day ? rows.filter(matches).length <= MAX_SELECTION : rows.length < MAX_SELECTION)) {
        const result = await q.fetchNextPage({ cancelRefetch: false });
        if (version !== generation.current) return;
        if (result.error) throw result.error;
        const loaded = result.data?.pages.flatMap(page => page.photos) ?? [];
        if (loaded.length <= rows.length) throw new Error('Incomplete photo list');
        rows = loaded;
        more = result.hasNextPage;
      }
      const range = day ? rows.filter(matches) : rows.slice(0, MAX_SELECTION);
      const next = new Set(day ? ids : []);
      const clear = range.every(p => selected.has(p.id));
      for (const p of range) {
        if (clear) next.delete(p.id);
        else next.add(p.id);
      }
      if (next.size > MAX_SELECTION) { limitNotice(); return; }
      setSelected(next);
    } catch (err) {
      if (version === generation.current) toast({ title: 'Could not select photos', description: errText(err), variant: 'destructive' });
    } finally {
      if (version === generation.current) setGathering(false);
    }
  };

  const deleteSelected = async () => {
    if (!permissions?.delete || deleting || !ids.length) return;
    setDeleting(true);
    try {
      await post('/api/photos/delete', { ids });
      toast({ title: `${photoCount(ids.length)} moved to Deleted` });
      reset();
    } catch (err) {
      toast({ title: 'Could not delete photos', description: errText(err), variant: 'destructive' });
      setAction(null);
    } finally {
      setDeleting(false);
      void invalidatePhotos(qc);
    }
  };

  const actions = (
    <div data-photo-actions="" role="group" aria-label="Selected photos" className="flex w-full items-center gap-1 border-t border-line pt-1">
      {permissions?.take && <Button variant="ghost" size="lg" inset="tight" tone="brand" className={batchButton} disabled={!ids.length || gathering || blockedMove} onClick={() => setAction('move')} data-testid="button-move-photos"><FolderInput /> Move</Button>}
      <Button variant="ghost" size="lg" inset="tight" tone="brand" className={batchButton} disabled={!ids.length || gathering} onClick={() => setAction('save')} data-testid="button-save-photos"><Download /> Save</Button>
      {permissions?.delete && <Button variant="ghost" size="lg" inset="tight" tone="destructive" className={batchButton} disabled={!ids.length || gathering} onClick={() => setAction('delete')} data-testid="button-delete-photos"><Trash2 /> Delete</Button>}
    </div>
  );
  if (q.isLoading) return <GridSkeleton bleed={bleed} />;
  if (q.error && !q.data) return <p className="rounded-xl bg-surface px-4 py-8 text-center text-small text-ink-muted shadow-card">{errText(q.error)}</p>;
  return (
    <div data-testid={testId}>
      <div className={cn('mb-1.5', selecting && 'sticky z-[15] rounded-2xl border border-line bg-surface/95 p-1 shadow-card backdrop-blur-md')}
        style={selecting ? { top: 'calc(var(--shell-header-height) + 4px)' } : undefined}
        data-testid={selecting ? 'bar-photo-selection' : undefined}>
        <div className="flex min-h-9 items-center justify-between gap-1">
          {selecting ? (
            <>
              <span className="pl-2 text-[13px] font-semibold tabular-nums" role="status" data-testid="text-selected-count">
                {gathering ? 'Selecting…' : `${ids.length} selected`}
              </span>
              <Button type="button" variant="ghost" inset="compact" tone="brand" className="ml-auto" disabled={gathering}
                data-testid="button-select-all-photos" onClick={() => ids.length === Math.min(total, MAX_SELECTION) ? setSelected(new Set()) : void selectRange()}>
                {ids.length === Math.min(total, MAX_SELECTION) ? 'Clear' : total > MAX_SELECTION ? 'First 500' : 'Select all'}
              </Button>
            </>
          ) : <span className="text-[13px] text-ink-muted" data-testid="text-photo-count">{photoCount(total)}</span>}
          {!selecting && toolbar}
          {canSelect && photos.length > 0 && (
            <Button type="button" variant="secondary"
              onClick={() => selecting ? reset() : setSelecting(true)} data-testid="button-select-photos">
              {selecting ? 'Done' : params.noCustomer && params.noJob && permissions?.take ? 'Select to move' : 'Select'}
            </Button>
          )}
        </div>
        {selecting && (
          <>
            {actions}
            {permissions?.take && blockedMove && <p className="px-2 pb-1 text-xs text-ink-muted">To move photos, select only ones you can edit.</p>}
          </>
        )}
      </div>
      {photos.length === 0 && <p className="rounded-xl bg-surface px-4 py-10 text-center text-small text-ink-muted shadow-card" data-testid="text-no-photos">{emptyText}</p>}
      <div className="space-y-3" key={scope}>
        {groups.map((g) => (
          <section key={g.key} data-testid={`photo-day-${g.key}`}>
            <div className="mb-1 flex items-baseline justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-ink">{g.label} <span className="font-normal text-ink-muted">{g.items.length}</span></h3>
              {selecting && (
                <Button type="button" variant="ghost" disabled={gathering} tone="brand" inset="tight" className="-my-1"
                  onClick={() => void selectRange(g.key)}>
                  {g.items.every(({ p }) => selected.has(p.id)) && !(q.hasNextPage && g === groups[groups.length - 1]) ? 'Clear day' : 'Select day'}
                </Button>
              )}
            </div>
            <div className={cn('grid grid-cols-3 gap-[2px] sm:mx-0 sm:grid-cols-4 sm:gap-1 md:grid-cols-6 lg:grid-cols-8', bleed && '-mx-4')}>
              {g.items.map(({ p, index }) => (
                <PhotoTile key={p.id} p={p} showJob={showJob} selecting={selecting} selected={selected.has(p.id)}
                  onHold={canSelect && !selecting ? () => toggle(p.id) : undefined}
                  onClick={trigger => {
                    if (selecting) toggle(p.id);
                    else { viewerTrigger.current = trigger; setOpen(index); }
                  }} />
              ))}
            </div>
          </section>
        ))}
      </div>
      {q.isFetchNextPageError && <p role="alert" className="mt-3 text-center text-sm text-ink-muted">Couldn’t load more photos. Try again below.</p>}
      <div ref={sentinel} aria-hidden className="h-px" />
      {q.hasNextPage && (
        <div className="mt-3 text-center"><Button variant="ghost" size="sm" tone="brand" onClick={() => q.fetchNextPage()} disabled={gathering || q.isFetchingNextPage} data-testid="button-more-photos">{q.isFetchingNextPage ? 'Loading…' : `Load more (${total - photos.length})`}</Button></div>
      )}
      {action === 'save' && !!ids.length && <SavePhotos key={ids.join(',')} photos={chosen} onClose={() => setAction(null)} />}
      {action === 'move' && !!ids.length && !blockedMove && permissions?.take &&
        <MoveDialog sourceKey={sourceKey} ids={ids} onClose={() => setAction(null)} onMoved={destination => {
          reset();
          onFolderMoved?.(ids.length, destination);
        }} />}
      <AlertDialog open={action === 'delete' && !!ids.length && !!permissions?.delete}
        onOpenChange={next => { if (!next && !deleting) setAction(null); }}>
        <AlertDialogContent data-testid="dialog-delete-photos">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {photoCount(ids.length)}?</AlertDialogTitle>
            <AlertDialogDescription>These photos will move to Deleted. An admin can restore them later.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <Button variant="destructive" onClick={deleteSelected} disabled={deleting} data-testid="confirm-delete-photos">
              {deleting ? 'Deleting…' : `Delete ${photoCount(ids.length)}`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {open !== null && photos[open] && (
        <PhotoViewer opener={viewerTrigger.current} photos={photos} index={open} total={total} onIndex={(i) => { setOpen(i); if (i >= photos.length - 3 && q.hasNextPage) void q.fetchNextPage(); }} onClose={() => setOpen(null)} />
      )}
    </div>
  );
}

function PhotoTile({ p, showJob, selecting, selected, onClick, onHold }: {
  p: PhotoView; showJob: boolean; selecting: boolean; selected: boolean; onClick: (trigger: HTMLButtonElement) => void; onHold?: () => void;
}) {
  const seconds = Math.ceil((p.durationMs ?? 0) / 1000);
  const label = showJob ? p.jobName ?? p.customerName ?? (!p.jobId && !p.customerId ? 'Unassigned' : null) : null;
  const press = useRef<{ id: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const skipClick = useRef(false);
  const cancel = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(() => cancel, [p.id, selecting]);
  return (
    <Button surface="photo-tile"
      type="button" title={p.caption || undefined} aria-label={p.caption?.trim() || `Photo ${when(p.takenAt)}`} aria-haspopup={selecting ? undefined : "dialog"}
      aria-pressed={selecting ? selected : undefined}
      style={{ WebkitTouchCallout: 'none' }}
      onContextMenu={e => { if (onHold || selecting) e.preventDefault(); }}
      onPointerDown={e => {
        cancel();
        if (!e.isPrimary || e.button !== 0) return;
        skipClick.current = false;
        if (!onHold) return;
        const timer = setTimeout(() => {
          press.current = null;
          skipClick.current = true;
          onHold();
        }, 450);
        press.current = { id: e.pointerId, x: e.clientX, y: e.clientY, timer };
      }}
      onPointerMove={e => {
        const start = press.current;
        if (start && e.pointerId === start.id && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) {
          skipClick.current = true;
          cancel();
        }
      }}
      onPointerUp={cancel} onPointerLeave={cancel} onPointerCancel={cancel} onLostPointerCapture={cancel}
      onKeyDown={() => { skipClick.current = false; }}
      onClick={event => { if (!skipClick.current) onClick(event.currentTarget); }}
      className={cn('group aspect-square touch-manipulation select-none overflow-hidden bg-surface-sunk focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:rounded-[3px]', selected && 'after:absolute after:inset-0 after:bg-white/25')}
      data-testid={`photo-tile-${p.id}`} data-selected={selected || undefined}
    >
      <img src={p.urls.thumb} alt="" loading="lazy" decoding="async" className={cn('pointer-events-none size-full object-cover transition-transform', selected && 'scale-[0.94]')} draggable={false} />
      {p.videoType && <span className="absolute bottom-1 right-1 flex items-center gap-1 rounded bg-black/70 px-1 py-0.5 text-[11px] font-medium text-white" data-testid="video-badge">
        <Play className="size-3 fill-current" />{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
      </span>}
      {p.hasMarkup && <span className="absolute left-1 top-1 rounded-full bg-black/50 p-[3px] text-white" title="Marked up"><PenLine className="size-2.5" /></span>}
      {selecting && <span className={cn('absolute top-1.5 right-1.5 z-10 flex size-6 items-center justify-center rounded-full border-[1.5px] border-white shadow-sm', selected ? 'bg-brand' : 'bg-black/25')}>{selected && <Check className="size-3 text-white" strokeWidth={3} />}</span>}
      {label && (
        <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-1.5 pb-1 pt-4 text-left text-[11px] font-medium leading-[14px] text-white">{label}</span>
      )}
    </Button>
  );
}

export function GridSkeleton({ count = 12, bleed = false }: { count?: number; bleed?: boolean }) {
  return (
    <div aria-busy="true" aria-label="Loading photos" data-testid="photos-loading">
      <div className="mb-2 h-4 w-24 animate-pulse rounded bg-surface-sunk" />
      <div className={cn('grid grid-cols-3 gap-[2px] sm:mx-0 sm:grid-cols-4 sm:gap-1 md:grid-cols-6 lg:grid-cols-8', bleed && '-mx-4')}>
        {Array.from({ length: count }, (_, i) => <div key={i} className="aspect-square animate-pulse bg-surface-sunk sm:rounded-[3px]" />)}
      </div>
    </div>
  );
}

// ---------- Take photos ----------

interface PickerJob { id: string; address?: string; name: string; number: string | null; customerId: string | null; customerName: string | null; recent: boolean }
interface Target { jobId: string | null; customerId: string | null; label: string }

/** Keep the native photo picker as a fallback if live capture is unavailable or denied. */
function useFileInputs(target: Target | null, onAdded?: () => void) {
  const [open, setOpen] = useState(false);
  const { toast } = useToast();
  const mayPublish = useCanPublishPhoto();
  const [publish, setPublish] = useState<string | PhotoView>();
  useEffect(() => onUploaded((p, id) => setPublish(current => current === id ? p : current)), []);
  const close = (added: boolean) => {
    setOpen(false);
    if (added) onAdded?.();
  };
  const queue = (files: File[], capture?: CaptureDetails) => {
    if (!target) return;
    const n = addPhotos(files, target, capture);
    const title = capture?.poster ? 'Video uploading' : n + (n === 1 ? ' photo uploading' : ' photos uploading');
    toast({ title, description: 'To ' + target.label + '. Kept on this device until uploaded.' });
  };
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const take = (e: React.ChangeEvent<HTMLInputElement>) => { const fs = [...(e.target.files ?? [])]; e.target.value = ''; if (fs.length) { queue(fs); close(true); } };
  const inputs = (
    <>
      {publish && <PhotoPublish photo={publish} fromCamera onClose={() => { setPublish(undefined); close(true); }} />}
      {open && target && <InAppCamera label={target.label} onClose={close}
        onPublish={mayPublish && target.jobId ? (file, details) => {
          setPublish(queuePhotos([file], target, details)[0]);
          setOpen(false);
        } : undefined}
        onFallback={() => camera.current?.click()} onSave={(file, details) => queue([file], details)} />}
      <Input ref={camera} type="file" accept="image/*" capture="environment" multiple hidden onChange={take} data-testid="input-photo-camera" />
      <Input ref={library} type="file" accept="image/*" multiple hidden onChange={take} data-testid="input-photo-library" />
    </>
  );
  return { inputs, openCamera: () => setOpen(true), openLibrary: () => library.current?.click() };
}

/** Only the iPhone app can read the camera roll. Its isolated script handles trusted taps. */
function useSiteImport(target: Target | null, size: 'sm' | 'default' | 'lg', onAdded?: () => void) {
  const enabled = !!(target?.jobId || target?.customerId) && document.documentElement.dataset.photoImport === '1';
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const done = () => {
      void invalidatePhotos(qc);
      onAdded?.();
    };
    const refresh = () => { void invalidatePhotos(qc); };
    window.addEventListener('protech:site-imported', done);
    window.addEventListener('protech:site-interrupted', refresh);
    return () => {
      window.removeEventListener('protech:site-imported', done);
      window.removeEventListener('protech:site-interrupted', refresh);
    };
  }, [enabled, qc, onAdded]);

  if (!enabled || !target) return null;
  const dialog = size === 'lg';
  return (
    <Button type="button" variant="outline" size={size} inset={dialog ? undefined : 'compact'}
      className={dialog ? 'col-span-2' : undefined}
      aria-label="Import photos taken at this site in the last 30 days" aria-haspopup="dialog"
      data-testid="button-import-site" data-site-job={target.jobId ?? undefined}
      data-site-customer={target.jobId ? undefined : target.customerId ?? undefined}>
      <MapPin /> {dialog ? 'At this site · Last 30 days' : 'At this site'}
    </Button>
  );
}

/** "Take photos" for one job or client. */
export function TakePhotosButtons({ target, compact = false, small = false }: { target: Target; compact?: boolean; small?: boolean }) {
  const { inputs, openCamera, openLibrary } = useFileInputs(target);
  const size = small ? 'sm' : 'default';
  const site = useSiteImport(target, size);
  const inset = site ? 'compact' : undefined;
  const showLibrary = small || !!site;
  return (
    <div className={site ? 'flex flex-wrap gap-1' : 'flex gap-2'} data-testid="take-photos">
      {inputs}
      <Button size={size} inset={inset} onClick={openCamera} data-testid="button-take-photos"><Camera /> {compact ? 'Photos' : site ? 'Camera' : 'Take photos'}</Button>
      <Button size={size} inset={inset} variant="outline" onClick={openLibrary} aria-label="Add photos from the library" title="Add from library" iconOnly={compact ? "always" : showLibrary ? undefined : "below-sm"} data-testid="button-add-from-library"><ImagePlus />{compact ? null : <span className={showLibrary ? '' : 'hidden sm:inline'}>{site ? 'Library' : 'From library'}</span>}</Button>
      {site}
    </div>
  );
}

/** One camera button (the job page header): opens the camera; the photos join the upload queue. */
export function CameraButton({ target, onAdded, label = 'Take photos' }: { target: Target; onAdded?: () => void; label?: string }) {
  const { inputs, openCamera } = useFileInputs(target, onAdded);
  return (
    <>
      {inputs}
      <Button variant="outline" onClick={openCamera} data-testid="button-camera"><Camera /> {label}</Button>
    </>
  );
}

/**
 * "Take photos" where the job is chosen first: the global entry (search all jobs, recent ones on top) or a customer
 * (their jobs, or the customer with no job).
 */
export function TakePhotosDialogButton({ customer, label = 'Take photos', variant = 'default', iconOnly = false }: { customer?: { id: string; name: string }; label?: string; variant?: 'default' | 'outline'; iconOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={variant} size={iconOnly ? 'icon' : 'default'} aria-label={label} title={iconOnly ? label : undefined}
        onClick={() => setOpen(true)} data-testid="button-take-photos">
        <Camera aria-hidden />{!iconOnly && <span>{label}</span>}
      </Button>
      {open && <TakePhotosDialog customer={customer} onClose={() => setOpen(false)} />}
    </>
  );
}

function TakePhotosDialog({ customer, onClose }: { customer?: { id: string; name: string }; onClose: () => void }) {
  const [target, setTarget] = useState<Target | null>(null);
  const { inputs, openCamera, openLibrary } = useFileInputs(target, onClose);
  const [, navigate] = useLocation();
  const site = useSiteImport(target, 'lg', () => {
    onClose();
    // A new job may be outside the current filter, even after its first upload.
    if (!customer && target?.jobId) navigate('/photos/job-' + target.jobId);
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg" data-testid="dialog-take-photos">
        {inputs}
        <DialogHeader>
          <DialogTitle>{target ? target.label : 'Which job?'}</DialogTitle>
          <DialogDescription>{target ? 'Take photos or record videos, or add photos from this device.' : customer ? `Photos for ${customer.name}` : 'Recent jobs are on top.'}</DialogDescription>
        </DialogHeader>
        {!target && (
          <JobChooser
            customer={customer}
            onPick={(j) => setTarget(j ? { jobId: j.id, customerId: j.customerId, label: j.name } : { jobId: null, customerId: customer!.id, label: customer!.name })}
          />
        )}
        {target && (
          <div className={site ? 'grid grid-cols-2 gap-2' : 'grid grid-cols-1 gap-2 sm:grid-cols-2'}>
            <Button size="lg" onClick={openCamera} data-testid="button-open-camera"><Camera /> Camera</Button>
            <Button variant="outline" size="lg" onClick={openLibrary} data-testid="button-open-library"><ImagePlus /> {site ? 'Library' : 'From library'}</Button>
            {site}
            <Button variant="ghost" className={site ? 'col-span-2' : 'sm:col-span-2'} onClick={() => setTarget(null)} data-testid="button-change-job">Choose another job</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** A searchable list of jobs (recent first), or a customer's jobs plus "no job". */
function JobChooser({ customer, onPick }: { customer?: { id: string; name: string }; onPick: (j: PickerJob | null) => void }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const url = customer ? `/api/photos/jobs?customerId=${customer.id}` : `/api/photos/jobs${debounced ? `?q=${encodeURIComponent(debounced)}` : ''}`;
  const { data, isLoading, error } = useQuery<{ jobs: PickerJob[] }>({ queryKey: [url] });
  const jobs = (data?.jobs ?? []).filter((j) => !customer || !q || j.name.toLowerCase().includes(q.toLowerCase()));
  // Match only exact job IDs from the photo directory already loaded on this device.
  const cache = useQueryClient();
  const addresses = new Map<string, string>();
  if (!customer && jobs.length) {
    for (const [, result] of cache.getQueriesData<{ pages: ProjectPage[] }>({
      predicate: ({ queryKey }) => queryKey[1] === 'projects' && String(queryKey[0]).startsWith('/api/photos/projects?'),
    })) {
      for (const page of result?.pages ?? []) {
        for (const project of page.projects) {
          if (project.kind === 'job' && project.id && project.address) addresses.set(project.id, project.address);
        }
      }
    }
  }
  return (
    <div className="space-y-2">
      {!customer && <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search jobs or customers" aria-label="Search jobs or customers" data-testid="input-job-search" />}
      <div className="max-h-[50dvh] divide-y divide-line overflow-y-auto rounded-xl border border-line bg-surface" data-testid="list-pick-job">
        {isLoading && <p className="py-4 text-center text-sm text-muted-foreground">Loading…</p>}
        {error && <p className="py-4 text-center text-sm text-muted-foreground">{errText(error)}</p>}
        {customer && (
          <ClientResult onClick={() => onPick(null)} displayName={customer.name} detail="No job (the customer)" data-testid="pick-no-job" />
        )}
        {jobs.map((j) => (
          <Button surface="result" type="button" tabIndex={0} key={j.id} onClick={() => onPick({ ...j, address: addresses.get(j.id) })}
            className="justify-between" data-testid={`pick-job-${j.id}`}>
            <span className="min-w-0">
              <span className="block break-words font-medium">{j.name}</span>
              <span className="block break-words text-xs text-muted-foreground">{[j.customerName, j.number, addresses.get(j.id)].filter(Boolean).join(' · ')}</span>
            </span>
            {j.recent && <Badge variant="secondary" className="shrink-0">Recent</Badge>}
          </Button>
        ))}
        {!isLoading && !jobs.length && !customer && <p className="py-4 text-center text-sm text-muted-foreground">No jobs found.</p>}
      </div>
    </div>
  );
}

function FolderSummary({ folder }: { folder: PhotoProject }) {
  const label = folder.kind === 'job' ? folder.number || 'Job' : folder.kind === 'customer' ? 'Client' :
    folder.kind === 'archive' ? 'Imported folder' : null;
  const owner = folder.customerName !== folder.name ? folder.customerName : null;
  return (
    <span className="flex min-w-0 items-center gap-3 text-left text-sm">
      {folder.cover
        ? <img alt="" loading="lazy" src={folder.cover} className="size-12 shrink-0 rounded-lg bg-surface-sunk object-cover" />
        : <FolderInput className="mx-3 size-6 shrink-0 text-ink-muted" />}
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <span className="block font-medium">{folder.name}</span>
        {folder.address && <span className="block text-xs text-ink-muted">{folder.address}</span>}
        <span className="block text-xs text-ink-muted">
          {[owner, label, photoCount(folder.count)].filter(Boolean).join(' · ')}
        </span>
      </span>
    </span>
  );
}

function MoveDialog({ ids, sourceKey, onClose, onMoved }: {
  sourceKey?: string; ids: string[]; onClose: () => void; onMoved: (destination: PhotoProject) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const layers = useOverlayLayers();
  const [destination, setDestination] = useState<PhotoProject | null>(null);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), 200);
    return () => clearTimeout(timer);
  }, [search]);
  // Search the complete Photos directory, independent of the current home filter.
  const { data, isLoading, isFetching, error, hasNextPage, fetchNextPage, refetch } = usePhotoProjects({ q, sort: 'name', scope: 'all' });
  useEffect(() => {
    if (hasNextPage && !isFetching && !error) void fetchNextPage({ cancelRefetch: false });
  }, [hasNextPage, isFetching, error, fetchNextPage, data]);
  const folders = useMemo(() => (data?.pages.flatMap(page => page.projects) ?? [])
    .filter(folder => folder.key !== sourceKey).sort((a, b) => compareNames(a.name, b.name)), [data, sourceKey]);
  const move = async () => {
    if (!destination || saving) return;
    setSaving(true);
    try {
      await post('/api/photos/move', { ids, folderKey: destination.key });
      toast({ title: `${photoCount(ids.length)} moved to ${destination.name}` });
      onMoved(destination);
      void invalidatePhotos(qc);
    } catch (err) {
      toast({ title: 'Could not move photos', description: errText(err), variant: 'destructive' });
      setSaving(false);
      setDestination(null);
      void refetch();
    }
  };
  return (
    <OverlayLayersProvider layers={{ ...layers, fitVisualViewport: true }}>
      <Dialog open onOpenChange={o => { if (!o && !saving) onClose(); }}>
        <DialogContent className="flex max-w-lg flex-col gap-3" data-testid="dialog-move-photos">
          <DialogHeader>
            <DialogTitle>Move {photoCount(ids.length)}</DialogTitle>
            <DialogDescription>{destination ? 'Move the selection to this folder?' : 'Choose a folder in Photos.'}</DialogDescription>
          </DialogHeader>
          {destination ? (
            <div className="rounded-xl bg-surface-sunk p-3"><FolderSummary folder={destination} /></div>
          ) : (
            <>
              <SearchField autoFocus  className="shrink-0" value={search} maxLength={100}
                onChange={e => setSearch(e.target.value)} placeholder="Search folders, clients or addresses"
               label="Search folders, clients or addresses" data-testid="input-folder-search" />
              <div className="max-h-[50dvh] min-h-20 divide-y divide-line overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface" data-testid="list-pick-folder">
                {search.trim() !== q || isLoading ? <p className="p-4 text-center text-sm text-ink-muted">Loading folders…</p>
                  : error ? <div className="p-3 text-center text-sm"><p>{errText(error)}</p><Button variant="ghost" onClick={() => void refetch()}>Try again</Button></div>
                  : !folders.length && !hasNextPage ? <p className="p-4 text-center text-sm text-ink-muted">{q ? 'No other folders match.' : 'No other folders in Photos.'}</p>
                  : folders.map(folder => (
                    <Button surface="line" type="button" key={folder.key} className="px-3 py-2.5 hover:bg-surface-sunk"
                      onClick={() => setDestination(folder)} data-testid={`pick-folder-${folder.key}`}>
                      <FolderSummary folder={folder} />
                    </Button>
                  ))}
              </div>
            </>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={() => destination ? setDestination(null) : onClose()}>{destination ? 'Back' : 'Cancel'}</Button>
            {destination && <Button disabled={saving} onClick={move} data-testid="confirm-move-photos">{saving ? 'Moving…' : 'Move here'}</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </OverlayLayersProvider>
  );
}

// ---------- Upload queue ----------

/** Photos waiting to upload for one job or customer (shown at the top of its Photos tab). */
export function PendingUploads({ jobId, customerId }: { jobId?: string; customerId?: string }) {
  const items = useUploadQueue().filter((i) => (jobId ? i.jobId === jobId : i.customerId === customerId));
  if (!items.length) return null;
  const failed = items.filter((i) => i.status === 'failed').length;
  return (
    <p className="mb-3 flex items-center gap-2 text-sm text-muted-foreground" data-testid="text-pending-uploads">
      <CloudUpload className="size-4" /> {items.length} photo{items.length === 1 ? '' : 's'} waiting to upload{failed ? ` (${failed} need attention)` : ''}
    </p>
  );
}

function QueueThumb({ item }: { item: QueueItem }) {
  const url = useMemo(() => { const b = item.prepared?.thumbnail ?? item.capture?.poster ?? item.file; return b ? URL.createObjectURL(b) : null; }, [item.prepared, item.capture, item.file]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return url ? <img src={url} alt="" className="size-12 shrink-0 rounded object-cover" /> : <div className="size-12 shrink-0 rounded bg-muted" />;
}

const STATUS: Record<QueueItem['status'], string> = { preparing: 'Preparing…', waiting: 'Waiting', uploading: 'Uploading', failed: 'Not uploaded' };

/** A small floating dock while photos are waiting or uploading; opens the list with progress, retry and remove. */
export function UploadDock() {
  const items = useUploadQueue();
  const queueId = useId();
  const [open, setOpen] = useState(false);
  useEffect(() => { startQueue(); }, []);
  if (!items.length) return null;
  const uploading = items.find((i) => i.status === 'uploading');
  const failed = items.filter((i) => i.status === 'failed').length;
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const summary = failed ? `${failed} not uploaded` : offline ? `${items.length} waiting for signal` : uploading ? `Uploading ${items.length} photo${items.length === 1 ? '' : 's'} · ${Math.round(uploading.progress * 100)}%` : `${items.length} photo${items.length === 1 ? '' : 's'} to upload`;
  return (
    <div className="fixed right-3 z-40 flex max-w-[calc(100vw-1.5rem)] flex-col items-end gap-2" style={{ bottom: 'max(0.75rem, calc(var(--shell-bottom-inset) + 0.5rem))' }} data-upload-dock="" data-testid="upload-dock">
      {open && (
        <Card id={queueId} className="w-80 max-w-full shadow-lg" data-testid="upload-queue">
          <CardContent className="space-y-2 p-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold">Photo uploads</span>
              <Button variant="ghost" size="sm" onClick={retryAll}>Retry now</Button>
            </div>
            <ul className="max-h-[50dvh] space-y-2 overflow-y-auto">
              {items.map((i) => (
                <li key={i.id} className="flex items-center gap-2" data-testid={`queue-item-${i.status}`}>
                  <QueueThumb item={i} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{i.label}</div>
                    <div className={cn('truncate text-xs', i.status === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>{i.status === 'failed' || (i.status === 'waiting' && i.error) ? i.error : STATUS[i.status]}</div>
                    {i.status === 'uploading' && <div className="mt-1 h-1.5 overflow-hidden rounded bg-muted"><div className="h-full bg-primary transition-[width]" style={{ width: `${Math.round(i.progress * 100)}%` }} /></div>}
                  </div>
                  {i.status === 'failed' && <Button size="icon" variant="ghost" onClick={() => retry(i.id)} aria-label="Retry"><RotateCcw /></Button>}
                  {i.status !== 'uploading' && <Button size="icon" variant="ghost" onClick={() => { if (window.confirm('Remove this photo from the upload list? It will not be uploaded.')) void remove(i.id); }} aria-label="Remove"><X /></Button>}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
      <Button type="button" variant={failed ? 'destructive' : 'default'} size="lg" aria-expanded={open} aria-controls={open ? queueId : undefined} onClick={() => setOpen((o) => !o)}
        data-testid="button-upload-dock">
        <CloudUpload className="size-4" /> <span data-testid="text-upload-summary">{summary}</span>
      </Button>
    </div>
  );
}
