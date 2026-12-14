// Photos UI pieces shared by the job tab, the customer tab and the Photos page (docs/features/photos.md):
// the timeline (grouped by day, newest first), selection with zip download and move, the full-screen viewer with
// swipe, caption, tags and markup, the "Take photos" button with its job picker, and the upload queue dock.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'wouter';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Camera, CheckCircle2, ChevronLeft, ChevronRight, CloudUpload, Download, FolderInput, ImagePlus, MapPin, PenLine, RotateCcw, Trash2, X,
} from 'lucide-react';
import type { PhotoView } from '@shared/photos';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { ApiError, del, get, patch, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { MarkupEditor } from './markup';
import { addPhotos, remove, retry, retryAll, startQueue, useUploadQueue, type QueueItem } from './queue';

// ---------- Access and data ----------

type Access = Record<string, string> | undefined;
const lvl = (a: Access, m: string) => a?.[m] ?? 'none';
export function usePhotoAccess() {
  const { user } = useAuth();
  const a = user?.access as Access;
  const see = lvl(a, 'photos') !== 'none' && lvl(a, 'crm') !== 'none';
  return { see, take: see && ['edit', 'manage'].includes(lvl(a, 'photos')), admin: !!user?.isAdmin && see };
}

const errText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');
export const invalidatePhotos = (qc: ReturnType<typeof useQueryClient>) => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/api/photos') });

const PAGE = 60;
export function usePhotoList(params: Record<string, string | undefined>) {
  const qs = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1])).toString();
  return useInfiniteQuery({
    queryKey: [`/api/photos?${qs}`, 'list'],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => get<{ photos: PhotoView[]; total: number; permissions: { take: boolean; delete: boolean } }>(`/api/photos?${qs}${qs ? '&' : ''}limit=${PAGE}&offset=${pageParam}`),
    getNextPageParam: (last, all) => { const n = all.reduce((s, p) => s + p.photos.length, 0); return n < last.total ? n : undefined; },
  });
}

export interface Facets {
  jobs: Array<{ id: string; name: string; customerName: string | null; count: number }>;
  customers: Array<{ id: string; name: string; count: number }>;
  tags: Array<{ tag: string; count: number }>;
  people: Array<{ id: string; name: string; count: number }>;
}
export const useFacets = (customerId?: string) => useQuery<Facets>({ queryKey: [`/api/photos/facets${customerId ? `?customerId=${customerId}` : ''}`] });

const dayKey = (iso: string) => new Date(iso).toLocaleDateString('en-CA');
const dayLabel = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' });
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

// ---------- Timeline ----------

export function PhotoTimeline({ params, emptyText, showJob = false, testId = 'photo-timeline' }: { params: Record<string, string | undefined>; emptyText: string; showJob?: boolean; testId?: string }) {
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

  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const ids = [...selected];
  const deleteSelected = async () => {
    if (!window.confirm(`Delete ${ids.length} photo(s)? Admins can restore them later.`)) return;
    try { for (const id of ids) await del(`/api/photos/${id}`); toast({ title: `${ids.length} photo(s) deleted` }); setSelected(new Set()); setSelecting(false); await invalidatePhotos(qc); } catch (err) { toast({ title: 'Not deleted', description: errText(err), variant: 'destructive' }); }
  };

  if (q.isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (q.error) return <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">{errText(q.error)}</CardContent></Card>;
  return (
    <div data-testid={testId}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-small text-ink-muted" data-testid="text-photo-count">{total} photo{total === 1 ? '' : 's'}</span>
        {photos.length > 0 && (
          <Button variant="ghost" size="sm" className="-mr-2 text-brand" onClick={() => { setSelecting((s) => !s); setSelected(new Set()); }} data-testid="button-select-photos">
            {selecting ? 'Done' : 'Select'}
          </Button>
        )}
      </div>
      {photos.length === 0 && <p className="rounded-xl bg-surface px-4 py-10 text-center text-small text-ink-muted shadow-card" data-testid="text-no-photos">{emptyText}</p>}
      <div className="space-y-4">
        {groups.map((g) => (
          <section key={g.key} data-testid={`photo-day-${g.key}`}>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <h3 className="text-small font-semibold text-ink">{g.label} <span className="font-normal text-ink-muted">· {g.items.length}</span></h3>
              {selecting && (
                <button className="text-xs font-medium text-brand" onClick={() => setSelected((s) => { const n = new Set(s); const all = g.items.every((x) => n.has(x.p.id)); for (const x of g.items) { if (all) n.delete(x.p.id); else n.add(x.p.id); } return n; })}>
                  Select day
                </button>
              )}
            </div>
            <div className="grid grid-cols-3 gap-0.5 sm:grid-cols-4 sm:gap-1 md:grid-cols-6 lg:grid-cols-8">
              {g.items.map(({ p, index }) => (
                <button
                  key={p.id} type="button" title={p.caption ?? undefined}
                  onClick={() => (selecting ? toggle(p.id) : setOpen(index))}
                  className={cn('group relative aspect-square overflow-hidden rounded-[4px] bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', selected.has(p.id) && 'ring-2 ring-primary')}
                  data-testid={`photo-tile-${p.id}`} data-selected={selected.has(p.id) || undefined}
                >
                  <img src={p.urls.thumb} alt={p.caption ?? 'Photo'} loading="lazy" className="size-full object-cover" />
                  {p.hasMarkup && <span className="absolute left-1 top-1 rounded bg-black/55 p-0.5 text-white" title="Marked up"><PenLine className="size-3" /></span>}
                  {selecting && <span className={cn('absolute right-1 top-1 flex size-5 items-center justify-center rounded-full border-[1.5px] border-white shadow-sm', selected.has(p.id) ? 'bg-primary' : 'bg-black/25')}>{selected.has(p.id) && <CheckCircle2 className="size-3.5 text-white" />}</span>}
                  {(showJob || p.caption) && (
                    <span className="absolute inset-x-0 bottom-0 line-clamp-2 bg-gradient-to-t from-black/70 to-transparent px-1.5 pb-1 pt-4 text-left text-[11px] leading-[14px] text-white">
                      {p.caption ?? (showJob ? p.jobName ?? p.customerName : '')}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
      {q.hasNextPage && (
        <div className="mt-4 text-center"><Button variant="outline" size="sm" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage} data-testid="button-more-photos">{q.isFetchingNextPage ? 'Loading…' : 'Load more'}</Button></div>
      )}
      {selecting && (
        <div className="sticky z-20 mt-4 flex flex-wrap items-center gap-1.5 border-t border-line bg-background/95 py-2 backdrop-blur" style={{ bottom: 'var(--shell-bottom-bar)', paddingBottom: 'max(0.75rem, var(--shell-bottom-safe))' }} data-testid="bar-photo-selection">
          <span className="mr-auto text-sm font-medium" data-testid="text-selected-count">{ids.length} selected</span>
          <Button variant="outline" size="sm" asChild disabled={!ids.length}>
            <a href={ids.length ? `/api/photos/zip?ids=${ids.join(',')}` : undefined} download aria-disabled={!ids.length} data-testid="button-download-zip"><Download /> Download zip</a>
          </Button>
          {access.take && <Button variant="outline" size="sm" disabled={!ids.length} onClick={() => setMoving(true)} data-testid="button-move-photos"><FolderInput /> Move</Button>}
          {access.admin && <Button variant="destructive" size="sm" disabled={!ids.length} onClick={deleteSelected} data-testid="button-delete-photos"><Trash2 /> Delete</Button>}
        </div>
      )}
      {moving && <MoveDialog ids={ids} onClose={() => setMoving(false)} onMoved={() => { setMoving(false); setSelected(new Set()); setSelecting(false); }} />}
      {open !== null && photos[open] && (
        <PhotoViewer photos={photos} index={open} onIndex={(i) => { setOpen(i); if (i >= photos.length - 3 && q.hasNextPage) void q.fetchNextPage(); }} onClose={() => setOpen(null)} />
      )}
    </div>
  );
}

// ---------- Viewer ----------

export function PhotoViewer({ photos, index, onIndex, onClose }: { photos: PhotoView[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const p = photos[index]!;
  const qc = useQueryClient();
  const { toast } = useToast();
  const access = usePhotoAccess();
  const [showOriginal, setShowOriginal] = useState(false);
  const [marking, setMarking] = useState(false);
  const [current, setCurrent] = useState<PhotoView>(p);
  const startX = useRef<number | null>(null);
  useEffect(() => { setCurrent(p); setShowOriginal(false); }, [p]);
  const go = (d: number) => { const i = index + d; if (i >= 0 && i < photos.length) onIndex(i); };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (marking || (e.target as HTMLElement)?.closest('input, textarea')) return;
      if (e.key === 'ArrowRight') go(1);
      if (e.key === 'ArrowLeft') go(-1);
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', key);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', key); document.body.style.overflow = overflow; };
  });
  const changed = (np: PhotoView) => { setCurrent(np); void invalidatePhotos(qc); };
  const src = current.urls.annotated && !showOriginal ? current.urls.annotated : current.urls.display;
  const mapUrl = current.lat != null && current.lng != null ? `https://www.google.com/maps/search/?api=1&query=${current.lat},${current.lng}` : null;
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
  const nav = 'inline-flex size-9 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-sm hover:bg-black/65 disabled:opacity-30';
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white md:flex-row" role="dialog" aria-modal="true" aria-label="Photo" data-testid="photo-viewer"
      style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <div
        className="relative flex min-h-0 flex-1 items-center justify-center"
        onPointerDown={(e) => { startX.current = e.clientX; }}
        onPointerUp={(e) => { if (startX.current !== null) { const dx = e.clientX - startX.current; if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1); } startX.current = null; }}
        style={{ touchAction: 'pan-y' }} data-testid="photo-viewer-stage"
      >
        <img src={src} alt={current.caption ?? 'Photo'} className="max-h-full max-w-full select-none object-contain" draggable={false} data-testid="img-photo-full" data-variant={current.urls.annotated && !showOriginal ? 'annotated' : 'display'} />
        <button className={cn(nav, 'absolute left-2 top-2')} onClick={onClose} aria-label="Close" data-testid="button-close-viewer"><X className="size-5" /></button>
        <span className="absolute left-1/2 top-4 -translate-x-1/2 rounded-full bg-black/50 px-2 py-0.5 text-xs" data-testid="text-viewer-position">{index + 1} / {photos.length}</span>
        <button className={cn(nav, 'absolute left-2 top-1/2 -translate-y-1/2')} onClick={() => go(-1)} disabled={index === 0} aria-label="Previous photo" data-testid="button-prev-photo"><ChevronLeft className="size-5" /></button>
        <button className={cn(nav, 'absolute right-2 top-1/2 -translate-y-1/2')} onClick={() => go(1)} disabled={index === photos.length - 1} aria-label="Next photo" data-testid="button-next-photo"><ChevronRight className="size-5" /></button>
      </div>
      <div className="max-h-[45dvh] shrink-0 space-y-3 overflow-y-auto bg-background px-4 py-3 text-foreground md:max-h-none md:w-80 md:border-l md:border-line" data-testid="photo-details">
        {current.deletedAt && <Badge variant="destructive">Deleted</Badge>}
        <CaptionField photo={current} onChanged={changed} />
        <TagField photo={current} onChanged={changed} />
        <div className="space-y-0.5 text-small">
          <div className="text-ink-muted" data-testid="text-photo-when">{when(current.takenAt)}{current.takenByName ? ` · ${current.takenByName}` : ''}{current.source === 'companycam' ? ' · from CompanyCam' : ''}</div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {current.jobId && <Link href={`/projects/${current.jobId}?tab=photos`} className="font-medium text-primary hover:underline touch:inline-flex touch:min-h-10 touch:items-center" onClick={onClose}>{current.jobName}</Link>}
            {current.customerId && <Link href={`/customers/${current.customerId}?tab=photos`} className="text-muted-foreground hover:underline touch:inline-flex touch:min-h-10 touch:items-center" onClick={onClose}>{current.customerName}</Link>}
            {mapUrl && <a href={mapUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline touch:min-h-10" data-testid="link-photo-map"><MapPin className="size-4" /> Map</a>}
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5 border-t border-line pt-3">
          {current.canEdit && <Button variant="outline" size="sm" onClick={() => setMarking(true)} data-testid="button-markup"><PenLine /> {current.hasMarkup ? 'Edit markup' : 'Mark up'}</Button>}
          {current.urls.annotated && (
            <Button variant="outline" size="sm" onClick={() => setShowOriginal((s) => !s)} aria-pressed={showOriginal} data-testid="button-show-original">{showOriginal ? 'Show markup' : 'Show original'}</Button>
          )}
          <Button variant="outline" size="sm" asChild><a href={`${current.urls.original}${current.urls.original.includes('?') ? '&' : '?'}download=1`} data-testid="button-download-photo"><Download /> Download</a></Button>
          {access.admin && <Button variant={current.deletedAt ? 'outline' : 'destructive'} size="sm" onClick={restoreOrDelete} data-testid={current.deletedAt ? 'button-restore-photo' : 'button-delete-photo'}>{current.deletedAt ? <><RotateCcw /> Restore</> : <><Trash2 /> Delete</>}</Button>}
        </div>
      </div>
      {marking && <MarkupEditor photo={current} onClose={() => setMarking(false)} onSaved={(np) => { setMarking(false); setShowOriginal(false); changed(np); }} />}
    </div>
  );
}

function CaptionField({ photo, onChanged }: { photo: PhotoView; onChanged: (p: PhotoView) => void }) {
  const { toast } = useToast();
  const [value, setValue] = useState(photo.caption ?? '');
  const [saving, setSaving] = useState(false);
  useEffect(() => { setValue(photo.caption ?? ''); }, [photo.id, photo.caption]);
  if (!photo.canEdit) return <p className="whitespace-pre-wrap text-sm" data-testid="text-photo-caption">{photo.caption || <span className="text-muted-foreground">No caption</span>}</p>;
  const save = async () => {
    if (value.trim() === (photo.caption ?? '')) return;
    setSaving(true);
    try { onChanged(await patch<PhotoView>(`/api/photos/${photo.id}`, { caption: value.trim() || null })); toast({ title: 'Caption saved' }); } catch (err) { toast({ title: 'Not saved', description: errText(err), variant: 'destructive' }); } finally { setSaving(false); }
  };
  return (
    <div>
      <label className="mb-1 block text-xs font-medium text-ink-muted" htmlFor={`caption-${photo.id}`}>Caption{saving ? ' · saving…' : ''}</label>
      <Textarea id={`caption-${photo.id}`} value={value} onChange={(e) => setValue(e.target.value)} onBlur={save} maxLength={2000} rows={2} placeholder="What does this show?"
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void save(); } }} className="text-base md:text-sm" data-testid="input-photo-caption" />
    </div>
  );
}

function TagField({ photo, onChanged }: { photo: PhotoView; onChanged: (p: PhotoView) => void }) {
  const { toast } = useToast();
  const { data: facets } = useFacets();
  const [text, setText] = useState('');
  const save = async (tags: string[]) => {
    try { onChanged(await patch<PhotoView>(`/api/photos/${photo.id}`, { tags })); } catch (err) { toast({ title: 'Tags not saved', description: errText(err), variant: 'destructive' }); }
  };
  const add = () => {
    const t = text.trim().toLowerCase();
    setText('');
    if (t && !photo.tags.includes(t)) void save([...photo.tags, t]);
  };
  const suggestions = (facets?.tags ?? []).map((t) => t.tag).filter((t) => !photo.tags.includes(t) && (!text || t.includes(text.toLowerCase()))).slice(0, 8);
  return (
    <div data-testid="photo-tags">
      <div className="mb-1 text-xs font-medium text-ink-muted">Tags</div>
      <div className="flex flex-wrap gap-1.5">
        {photo.tags.map((t) => (
          <Badge key={t} variant="secondary" className="gap-0.5 rounded-full px-2 py-0 text-xs font-medium" data-testid={`tag-${t}`}>
            {t}
            {photo.canEdit && <button onClick={() => save(photo.tags.filter((x) => x !== t))} aria-label={`Remove tag ${t}`} className="-mr-1 inline-flex size-5 items-center justify-center rounded-full hover:bg-black/10" data-tap="inline"><X className="size-3" /></button>}
          </Badge>
        ))}
        {!photo.tags.length && !photo.canEdit && <span className="text-sm text-muted-foreground">None</span>}
      </div>
      {photo.canEdit && (
        <>
          <form className="mt-2 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); add(); }}>
            <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a tag" maxLength={40} className="h-9 text-base md:text-sm" data-testid="input-photo-tag" />
            <Button type="submit" variant="outline" size="sm" className="h-9" disabled={!text.trim()} data-testid="button-add-tag">Add</Button>
          </form>
          {suggestions.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1" data-testid="tag-suggestions">
              {suggestions.map((t) => (
                <button key={t} onClick={() => save([...photo.tags, t])} className="rounded-full bg-surface-sunk px-2.5 py-1 text-xs text-ink-muted hover:text-ink" data-testid={`suggest-tag-${t}`}>+ {t}</button>
              ))}
            </div>
          )}
        </>
      )}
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
export function TakePhotosButtons({ target, compact = false }: { target: Target; compact?: boolean }) {
  const queue = useQueuePhotos();
  const { inputs, openCamera, openLibrary } = useFileInputs((fs) => queue(fs, target));
  return (
    <div className="flex gap-2" data-testid="take-photos">
      {inputs}
      <Button onClick={openCamera} data-testid="button-take-photos"><Camera /> {compact ? 'Photos' : 'Take photos'}</Button>
      <Button variant="outline" onClick={openLibrary} aria-label="Add photos from the library" title="Add from library" data-testid="button-add-from-library"><ImagePlus />{compact ? null : <span className="hidden sm:inline">From library</span>}</Button>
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
export function TakePhotosDialogButton({ customer, label = 'Take photos', variant = 'default' }: { customer?: { id: string; name: string }; label?: string; variant?: 'default' | 'outline' }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)} data-testid="button-take-photos"><Camera /> {label}</Button>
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
      {!customer && <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search jobs or customers" className="h-10 text-base md:text-sm" data-testid="input-job-search" />}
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
              <Button variant="ghost" size="sm" className="touch:min-h-10" onClick={retryAll}>Retry now</Button>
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
