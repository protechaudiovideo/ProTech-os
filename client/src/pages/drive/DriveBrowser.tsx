import { FieldStack } from '@/components/ui/field-stack';
import { groupedRows } from '@/components/ui/collection-styles';
// The Files browser (docs/features/files.md, FIL-040..052): one component for the Files module and the Files tab on
// a customer's and a job's page. List or grid, sort, breadcrumbs, upload (several files, drag and drop on desktop,
// the phone's file and camera pickers) with progress, preview of images, PDFs and videos in the page, download,
// rename, move, new folder, trash. Documents other modules keep for the customer or job show read-only
// ("From Sign"). What a person may do comes from the server, which checks it again.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Briefcase, Camera, ChevronRight, Download, ExternalLink, File, FileImage, FileText, FileVideo, FileAudio, Folder, FolderInput, FolderPlus,
  LayoutGrid, List, Lock, MoreHorizontal, Trash2, Upload, Users, X,
} from 'lucide-react';
import { EditIcon } from '@/components/ds/edit-icon';
import { previewKind, type DriveFileEntry, type DriveFolderEntry, type DriveLinkedEntry, type DriveListing } from '@shared/drive';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { ApiError, patch, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { uploadFile } from './upload';

const PdfPages = lazy(() => import('@/pages/sign/components/pdf-pages').then((m) => ({ default: m.PdfPages })));

export const listKey = (at: string) => `/api/drive/list?at=${encodeURIComponent(at)}`;

/** The Files module's address for a place. */
export function pathFor(at: string) {
  if (at === 'root') return '/files';
  if (at === 'customers') return '/files/customers';
  const [kind, id] = at.split(':');
  return `/files/${kind}/${id}`;
}

export function errorText(err: unknown) {
  return err instanceof ApiError || err instanceof Error ? err.message : 'Something went wrong.';
}

export function formatSize(bytes: number | null) {
  if (bytes === null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function formatDate(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

export function FileIcon({ type, className }: { type: string; className?: string }) {
  const kind = previewKind(type);
  const Icon = kind === 'image' || type.startsWith('image/') ? FileImage : kind === 'video' ? FileVideo : kind === 'audio' ? FileAudio : type === 'application/pdf' || type.startsWith('text/') ? FileText : File;
  return <Icon className={cn('shrink-0 text-muted-foreground', className)} />;
}

function FolderIcon({ kind, className }: { kind: DriveFolderEntry['kind']; className?: string }) {
  const Icon = kind === 'customers' || kind === 'customer' ? Users : kind === 'job' ? Briefcase : Folder;
  return <Icon className={cn('shrink-0 text-primary', className)} />;
}

export function useInvalidateDrive() {
  const qc = useQueryClient();
  return useCallback(() => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/api/drive') }), [qc]);
}

type SortKey = 'name' | 'modified' | 'size';
type View = 'list' | 'grid';

function stored<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  try {
    const v = localStorage.getItem(key) as T | null;
    return v && allowed.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}
function remember(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* a per-browser convenience */ }
}

interface UploadRow { key: string; name: string; size: number; progress: number; status: 'waiting' | 'uploading' | 'done' | 'error' | 'cancelled'; error?: string; controller: AbortController }

export type Previewable = { name: string; contentType: string; url: string; size: number | null; source?: string; sourceHref?: string | null };

// ---------- The browser ----------

export function DriveBrowser({ at, onNavigate, rootAt, toolbarExtra, folderFilter, uploadRef }: {
  /** The standalone Files page puts Upload next to search. Embedded folders keep their local button. */
  uploadRef?: (input: HTMLInputElement | null) => void;
  folderFilter?: string;
  at: string;
  onNavigate: (at: string) => void;
  /** Embedded in a customer's or job's page: the path starts at this place. */
  rootAt?: string;
  toolbarExtra?: ReactNode;
}) {
  const { data, isLoading, error, refetch, isFetching } = useQuery<DriveListing>({ queryKey: [listKey(at)] });
  const invalidate = useInvalidateDrive();
  const { toast } = useToast();
  const [view, setView] = useState<View>(() => stored('drive:view', 'list', ['list', 'grid'] as const));
  const [sort, setSort] = useState<SortKey>(() => stored('drive:sort', 'name', ['name', 'modified', 'size'] as const));
  const [embeddedFilter, setFilter] = useState('');
  const filter = folderFilter ?? embeddedFilter;
  const linked = useRef<HTMLElement>(null);
  const [uploads, setUploads] = useState<UploadRow[]>([]);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<Previewable | null>(null);
  const [rename, setRename] = useState<{ type: 'file' | 'folder'; id: string; name: string } | null>(null);
  const [move, setMove] = useState<{ type: 'file' | 'folder'; id: string; name: string } | null>(null);
  const [newFolder, setNewFolder] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);

  useEffect(() => { setFilter(''); }, [at]);

  const canUpload = !!data?.canUpload;

  const startUploads = useCallback((list: FileList | File[]) => {
    const files = Array.from(list).filter((f) => f.size > 0 || f.type);
    if (!files.length) return;
    const target = at;
    const rows: UploadRow[] = files.map((f, i) => ({ key: `${Date.now()}-${i}-${f.name}`, name: f.name, size: f.size, progress: 0, status: 'waiting', controller: new AbortController() }));
    setUploads((u) => [...u.filter((r) => r.status === 'uploading' || r.status === 'waiting'), ...rows]);
    const update = (key: string, patchRow: Partial<UploadRow>) => setUploads((u) => u.map((r) => (r.key === key ? { ...r, ...patchRow } : r)));
    // Three at a time.
    let next = 0;
    const worker = async () => {
      while (next < files.length) {
        const i = next++;
        const row = rows[i]!;
        if (row.controller.signal.aborted) continue;
        update(row.key, { status: 'uploading' });
        try {
          await uploadFile(target, files[i]!, (p) => update(row.key, { progress: p }), row.controller.signal);
          update(row.key, { status: 'done', progress: 1 });
          void invalidate();
        } catch (err) {
          const cancelled = row.controller.signal.aborted;
          update(row.key, { status: cancelled ? 'cancelled' : 'error', error: cancelled ? undefined : errorText(err) });
        }
      }
    };
    void Promise.all([worker(), worker(), worker()]);
  }, [at, invalidate]);

  const sortedFolders = useMemo(() => {
    // Clients already has a section in the standalone Files navigation.
    const list = (data?.folders ?? []).filter(folder => rootAt || folder.kind !== 'customers');
    const f = filter.trim().toLowerCase();
    const shown = f ? list.filter((x) => x.name.toLowerCase().includes(f)) : list;
    // Job folders keep the server's order (active first) when sorting by name.
    if (sort === 'modified') shown.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
    return shown;
  }, [data?.folders, sort, filter, rootAt]);

  const sortedFiles = useMemo(() => {
    const list = [...(data?.files ?? [])];
    const f = filter.trim().toLowerCase();
    const shown = f ? list.filter((x) => x.name.toLowerCase().includes(f)) : list;
    if (sort === 'name') shown.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    if (sort === 'modified') shown.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (sort === 'size') shown.sort((a, b) => b.size - a.size);
    return shown;
  }, [data?.files, sort, filter]);

  const crumbs = useMemo(() => {
    const all = data?.breadcrumbs ?? [];
    if (!rootAt) return all;
    const start = all.findIndex((c) => c.at === rootAt);
    return start >= 0 ? all.slice(start) : all.slice(-1);
  }, [data?.breadcrumbs, rootAt]);

  const act = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      await invalidate();
      toast({ title: done });
    } catch (err) {
      toast({ title: 'That did not work', description: errorText(err), variant: 'destructive' });
    }
  };
  const trash = (type: 'file' | 'folder', id: string, name: string) => act(() => post(`/api/drive/${type === 'file' ? 'files' : 'folders'}/${id}/trash`), `${name} moved to the trash`);
  const toggleAdminsOnly = (f: DriveFolderEntry) => act(() => patch(`/api/drive/folders/${f.id}`, { adminsOnly: !f.adminsOnly }), f.adminsOnly ? `${f.name} is visible to everyone with Files` : `${f.name} is now admins only`);

  const openFile = (f: DriveFileEntry | DriveLinkedEntry) => {
    const linked = 'source' in f;
    if (previewKind(f.contentType)) setPreview({ name: f.name, contentType: f.contentType, url: f.url, size: f.size, source: linked ? f.source : undefined, sourceHref: linked ? f.sourceHref : undefined });
    else window.location.href = `${f.url}?download=1`;
  };

  const dropHandlers = canUpload ? {
    onDragEnter: (e: React.DragEvent) => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); dragDepth.current++; setDragging(true); },
    onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); },
    onDragLeave: () => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); },
    onDrop: (e: React.DragEvent) => { e.preventDefault(); dragDepth.current = 0; setDragging(false); if (e.dataTransfer.files.length) startUploads(e.dataTransfer.files); },
  } : {};

  if (error) return <Card><CardContent className="py-8 text-center text-sm text-muted-foreground" data-testid="drive-error">
    <p role="alert">Couldn’t open this folder. Check your connection or ask the folder owner about access.</p>
    <Button className="mt-3" disabled={isFetching} onClick={() => void refetch()}>{isFetching ? 'Retrying…' : 'Retry'}</Button>
  </CardContent></Card>;
  if (isLoading || !data) return <p className="text-sm text-muted-foreground">Loading…</p>;

  const empty = !sortedFolders.length && !sortedFiles.length && (!data.linked.length || !!filter);

  return (
    <div className="relative min-w-0" {...dropHandlers} data-testid="drive-browser" data-at={data.at}>
      <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <nav aria-label="Folder path" className={cn("flex min-w-0 flex-1 flex-wrap items-center gap-0.5 text-small max-sm:basis-full", at === 'root' && !rootAt && 'sr-only')} data-testid="drive-breadcrumbs">
          {crumbs.map((c, i) => (
            <span key={c.at} className="flex min-w-0 items-center gap-0.5 max-sm:[&:has([aria-current])]:basis-full max-sm:[&:has([aria-current])>svg]:hidden">
              {i > 0 && <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
              {i === crumbs.length - 1 ? (
                <span className="font-semibold text-ink [overflow-wrap:anywhere]" aria-current="page">{c.at === 'customers' ? 'Clients' : c.label}</span>
              ) : (
                <button type="button" onClick={() => onNavigate(c.at)} className="break-words rounded px-1 text-brand hover:bg-brand-soft" data-testid={`crumb-${i}`}>{c.at === 'customers' ? 'Clients' : c.label}</button>
              )}
            </span>
          ))}
          {data.adminsOnly && <span className="ml-2 inline-flex items-center gap-1 text-xs text-ink-muted"><Lock className="size-3" /> Admins only</span>}
        </nav>
        <div className="flex flex-wrap items-center gap-1.5">
          {toolbarExtra}
          {canUpload && data.kind !== 'customers' && (
            <>
              <Button variant="outline" size="sm" onClick={() => setNewFolder(true)} aria-label="New folder" iconOnly="below-sm" data-testid="button-drive-new-folder"><FolderPlus /> <span className="hidden sm:inline">New folder</span></Button>
              {/* Phones: straight to the camera (the Upload picker also offers it on iPhone). */}
              <Button variant="outline" size="sm" className="sm:hidden" onClick={() => cameraInput.current?.click()} aria-label="Take a photo" iconOnly="always" data-testid="button-drive-camera"><Camera /></Button>
              {!uploadRef && <Button size="sm" onClick={() => fileInput.current?.click()} data-testid="button-drive-upload"><Upload /> Upload</Button>}
              <input ref={uploadRef ?? fileInput} type="file" multiple className="hidden" data-testid="drive-upload-input" onChange={(e) => { if (e.target.files) startUploads(e.target.files); e.target.value = ''; }} />
              <input ref={cameraInput} type="file" accept="image/*,video/*" capture="environment" className="hidden" data-testid="drive-camera-input" onChange={(e) => { if (e.target.files) startUploads(e.target.files); e.target.value = ''; }} />
            </>
          )}
        </div>
        {folderFilter == null && (data.kind === 'customers' || data.folders.length + data.files.length > 12 || !!filter) && (
          <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={data.kind === 'customers' ? 'Find a client…' : 'Filter this folder…'} aria-label={data.kind === 'customers' ? 'Find a client' : 'Filter this folder'} className="h-8 flex-1 sm:max-w-xs" data-testid="input-drive-filter" />
        )}
        <div className={cn('ml-auto shrink-0 items-center gap-1.5', data.folders.length + data.files.length === 0 ? 'hidden' : 'flex')}>
          <Select value={sort} onValueChange={(v) => { setSort(v as SortKey); remember('drive:sort', v); }}>
            <SelectTrigger className="h-8 w-[108px] sm:w-[132px]" aria-label="Sort" data-testid="select-drive-sort"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="name">Name</SelectItem>
              <SelectItem value="modified">Last changed</SelectItem>
              <SelectItem value="size">Size</SelectItem>
            </SelectContent>
          </Select>
          <div className="flex gap-0.5 rounded-lg bg-surface-sunk p-0.5" role="group" aria-label="View">
            <Button variant="ghost" size="icon" className={cn('size-9 rounded-lg sm:size-7 [&_svg]:size-4', view === 'list' ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted')} aria-label="List view" aria-pressed={view === 'list'} onClick={() => { setView('list'); remember('drive:view', 'list'); }} data-testid="button-drive-list-view"><List /></Button>
            <Button variant="ghost" size="icon" className={cn('size-9 rounded-lg sm:size-7 [&_svg]:size-4', view === 'grid' ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted')} aria-label="Grid view" aria-pressed={view === 'grid'} onClick={() => { setView('grid'); remember('drive:view', 'grid'); }} data-testid="button-drive-grid-view"><LayoutGrid /></Button>
          </div>
        </div>
      </div>

      {!!data.linked.length && !filter && (
        <Button type="button" variant="link" size="inline" className="mb-2 flex min-h-10 max-w-full justify-start text-left"
          onClick={() => linked.current?.focus()}>
          Linked documents ({data.linked.length}) · {[...new Set(data.linked.map(d => d.source))].join(', ')} ↓
        </Button>
      )}
      <UploadPanel uploads={uploads} onClear={() => setUploads((u) => u.filter((r) => r.status === 'uploading' || r.status === 'waiting'))} />

      {empty ? (
        <Card className={cn('border-line shadow-card', canUpload && 'border-dashed')}>
          <CardContent className="py-10 text-center text-small text-ink-muted" data-testid="drive-empty">
            {filter ? 'Nothing matches.' : canUpload ? <>This folder is empty. <span className="hidden md:inline">Drop files here or use </span><span className="md:hidden">Use </span>Upload.</> : 'This folder is empty.'}
          </CardContent>
        </Card>
      ) : view === 'list' ? (
        <div className={groupedRows} data-testid="drive-list">
          <div className="hidden grid-cols-[minmax(0,1fr)_8rem_6rem_2.5rem] gap-3 px-3 py-2 text-xs font-medium text-ink-muted md:grid">
            <span>Name</span><span>Last changed</span><span className="text-right">Size</span><span />
          </div>
          {sortedFolders.map((f) => (
            <Row key={f.at} name={f.kind === 'customers' ? 'Clients' : f.name} kind="folder" onOpen={() => onNavigate(f.at)} icon={<FolderIcon kind={f.kind} className="size-[18px]" />}
              badge={f.adminsOnly ? <span className="inline-flex shrink-0 items-center gap-1 text-xs font-normal text-ink-muted"><Lock className="size-3" /> Admins only</span> : null}
              date={formatDate(f.updatedAt)} size=""
              menu={f.canEdit && f.id ? <FolderMenu f={f} canSetAdminsOnly={data.canSetAdminsOnly} onRename={() => setRename({ type: 'folder', id: f.id!, name: f.name })} onMove={() => setMove({ type: 'folder', id: f.id!, name: f.name })} onTrash={() => trash('folder', f.id!, f.name)} onAdminsOnly={() => toggleAdminsOnly(f)} /> : null} />
          ))}
          {sortedFiles.map((f) => (
            <Row key={f.id} name={f.name} kind="file" onOpen={() => openFile(f)} icon={<FileIcon type={f.contentType} className="size-[18px]" />}
              date={formatDate(f.updatedAt)} size={formatSize(f.size)} meta={f.uploadedByName ? `Added by ${f.uploadedByName}` : undefined}
              menu={<FileMenu f={f} onPreview={previewKind(f.contentType) ? () => openFile(f) : undefined} onRename={() => setRename({ type: 'file', id: f.id, name: f.name })} onMove={() => setMove({ type: 'file', id: f.id, name: f.name })} onTrash={() => trash('file', f.id, f.name)} />} />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" data-testid="drive-grid">
          {sortedFolders.map((f) => (
            <Tile key={f.at} name={f.kind === 'customers' ? 'Clients' : f.name} kind="folder" onOpen={() => onNavigate(f.at)} visual={<FolderIcon kind={f.kind} className="size-8" />}
              menu={f.canEdit && f.id ? <FolderMenu f={f} canSetAdminsOnly={data.canSetAdminsOnly} onRename={() => setRename({ type: 'folder', id: f.id!, name: f.name })} onMove={() => setMove({ type: 'folder', id: f.id!, name: f.name })} onTrash={() => trash('folder', f.id!, f.name)} onAdminsOnly={() => toggleAdminsOnly(f)} /> : null} />
          ))}
          {sortedFiles.map((f) => (
            <Tile key={f.id} name={f.name} kind="file" onOpen={() => openFile(f)} meta={formatSize(f.size)}
              visual={previewKind(f.contentType) === 'image' && f.size < 15 * 1024 * 1024 ? <img src={f.url} alt="" loading="lazy" className="h-full w-full object-cover" /> : <FileIcon type={f.contentType} className="size-6" />}
              menu={<FileMenu f={f} onPreview={previewKind(f.contentType) ? () => openFile(f) : undefined} onRename={() => setRename({ type: 'file', id: f.id, name: f.name })} onMove={() => setMove({ type: 'file', id: f.id, name: f.name })} onTrash={() => trash('file', f.id, f.name)} />} />
          ))}
        </div>
      )}

      {data.linked.length > 0 && !filter && (
        <section ref={linked} tabIndex={-1} className="mt-5 scroll-mt-10" aria-label="From other modules" data-testid="drive-linked">
          <h2 className="mb-1.5 px-1 text-small font-semibold text-ink-muted">From other modules <span className="font-normal">· read-only</span></h2>
          <div className={groupedRows}>
            {data.linked.map((d) => (
              <Row key={d.id} name={d.name} kind="linked" onOpen={() => openFile(d)} icon={<FileIcon type={d.contentType} className="size-[18px]" />}
                badge={<span className="shrink-0 rounded-[6px] bg-surface-sunk px-1.5 py-px text-[11px] font-medium text-ink-muted" data-testid="badge-linked-source">From {d.source}</span>}
                date={formatDate(d.updatedAt)} size={formatSize(d.size)} meta={d.note ?? undefined}
                menu={<LinkedMenu d={d} onPreview={previewKind(d.contentType) ? () => openFile(d) : undefined} />} />
            ))}
          </div>
        </section>
      )}

      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-primary/5" data-testid="drive-drop-overlay">
          <p className="rounded-md bg-background px-4 py-2 text-sm font-medium shadow">Drop to upload to {data.name}</p>
        </div>
      )}

      <PreviewDialog file={preview} onClose={() => setPreview(null)} />
      <NameDialog
        open={newFolder} title="New folder" label="Folder name" initial="" submitLabel="Create" testId="dialog-new-folder"
        inheritedPrivate={data.adminsOnly} adminsOnlyOption={data.canSetAdminsOnly}
        onClose={() => setNewFolder(false)}
        onSubmit={async (name, adminsOnly) => { await post('/api/drive/folders', { at: data.at, name, adminsOnly }); await invalidate(); }}
      />
      <NameDialog
        open={!!rename} title={rename?.type === 'folder' ? 'Rename folder' : 'Rename file'} label="Name" initial={rename?.name ?? ''} submitLabel="Rename" testId="dialog-rename"
        onClose={() => setRename(null)}
        onSubmit={async (name) => { if (!rename) return; await patch(`/api/drive/${rename.type === 'file' ? 'files' : 'folders'}/${rename.id}`, { name }); await invalidate(); }}
      />
      {move && <MoveDialog item={move} startAt={data.at} onClose={() => setMove(null)} onMoved={async (where) => { setMove(null); await invalidate(); toast({ title: `Moved to ${where}` }); }} />}
    </div>
  );
}

// ---------- Rows, tiles and menus ----------

function Row({ name, kind, onOpen, icon, badge, date, size, meta, menu }: {
  name: string; kind: 'folder' | 'file' | 'linked'; onOpen: () => void; icon: ReactNode; badge?: ReactNode; date: string; size: string; meta?: string; menu: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_2rem] items-center gap-2 py-1 pl-3 pr-1.5 hover:bg-surface-sunk/60 md:grid-cols-[minmax(0,1fr)_8rem_6rem_2rem] md:gap-3" data-testid="drive-row" data-kind={kind} data-name={name}>
      <button type="button" onClick={onOpen} className="flex min-h-10 min-w-0 items-center gap-2.5 py-0.5 text-left" data-testid={`open-${kind}`}>
        {icon}
        <span className="min-w-0">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2"><span className="break-words text-[14px] font-medium leading-[19px] text-ink [overflow-wrap:anywhere]">{name}</span>{badge}</span>
          {(meta || date || size) && (
            <span className="block truncate text-xs text-ink-muted">
              <span className="md:hidden">{[size, date].filter(Boolean).join(' · ')}{meta && (size || date) ? ' · ' : ''}</span>{meta}
            </span>
          )}
        </span>
      </button>
      <span className="hidden text-small text-ink-muted md:block">{date}</span>
      <span className="hidden text-right text-small tabular-nums text-ink-muted md:block">{size}</span>
      <span className="flex justify-end">{menu}</span>
    </div>
  );
}

function Tile({ name, kind, onOpen, visual, meta, menu }: { name: string; kind: 'folder' | 'file'; onOpen: () => void; visual: ReactNode; meta?: string; menu: ReactNode }) {
  return (
    <div className="group relative min-w-0 overflow-hidden rounded-xl border border-line bg-surface shadow-card" data-testid="drive-tile" data-kind={kind} data-name={name}>
      <button type="button" onClick={onOpen} className="block w-full text-left">
        <span className="flex h-16 items-center justify-center overflow-hidden bg-surface-sunk has-[img]:aspect-[4/3] has-[img]:h-auto">{visual}</span>
        <span className="block px-2 pb-1.5 pt-1 pr-8">
          <span className="block break-words text-[13px] font-medium leading-[18px] [overflow-wrap:anywhere]">{name}</span>
          {meta && <span className="block text-xs text-ink-muted">{meta}</span>}
        </span>
      </button>
      {menu && <span className="absolute bottom-0.5 right-0.5">{menu}</span>}
    </div>
  );
}

function MenuButton({ label }: { label: string }) {
  return (
    <DropdownMenuTrigger asChild>
      <Button variant="ghost" size="icon" className="size-8 text-ink-muted" aria-label={label} data-testid="button-drive-menu"><MoreHorizontal /></Button>
    </DropdownMenuTrigger>
  );
}

function FileMenu({ f, onPreview, onRename, onMove, onTrash }: { f: DriveFileEntry; onPreview?: () => void; onRename: () => void; onMove: () => void; onTrash: () => void }) {
  return (
    <DropdownMenu>
      <MenuButton label={`Actions for ${f.name}`} />
      <DropdownMenuContent align="end">
        {onPreview && <DropdownMenuItem onSelect={onPreview} data-testid="menu-preview">Preview</DropdownMenuItem>}
        <DropdownMenuItem asChild><a href={`${f.url}?download=1`} data-testid="menu-download"><Download /> Download</a></DropdownMenuItem>
        {f.canEdit && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onRename} data-testid="menu-rename"><EditIcon /> Rename</DropdownMenuItem>
            <DropdownMenuItem onSelect={onMove} data-testid="menu-move"><FolderInput /> Move</DropdownMenuItem>
            <DropdownMenuItem onSelect={onTrash} className="text-destructive focus:text-destructive" data-testid="menu-trash"><Trash2 /> Move to trash</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function FolderMenu({ f, canSetAdminsOnly, onRename, onMove, onTrash, onAdminsOnly }: { f: DriveFolderEntry; canSetAdminsOnly: boolean; onRename: () => void; onMove: () => void; onTrash: () => void; onAdminsOnly: () => void }) {
  return (
    <DropdownMenu>
      <MenuButton label={`Actions for ${f.name}`} />
      <DropdownMenuContent align="end">
        <DropdownMenuLabel className="max-w-56 truncate" title={f.name}>{f.name}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={onRename} data-testid="menu-rename"><EditIcon /> Rename</DropdownMenuItem>
        <DropdownMenuItem onSelect={onMove} data-testid="menu-move"><FolderInput /> Move</DropdownMenuItem>
        {canSetAdminsOnly && <DropdownMenuSeparator />}
        {canSetAdminsOnly && <DropdownMenuItem onSelect={onAdminsOnly} data-testid="menu-admins-only"><Lock /> {f.adminsOnly ? 'Show to everyone with Files' : 'Admins only'}</DropdownMenuItem>}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onTrash} className="text-destructive focus:text-destructive" data-testid="menu-trash"><Trash2 /> Move to trash</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LinkedMenu({ d, onPreview }: { d: DriveLinkedEntry; onPreview?: () => void }) {
  return (
    <DropdownMenu>
      <MenuButton label={`Actions for ${d.name}`} />
      <DropdownMenuContent align="end">
        {onPreview && <DropdownMenuItem onSelect={onPreview}>Preview</DropdownMenuItem>}
        <DropdownMenuItem asChild><a href={`${d.url}?download=1`}><Download /> Download</a></DropdownMenuItem>
        {d.sourceHref && <DropdownMenuItem asChild><Link href={d.sourceHref}><ExternalLink /> Open in {d.source}</Link></DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UploadPanel({ uploads, onClear }: { uploads: UploadRow[]; onClear: () => void }) {
  if (!uploads.length) return null;
  const busy = uploads.some((u) => u.status === 'uploading' || u.status === 'waiting');
  const done = uploads.filter((u) => u.status === 'done').length;
  return (
    <Card className="mb-3" data-testid="drive-uploads">
      <CardContent className="space-y-2 p-3">
        <div className="flex items-center justify-between gap-2 text-sm">
          <span className="font-medium">{busy ? `Uploading ${done} of ${uploads.length}…` : `${done} of ${uploads.length} uploaded`}</span>
          {!busy && <Button variant="ghost" size="sm" onClick={onClear} data-testid="button-drive-uploads-clear">Done</Button>}
        </div>
        {uploads.map((u) => (
          <div key={u.key} className="text-xs" data-testid="drive-upload-row" data-status={u.status}>
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate">{u.name} <span className="text-muted-foreground">{formatSize(u.size)}</span></span>
              {(u.status === 'uploading' || u.status === 'waiting') ? (
                <Button variant="ghost" size="icon" className="size-7" aria-label={`Cancel ${u.name}`} onClick={() => u.controller.abort()}><X /></Button>
              ) : (
                <span className={cn('shrink-0', u.status === 'error' && 'text-destructive')}>{u.status === 'done' ? 'Uploaded' : u.status === 'cancelled' ? 'Cancelled' : u.error}</span>
              )}
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(u.progress * 100)} aria-label={`${u.name} upload`}>
              <div className={cn('h-full rounded-full transition-[width]', u.status === 'error' ? 'bg-destructive' : 'bg-primary')} style={{ width: `${Math.round(u.progress * 100)}%` }} />
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

// ---------- Dialogs ----------

export function PreviewDialog({ file, onClose }: { file: Previewable | null; onClose: () => void }) {
  const kind = file ? previewKind(file.contentType) : null;
  const [zoom, setZoom] = useState(100);
  useEffect(() => { setZoom(100); }, [file?.url]);
  return (
    <Dialog open={!!file} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-5xl" data-testid="dialog-preview">
        <DialogHeader>
          <DialogTitle className="truncate pr-8">{file?.name}</DialogTitle>
          <DialogDescription>{[file?.source ? `From ${file.source}` : null, formatSize(file?.size ?? null)].filter(Boolean).join(' · ') || 'Preview'}</DialogDescription>
        </DialogHeader>
        {kind === 'pdf' && (
          <div className="flex items-center justify-center gap-2" aria-label="PDF zoom" role="group">
            <Button size="sm" variant="outline" aria-label="Zoom out" disabled={zoom <= 100} onClick={() => setZoom(v => v - 25)}>−</Button>
            <Button size="sm" variant="ghost" onClick={() => setZoom(100)}>Fit width · {zoom}%</Button>
            <Button size="sm" variant="outline" aria-label="Zoom in" disabled={zoom >= 250} onClick={() => setZoom(v => v + 25)}>+</Button>
          </div>
        )}
        {file && (
          <div className="min-w-0 max-h-[65dvh] overflow-auto rounded-md bg-muted/40">
            {kind === 'image' && <img src={file.url} alt={file.name} className="mx-auto max-h-[70dvh] object-contain" data-testid="preview-image" />}
            {kind === 'pdf' && <div className="p-3" style={{ width: zoom + "%" }} data-testid="preview-pdf"><Suspense fallback={<p className="p-6 text-sm text-muted-foreground">Loading…</p>}><PdfPages url={file.url} withCredentials={false} /></Suspense></div>}
            {kind === 'video' && <video src={file.url} controls playsInline className="mx-auto max-h-[70dvh] w-full" data-testid="preview-video" />}
            {kind === 'audio' && <div className="p-6"><audio src={file.url} controls className="w-full" data-testid="preview-audio" /></div>}
          </div>
        )}
        <DialogFooter className="gap-2">
          {file?.sourceHref && <Button variant="outline" asChild><Link href={file.sourceHref}><ExternalLink /> Open in {file.source}</Link></Button>}
          {file && <Button asChild><a href={`${file.url}?download=1`} data-testid="button-preview-download"><Download /> Download</a></Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NameDialog({ open, title, label, initial, submitLabel, onClose, onSubmit, adminsOnlyOption, inheritedPrivate, testId }: {
  open: boolean; title: string; label: string; initial: string; submitLabel: string; testId: string;
  onClose: () => void; onSubmit: (name: string, adminsOnly: boolean) => Promise<void>; adminsOnlyOption?: boolean; inheritedPrivate?: boolean;
}) {
  const [name, setName] = useState(initial);
  const [adminsOnly, setAdminsOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (open) { setName(initial); setAdminsOnly(false); setErr(null); } }, [open, initial]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      await onSubmit(name.trim(), adminsOnly);
      onClose();
    } catch (error) {
      setErr(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md" data-testid={testId}>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
          <FieldStack>
            <Label htmlFor={`${testId}-name`}>{label}</Label>
            <Input id={`${testId}-name`} value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={200} data-testid="input-drive-name" />
          </FieldStack>
          {adminsOnlyOption && (
            <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl bg-muted/50 p-3 text-sm">
              <Checkbox id="folder-admin-only" checked={adminsOnly} onCheckedChange={(v) => setAdminsOnly(v === true)} className="mt-0.5" data-testid="checkbox-admins-only" />
              <span>Admins only <span className="block text-xs text-muted-foreground">{inheritedPrivate ? 'The parent folder is restricted to admins.' : adminsOnly ? 'Only admins can see this folder and its contents.' : 'Anyone with access to this folder’s parent can see it.'}</span></span>
            </label>
          )}
          {err && <p className="text-sm text-destructive">{err}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !name.trim()} data-testid="button-drive-name-save">{submitLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function MoveDialog({ item, startAt, onClose, onMoved }: { item: { type: 'file' | 'folder'; id: string; name: string }; startAt: string; onClose: () => void; onMoved: (where: string) => void }) {
  const [at, setAt] = useState(startAt);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { data, isLoading } = useQuery<DriveListing>({ queryKey: [listKey(at)] });
  useEffect(() => setFilter(''), [at]);
  const folders = (data?.folders ?? []).filter((f) => !(item.type === 'folder' && f.id === item.id)).filter((f) => !filter.trim() || f.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const canMoveHere = !!data && data.canUpload && data.kind !== 'customers' && at !== startAt;
  const moveHere = async () => {
    if (!data) return;
    setBusy(true);
    setErr(null);
    try {
      await post(`/api/drive/${item.type === 'file' ? 'files' : 'folders'}/${item.id}/move`, { to: data.at });
      onMoved(data.name);
    } catch (error) {
      setErr(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-lg" data-testid="dialog-move">
        <DialogHeader>
          <DialogTitle className="truncate pr-8">Move {item.name}</DialogTitle>
          <DialogDescription>Open the folder it should go to, then Move here.</DialogDescription>
        </DialogHeader>
        <nav className="flex flex-wrap items-center gap-0.5 text-sm" aria-label="Folder path">
          {(data?.breadcrumbs ?? []).map((c, i, all) => (
            <span key={c.at} className="flex items-center gap-0.5">
              {i > 0 && <ChevronRight className="size-3.5 text-muted-foreground" />}
              {i === all.length - 1 ? <span className="font-medium">{c.at === 'customers' ? 'Clients' : c.label}</span> : <button type="button" className="rounded px-1 text-muted-foreground hover:bg-accent" onClick={() => setAt(c.at)}>{c.at === 'customers' ? 'Clients' : c.label}</button>}
            </span>
          ))}
        </nav>
        {data?.kind === 'customers' && <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a client…" aria-label="Find a client" data-testid="input-move-filter" />}
        <div className="max-h-[45dvh] divide-y overflow-auto rounded-md border">
          {isLoading && <p className="p-3 text-sm text-muted-foreground">Loading…</p>}
          {!isLoading && !folders.length && <p className="p-3 text-sm text-muted-foreground">No folders here.</p>}
          {folders.slice(0, 300).map((f) => (
            <button key={f.at} type="button" onClick={() => setAt(f.at)} className="flex min-h-10 w-full items-center gap-3 px-3 text-left text-sm hover:bg-accent" data-testid="move-folder" data-name={f.kind === 'customers' ? 'Clients' : f.name}>
              <FolderIcon kind={f.kind} className="size-4" /><span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{f.kind === 'customers' ? 'Clients' : f.name}</span><ChevronRight className="size-4 text-muted-foreground" />
            </button>
          ))}
        </div>
        {err && <p className="text-sm text-destructive">{err}</p>}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={moveHere} disabled={!canMoveHere || busy} data-testid="button-move-here">Move here</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
