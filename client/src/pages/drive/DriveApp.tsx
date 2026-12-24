import { PageTools } from '@/shell/PageTools';
// The Files module (docs/features/files.md): /files, /files/customers, /files/folder|customer|job/<id>, /files/trash,
// with search by name across every folder the person may see.
import { LoadError } from '@/components/load-error';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Users, RotateCcw, Search, Upload, Trash2 } from 'lucide-react';
import { previewKind, type DriveSearchHit, type DriveTrashEntry } from '@shared/drive';
import { ModuleTabs } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { del, post } from '@/lib/api';
import {
  DriveBrowser, errorText, FileIcon, formatDate, formatSize, pathFor, PreviewDialog, useInvalidateDrive, type Previewable,
} from './DriveBrowser';
import { Folder } from 'lucide-react';

/** /files/job/<id> → job:<id> */
export function atFromPath(path: string): string | null {
  if (path === '/files' || path === '/files/') return 'root';
  if (path === '/files/customers') return 'customers';
  const m = /^\/files\/(folder|customer|job)\/([0-9a-f-]{36})\/?$/i.exec(path);
  return m ? `${m[1]}:${m[2]!.toLowerCase()}` : null;
}

export default function DriveApp() {
  const [location, navigate] = useLocation();
  const [q, setQ] = useState('');
  const [uploadInput, setUploadInput] = useState<HTMLInputElement | null>(null);
  const [clientSearch, setClientSearch] = useState('');
  const trash = location === '/files/trash';
  const at = atFromPath(location);
  const [scope, setScope] = useState<'list' | 'all'>(at === 'customers' ? 'list' : 'all');
  const clients = at === 'customers' || at?.startsWith('customer:') || at?.startsWith('job:');
  const local = !!at && scope === 'list';
  const prompt = !local ? 'Search files and folders' : at === 'customers' ? 'Find a client' : 'Filter this folder';
  useEffect(() => {
    setQ(at === 'customers' ? clientSearch : '');
    setScope(at === 'customers' ? 'list' : 'all');
  }, [at, location]);
  return (
    <div className="mx-auto max-w-6xl">
      <ModuleTabs label="Files" tabs={[
        { href: '/files', label: 'Company', icon: Folder, active: !trash && !clients },
        { href: '/files/customers', label: 'Clients', icon: Users, active: !!clients },
        { href: '/files/trash', label: 'Trash', icon: Trash2, active: trash, testId: 'link-drive-trash' },
      ]} />
      <PageTools
        action={uploadInput && <Button size="sm" onClick={() => uploadInput.click()} data-testid="button-drive-upload"><Upload /> <span>Upload</span></Button>}
        filters={!!at && (
          <select aria-label="Search scope" className="h-8 rounded-xl border bg-background px-2 text-sm"
            value={scope} onChange={e => {
              const list = e.target.value === 'list';
              if (list && at === 'customers') setClientSearch(q);
              setScope(list ? 'list' : 'all');
            }}>
            <option value="list">{at === 'customers' ? 'Clients' : 'This folder'}</option><option value="all">All files</option>
          </select>
        )}
        search={
          <div className="relative">
            <Search className="pointer-events-none absolute z-10 left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
            <Input type="search" value={q} onChange={(e) => { setQ(e.target.value); if (local && at === 'customers') setClientSearch(e.target.value); }} placeholder={local ? prompt : 'Search files'} className="h-9 pl-9 text-base md:text-sm" aria-label={prompt} data-testid={local ? 'input-drive-filter' : 'input-drive-search'} />
          </div>
        }
      />
      {!local && q.trim().length >= 2 ? (
        <SearchResults q={q.trim()} onNavigate={(a) => navigate(pathFor(a))} />
      ) : trash ? (
        <TrashView />
      ) : at ? (
        <DriveBrowser at={at} uploadRef={setUploadInput} folderFilter={local ? q : ''} onNavigate={(a) => navigate(pathFor(a))} />
      ) : (
        <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">That folder does not exist. <Link href="/files" className="text-primary hover:underline">Back to Files</Link></CardContent></Card>
      )}
    </div>
  );
}

function SearchResults({ q, onNavigate }: { q: string; onNavigate: (at: string) => void }) {
  const [debounced, setDebounced] = useState(q);
  const [preview, setPreview] = useState<Previewable | null>(null);
  useEffect(() => { const t = setTimeout(() => setDebounced(q), 200); return () => clearTimeout(t); }, [q]);
  const { data, isFetching, error, refetch } = useQuery<{ hits: DriveSearchHit[] }>({ queryKey: [`/api/drive/search?q=${encodeURIComponent(debounced)}`] });
  if (error) return <LoadError label="search results" error={error} retry={() => void refetch()} />;
  const hits = data?.hits ?? [];
  const open = (h: DriveSearchHit) => {
    if (h.type === 'folder' || !h.url) return onNavigate(h.at);
    if (h.contentType && previewKind(h.contentType)) setPreview({ name: h.name, contentType: h.contentType, url: h.url, size: h.size });
    else window.location.href = `${h.url}?download=1`;
  };
  return (
    <div data-testid="drive-search-results">
      <p className="mb-1.5 px-1 text-small text-ink-muted">{isFetching && !data ? 'Searching…' : `${hits.length} result${hits.length === 1 ? '' : 's'} for “${debounced}”`}</p>
      {hits.length > 0 && (
        <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card">
          {hits.map((h) => (
            <div key={`${h.type}:${h.id ?? h.at}`} className="min-w-0 px-3 py-2" data-testid="drive-search-hit" data-name={h.name}>
              <button type="button" onClick={() => open(h)} className="flex min-h-10 w-full min-w-0 items-center gap-2.5 text-left">
                {h.type === 'folder' ? <Folder className="size-[18px] shrink-0 text-primary" /> : <FileIcon type={h.contentType ?? ''} className="size-[18px]" />}
                <span className="min-w-0">
                  <span title={h.name} className="line-clamp-2 min-h-[38px] text-[14px] font-medium leading-[19px] [overflow-wrap:anywhere]">{h.name}</span>
                  <span className="block text-xs text-ink-muted">{formatSize(h.size)}</span>
                </span>
              </button>
              {h.type === 'file' && <button type="button" className="min-h-9 w-full pl-7 text-left text-xs text-brand [overflow-wrap:anywhere]" onClick={() => onNavigate(h.at)} data-testid="button-hit-folder">
                {h.where?.replace(/^Customers(?= › )/, 'Clients') || 'Show folder'} ›
              </button>}
            </div>
          ))}
        </div>
      )}
      <PreviewDialog file={preview} onClose={() => setPreview(null)} />
    </div>
  );
}

function TrashView() {
  const { user } = useAuth();
  const { toast } = useToast();
  const invalidate = useInvalidateDrive();
  const { data, isLoading, error, refetch } = useQuery<{ entries: DriveTrashEntry[] }>({ queryKey: ['/api/drive/trash'] });
  const manage = (user?.access as Record<string, string> | undefined)?.drive === 'manage';
  const act = async (fn: () => Promise<unknown>, done: string) => {
    try { await fn(); await invalidate(); toast({ title: done }); } catch (err) { toast({ title: 'That did not work', description: errorText(err), variant: 'destructive' }); }
  };
  const entries = data?.entries ?? [];
  return (
    <div data-testid="drive-trash">
      <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1">
        <p className="min-w-0 flex-1 text-small text-ink-muted">Things in the trash are deleted for good after 30 days.</p>
        {user?.isAdmin && !error && entries.length > 0 && (
          <Button variant="destructive" size="sm" onClick={() => { if (window.confirm('Delete everything in the trash for good? This cannot be undone.')) void act(() => post('/api/drive/trash/empty'), 'Trash emptied'); }} data-testid="button-empty-trash">Empty trash</Button>
        )}
      </div>
      {error ? <LoadError label="the trash" error={error} retry={() => void refetch()} /> : isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : !entries.length ? (
        <p className="rounded-xl border border-line bg-surface py-8 text-center text-small text-ink-muted shadow-card" data-testid="drive-trash-empty">The trash is empty.</p>
      ) : (
        <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card">
          {entries.map((e) => (
            <div key={`${e.type}:${e.id}`} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2" data-testid="drive-trash-row" data-name={e.name}>
              <div className="flex min-w-0 flex-1 items-start gap-2.5 max-sm:basis-full">
                {e.type === 'folder' ? <Folder className="size-[18px] shrink-0 text-primary" /> : <FileIcon type={e.contentType ?? ''} className="size-[18px]" />}
                <span className="min-w-0">
                  <span className="block break-words text-sm font-medium [overflow-wrap:anywhere]">{e.name}</span>
                  <span className="block text-xs text-ink-muted [overflow-wrap:anywhere]">
                    {[e.where?.replace(/^Customers(?= › )/, 'Clients'), formatSize(e.size), `Trashed ${formatDate(e.deletedAt)}${e.deletedByName ? ` by ${e.deletedByName}` : ''}`, `gone after ${formatDate(e.purgeOn)}`].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </div>
              <div className="ml-auto flex items-center gap-4 max-sm:mt-1 max-sm:w-full max-sm:justify-between">
                <Button size="sm" onClick={() => act(() => post(`/api/drive/${e.type === 'file' ? 'files' : 'folders'}/${e.id}/restore`), `${e.name} restored`)} data-testid="button-restore"><RotateCcw /> Restore</Button>
                {manage && (
                  <Button variant="ghost" size="sm" className="text-destructive" onClick={() => { if (window.confirm(`Delete ${e.name} for good?`)) void act(() => del(`/api/drive/${e.type === 'file' ? 'files' : 'folders'}/${e.id}`), `${e.name} deleted`); }} data-testid="button-delete-forever">Delete</Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
