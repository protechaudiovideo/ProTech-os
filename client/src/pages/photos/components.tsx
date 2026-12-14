// Photos UI pieces shared by the job tab, the customer tab and the Photos page (docs/features/photos.md):
// the timeline (grouped by day, newest first), selection with zip download and move, the "Take photos" button with
// its job picker, and the upload queue dock. The full-screen viewer is in viewer.tsx, the data hooks in data.ts.
import { useEffect, useMemo, useRef, useState } from 'react';
import type * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Camera, Check, CloudUpload, Download, FolderInput, ImagePlus, PenLine, RotateCcw, Trash2, X,
} from 'lucide-react';
import type { PhotoView } from '@shared/photos';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { del, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { dayKey, dayLabel, errText, invalidatePhotos, usePhotoAccess, usePhotoList, when } from './data';
import { PhotoViewer } from './viewer';
import { addPhotos, remove, retry, retryAll, startQueue, useUploadQueue, type QueueItem } from './queue';

// ---------- Access and data (data.ts) ----------

export { invalidatePhotos, useFacets, usePhotoAccess, usePhotoList, when, type Facets } from './data';
export { PhotoViewer } from './viewer';

// ---------- Timeline ----------

/**
 * Photos grouped by day, newest first: a tight grid of square thumbnails (edge to edge on phones, like Photos),
 * more loading as you scroll. Select several (or a day) to download as a zip, move to another job or delete.
 * `showJob` puts the project's name on each tile (the All photos view, where photos of many projects mix).
 */
export function PhotoTimeline({ params, emptyText, showJob = false, testId = 'photo-timeline', toolbar, bleed = false }: {
  params: Record<string, string | undefined>; emptyText: string; showJob?: boolean; testId?: string; toolbar?: React.ReactNode;
  /** Phones: the grid runs edge to edge (the page's 16px gutter is pulled back). Only where the page has that gutter. */
  bleed?: boolean;
}) {
  const q = usePhotoList(params);
  const qc = useQueryClient();
  const { toast } = useToast();
  const access = usePhotoAccess();
  const photos = useMemo(() => q.data?.pages.flatMap((p) => p.photos) ?? [], [q.data]);
  const total = q.data?.pages[0]?.total ?? 0;
  const [open, setOpen] = useState<number | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [moving, setMoving] = useState(false);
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
  useEffect(() => { setSelected(new Set()); }, [JSON.stringify(params)]); // eslint-disable-line react-hooks/exhaustive-deps
  // More photos load as the end of the grid comes near (the Load more button stays for keyboards and old phones).
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !q.hasNextPage || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting) && !q.isFetchingNextPage) void q.fetchNextPage(); }, { rootMargin: '800px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [q.hasNextPage, q.isFetchingNextPage, photos.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const ids = [...selected];
  const deleteSelected = async () => {
    if (!window.confirm(`Delete ${ids.length} photo(s)? Admins can restore them later.`)) return;
    try { for (const id of ids) await del(`/api/photos/${id}`); toast({ title: `${ids.length} photo(s) deleted` }); setSelected(new Set()); setSelecting(false); await invalidatePhotos(qc); } catch (err) { toast({ title: 'Not deleted', description: errText(err), variant: 'destructive' }); }
  };

  if (q.isLoading) return <GridSkeleton bleed={bleed} />;
  if (q.error) return <p className="rounded-xl bg-surface px-4 py-8 text-center text-small text-ink-muted shadow-card">{errText(q.error)}</p>;
  return (
    <div data-testid={testId}>
      <div className="mb-1.5 flex min-h-8 items-center justify-between gap-2">
        <span className="text-[13px] text-ink-muted" data-testid="text-photo-count">{total} photo{total === 1 ? '' : 's'}</span>
        <div className="flex items-center gap-1">
          {toolbar}
          {photos.length > 0 && (
            <button
              className={cn('h-8 rounded-full px-3 text-[13px] font-semibold', selecting ? 'bg-brand text-white' : 'bg-surface-sunk text-brand')}
              onClick={() => { setSelecting((s) => !s); setSelected(new Set()); }} data-testid="button-select-photos"
            >
              {selecting ? 'Done' : 'Select'}
            </button>
          )}
        </div>
      </div>
      {photos.length === 0 && <p className="rounded-xl bg-surface px-4 py-10 text-center text-small text-ink-muted shadow-card" data-testid="text-no-photos">{emptyText}</p>}
      <div className="space-y-3">
        {groups.map((g) => (
          <section key={g.key} data-testid={`photo-day-${g.key}`}>
            <div className="mb-1 flex items-baseline justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-ink">{g.label} <span className="font-normal text-ink-muted">{g.items.length}</span></h3>
              {selecting && (
                <button className="text-[12px] font-medium text-brand" onClick={() => setSelected((s) => { const n = new Set(s); const all = g.items.every((x) => n.has(x.p.id)); for (const x of g.items) { if (all) n.delete(x.p.id); else n.add(x.p.id); } return n; })}>
                  Select day
                </button>
              )}
            </div>
            <div className={cn('grid grid-cols-3 gap-[2px] sm:mx-0 sm:grid-cols-4 sm:gap-1 md:grid-cols-6 lg:grid-cols-8', bleed && '-mx-4')}>
              {g.items.map(({ p, index }) => (
                <PhotoTile key={p.id} p={p} showJob={showJob} selecting={selecting} selected={selected.has(p.id)} onClick={() => (selecting ? toggle(p.id) : setOpen(index))} />
              ))}
            </div>
          </section>
        ))}
      </div>
      <div ref={sentinel} aria-hidden className="h-px" />
      {q.hasNextPage && (
        <div className="mt-3 text-center"><Button variant="ghost" size="sm" className="text-brand" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage} data-testid="button-more-photos">{q.isFetchingNextPage ? 'Loading…' : `Load more (${total - photos.length})`}</Button></div>
      )}
      {selecting && (
        <div className={cn('sticky z-20 mt-3 flex items-center gap-1 border-t border-line bg-background/90 py-2 backdrop-blur', bleed && '-mx-4 px-4 sm:mx-0 sm:px-0')} style={{ bottom: 'var(--shell-bottom-bar)', paddingBottom: 'max(0.5rem, var(--shell-bottom-safe))' }} data-testid="bar-photo-selection">
          <span className="mr-auto text-[14px] font-semibold" data-testid="text-selected-count">{ids.length} selected</span>
          <Button variant="ghost" size="sm" className="text-brand" asChild disabled={!ids.length}>
            <a href={ids.length ? `/api/photos/zip?ids=${ids.join(',')}` : undefined} download aria-disabled={!ids.length} data-testid="button-download-zip"><Download /> Zip</a>
          </Button>
          {access.take && <Button variant="ghost" size="sm" className="text-brand" disabled={!ids.length} onClick={() => setMoving(true)} data-testid="button-move-photos"><FolderInput /> Move</Button>}
          {access.admin && <Button variant="ghost" size="sm" className="text-destructive" disabled={!ids.length} onClick={deleteSelected} data-testid="button-delete-photos"><Trash2 /> Delete</Button>}
        </div>
      )}
      {moving && <MoveDialog ids={ids} onClose={() => setMoving(false)} onMoved={() => { setMoving(false); setSelected(new Set()); setSelecting(false); }} />}
      {open !== null && photos[open] && (
        <PhotoViewer photos={photos} index={open} total={total} onIndex={(i) => { setOpen(i); if (i >= photos.length - 3 && q.hasNextPage) void q.fetchNextPage(); }} onClose={() => setOpen(null)} />
      )}
    </div>
  );
}

function PhotoTile({ p, showJob, selecting, selected, onClick }: { p: PhotoView; showJob: boolean; selecting: boolean; selected: boolean; onClick: () => void }) {
  const label = showJob ? p.jobName ?? p.customerName : null;
  return (
    <button
      type="button" title={p.caption ?? undefined} aria-label={p.caption ?? `Photo ${when(p.takenAt)}`}
      onClick={onClick}
      className={cn('group relative aspect-square overflow-hidden bg-surface-sunk focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:rounded-[3px]', selected && 'after:absolute after:inset-0 after:bg-white/25')}
      data-testid={`photo-tile-${p.id}`} data-selected={selected || undefined}
    >
      <img src={p.urls.thumb} alt="" loading="lazy" decoding="async" className={cn('size-full object-cover transition-transform', selected && 'scale-[0.94]')} draggable={false} />
      {p.hasMarkup && <span className="absolute left-1 top-1 rounded-full bg-black/50 p-[3px] text-white" title="Marked up"><PenLine className="size-2.5" /></span>}
      {selecting && <span className={cn('absolute bottom-1 right-1 z-10 flex size-5 items-center justify-center rounded-full border-[1.5px] border-white shadow-sm', selected ? 'bg-brand' : 'bg-black/25')}>{selected && <Check className="size-3 text-white" strokeWidth={3} />}</span>}
      {label && (
        <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-1.5 pb-1 pt-4 text-left text-[11px] font-medium leading-[14px] text-white">{label}</span>
      )}
    </button>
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

interface PickerJob { id: string; name: string; number: string | null; customerId: string | null; customerName: string | null; recent: boolean }
interface Target { jobId: string | null; customerId: string | null; label: string }

/** The camera and library inputs. iPhone: capture opens the camera straight away; the library input offers Photos. */
function useFileInputs(onFiles: (files: File[]) => void) {
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const take = (e: React.ChangeEvent<HTMLInputElement>) => { const fs = [...(e.target.files ?? [])]; e.target.value = ''; if (fs.length) onFiles(fs); };
  const inputs = (
    <>
      <input ref={camera} type="file" accept="image/*" capture="environment" multiple className="hidden" onChange={take} data-testid="input-photo-camera" />
      <input ref={library} type="file" accept="image/*" multiple className="hidden" onChange={take} data-testid="input-photo-library" />
    </>
  );
  return { inputs, openCamera: () => camera.current?.click(), openLibrary: () => library.current?.click() };
}

function useQueuePhotos() {
  const { toast } = useToast();
  return (files: File[], target: Target) => {
    const n = addPhotos(files, target);
    toast({ title: `${n} photo${n === 1 ? '' : 's'} uploading`, description: `To ${target.label}. They stay on this device until they are uploaded.` });
  };
}

/** "Take photos" for one job: the camera, plus a picker for photos already on the phone. */
export function TakePhotosButtons({ target, compact = false, small = false }: { target: Target; compact?: boolean; small?: boolean }) {
  const queue = useQueuePhotos();
  const { inputs, openCamera, openLibrary } = useFileInputs((fs) => queue(fs, target));
  const size = small ? 'sm' : 'default';
  return (
    <div className="flex gap-2" data-testid="take-photos">
      {inputs}
      <Button size={size} onClick={openCamera} data-testid="button-take-photos"><Camera /> {compact ? 'Photos' : 'Take photos'}</Button>
      <Button size={size} variant="outline" onClick={openLibrary} aria-label="Add photos from the library" title="Add from library" data-testid="button-add-from-library"><ImagePlus />{compact ? null : <span className={small ? '' : 'hidden sm:inline'}>From library</span>}</Button>
    </div>
  );
}

/** One camera button (the job page header): opens the camera; the photos join the upload queue. */
export function CameraButton({ target, onAdded, label = 'Take photos' }: { target: Target; onAdded?: () => void; label?: string }) {
  const queue = useQueuePhotos();
  const { inputs, openCamera } = useFileInputs((fs) => { queue(fs, target); onAdded?.(); });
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
export function TakePhotosDialogButton({ customer, label = 'Take photos', variant = 'default', small = false }: { customer?: { id: string; name: string }; label?: string; variant?: 'default' | 'outline'; small?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={variant} size={small ? 'sm' : 'default'} onClick={() => setOpen(true)} data-testid="button-take-photos"><Camera /> {label}</Button>
      {open && <TakePhotosDialog customer={customer} onClose={() => setOpen(false)} />}
    </>
  );
}

function TakePhotosDialog({ customer, onClose }: { customer?: { id: string; name: string }; onClose: () => void }) {
  const queue = useQueuePhotos();
  const [target, setTarget] = useState<Target | null>(null);
  const { inputs, openCamera, openLibrary } = useFileInputs((fs) => { if (target) { queue(fs, target); onClose(); } });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg" data-testid="dialog-take-photos">
        {inputs}
        <DialogHeader>
          <DialogTitle>{target ? target.label : 'Which job?'}</DialogTitle>
          <DialogDescription>{target ? 'Take photos with the camera, or add ones already on this device.' : customer ? `Photos for ${customer.name}` : 'Recent jobs are on top.'}</DialogDescription>
        </DialogHeader>
        {!target && (
          <JobChooser
            customer={customer}
            onPick={(j) => setTarget(j ? { jobId: j.id, customerId: j.customerId, label: j.name } : { jobId: null, customerId: customer!.id, label: customer!.name })}
          />
        )}
        {target && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button size="lg" onClick={openCamera} data-testid="button-open-camera"><Camera /> Camera</Button>
            <Button variant="outline" size="lg" onClick={openLibrary} data-testid="button-open-library"><ImagePlus /> From library</Button>
            <Button variant="ghost" className="sm:col-span-2" onClick={() => setTarget(null)} data-testid="button-change-job">Choose another job</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** A searchable list of jobs (recent first), or a customer's jobs plus "no job". */
function JobChooser({ customer, onPick, pickLabel }: { customer?: { id: string; name: string }; onPick: (j: PickerJob | null) => void; pickLabel?: string }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const url = customer ? `/api/photos/jobs?customerId=${customer.id}` : `/api/photos/jobs${debounced ? `?q=${encodeURIComponent(debounced)}` : ''}`;
  const { data, isLoading, error } = useQuery<{ jobs: PickerJob[] }>({ queryKey: [url] });
  const jobs = (data?.jobs ?? []).filter((j) => !customer || !q || j.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="space-y-2">
      {!customer && <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search jobs or customers" data-testid="input-job-search" />}
      <div className="max-h-[50dvh] divide-y divide-line overflow-y-auto rounded-xl border border-line bg-surface" data-testid="list-pick-job">
        {isLoading && <p className="py-4 text-center text-sm text-muted-foreground">Loading…</p>}
        {error && <p className="py-4 text-center text-sm text-muted-foreground">{errText(error)}</p>}
        {customer && (
          <button onClick={() => onPick(null)} className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-surface-sunk" data-testid="pick-no-job">
            <span><span className="font-medium">{customer.name}</span><span className="block text-xs text-muted-foreground">No job (the customer)</span></span>
          </button>
        )}
        {jobs.map((j) => (
          <button key={j.id} onClick={() => onPick(j)} className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-surface-sunk" data-testid={`pick-job-${j.id}`}>
            <span className="min-w-0">
              <span className="block break-words font-medium">{j.name}</span>
              <span className="block truncate text-xs text-muted-foreground">{[j.customerName, j.number].filter(Boolean).join(' · ')}</span>
            </span>
            {j.recent && <Badge variant="secondary" className="shrink-0">Recent</Badge>}
            {pickLabel && <span className="shrink-0 text-xs text-primary">{pickLabel}</span>}
          </button>
        ))}
        {!isLoading && !jobs.length && !customer && <p className="py-4 text-center text-sm text-muted-foreground">No jobs found.</p>}
      </div>
    </div>
  );
}

function MoveDialog({ ids, onClose, onMoved }: { ids: string[]; onClose: () => void; onMoved: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const move = async (j: PickerJob | null) => {
    if (!j) return;
    try {
      await post('/api/photos/move', { ids, jobId: j.id });
      toast({ title: `${ids.length} photo(s) moved to ${j.name}` });
      await invalidatePhotos(qc);
      onMoved();
    } catch (err) { toast({ title: 'Not moved', description: errText(err), variant: 'destructive' }); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg" data-testid="dialog-move-photos">
        <DialogHeader>
          <DialogTitle>Move {ids.length} photo{ids.length === 1 ? '' : 's'}</DialogTitle>
          <DialogDescription>Choose the job they belong to.</DialogDescription>
        </DialogHeader>
        <JobChooser onPick={move} />
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button></DialogFooter>
      </DialogContent>
    </Dialog>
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
  const url = useMemo(() => { const b = item.prepared?.thumbnail ?? item.file; return b ? URL.createObjectURL(b) : null; }, [item.prepared, item.file]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return url ? <img src={url} alt="" className="size-12 shrink-0 rounded object-cover" /> : <div className="size-12 shrink-0 rounded bg-muted" />;
}

const STATUS: Record<QueueItem['status'], string> = { preparing: 'Preparing…', waiting: 'Waiting', uploading: 'Uploading', failed: 'Not uploaded' };

/** A small floating dock while photos are waiting or uploading; opens the list with progress, retry and remove. */
export function UploadDock() {
  const items = useUploadQueue();
  const [open, setOpen] = useState(false);
  useEffect(() => { startQueue(); }, []);
  if (!items.length) return null;
  const uploading = items.find((i) => i.status === 'uploading');
  const failed = items.filter((i) => i.status === 'failed').length;
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const summary = failed ? `${failed} not uploaded` : offline ? `${items.length} waiting for signal` : uploading ? `Uploading ${items.length} photo${items.length === 1 ? '' : 's'} · ${Math.round(uploading.progress * 100)}%` : `${items.length} photo${items.length === 1 ? '' : 's'} to upload`;
  return (
    <div className="fixed right-3 z-40 flex max-w-[calc(100vw-1.5rem)] flex-col items-end gap-2" style={{ bottom: 'max(0.75rem, calc(var(--shell-bottom-inset) + 0.5rem))' }} data-testid="upload-dock">
      {open && (
        <Card className="w-80 max-w-full shadow-lg" data-testid="upload-queue">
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
      <button onClick={() => setOpen((o) => !o)} className={cn('flex min-h-10 items-center gap-2 rounded-full px-4 py-2 text-sm font-medium shadow-lg', failed ? 'bg-destructive text-destructive-foreground' : 'bg-primary text-primary-foreground')} data-testid="button-upload-dock">
        <CloudUpload className="size-4" /> <span data-testid="text-upload-summary">{summary}</span>
      </button>
    </div>
  );
}
