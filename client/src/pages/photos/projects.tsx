// Photos organised by project, like CompanyCam (PHO-100..106): Worked with opens first. All lists every folder
// (a job; a customer's photos that are on no job; unassigned) with its cover, name, address, photo count and when the
// last photo was taken, searchable and alphabetical by default. A project opens on its own page: its
// photos grouped by day, with its tags as albums, and the camera for that job.
import { useEffect, useMemo, useRef, useState } from 'react';
import type * as React from 'react';
import { Link, useLocation } from 'wouter';
import { ArrowUpDown, Check, ChevronLeft, ChevronRight, Download, ExternalLink, Folder, ImageOff, MapPin, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { Command, CommandInput, CommandList, CommandItem, CommandEmpty } from '@/components/ui/command';
import { AlphabetIndex, compareNames } from '@/components/alphabet-index';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { PendingUploads, PhotoTimeline, TakePhotosButtons } from './components';
import { errText, projectParams, shortWhen, useFacets, usePhotoAccess, usePhotoProject, usePhotoProjects, type OriginalProject, type PhotoProject } from './data';

const SORTS = [
  { value: 'name', label: 'Name (A–Z)' },
  { value: 'recent', label: 'Recent activity' },
  { value: 'count', label: 'Most photos' },
] as const;
const SCOPES = [
  { value: 'worked', label: 'Worked with' },
  { value: 'clients', label: 'Clients' },
  { value: 'company', label: 'Company' },
  { value: 'consultations', label: 'Consultations' },
  { value: 'all', label: 'All' },
] as const;

type ProjectSort = (typeof SORTS)[number]['value'];
// The previous default wrote "recent" even if the user never opened Sort.
const KEY = 'photos.projects.sort.v2';
function readSort(): ProjectSort {
  try {
    const saved = localStorage.getItem(KEY);
    return SORTS.find((s) => s.value === saved)?.value ?? (localStorage.getItem('photos.projects.sort') === 'count' ? 'count' : 'name');
  } catch { return 'name'; }
}

export function ProjectsHome({ header }: { header?: (description: string) => React.ReactNode }) {
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<ProjectSort>(readSort);
  const [scope, setScope] = useState<(typeof SCOPES)[number]['value']>(SCOPES[0].value);
  useEffect(() => { const t = setTimeout(() => setQ(text.trim()), 250); return () => clearTimeout(t); }, [text]);
  const chooseSort = (value: string) => {
    setSort(value as ProjectSort);
    try { localStorage.setItem(KEY, value); } catch { /* private mode */ }
  };
  const list = usePhotoProjects({ q, sort, scope });
  const { hasNextPage, isFetching, error, fetchNextPage } = list;
  const byName = sort === 'name';
  const loadingDirectory = byName && hasNextPage && !error;
  // The server sorts by lower(name). Wait for every page before collating names with accents
  // and numbers, so a jump never targets an incomplete or subsequently reordered list.
  const projects = useMemo(() => {
    if (loadingDirectory) return [];
    const rows = list.data?.pages.flatMap((p) => p.projects) ?? [];
    return byName ? rows.sort((a, b) => compareNames(a.name, b.name)) : rows;
  }, [list.data, byName, loadingDirectory]);
  const first = list.data?.pages[0];
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!hasNextPage || isFetching || error) return;
    if (byName) {
      void fetchNextPage({ cancelRefetch: false });
      return;
    }
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) void fetchNextPage({ cancelRefetch: false }); }, { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetching, error, byName, fetchNextPage, list.data]);

  const description = first && (scope !== 'all' || q)
    ? first.total.toLocaleString() + (first.total === 1 ? ' folder' : ' folders')
    : first ? `${first.totals.photos.toLocaleString()} photos in ${first.total.toLocaleString()} project${first.total === 1 ? '' : 's'}` : 'Projects with photos.';
  return (
    <div data-testid="photo-projects">
      {header?.(description)}
      <div className="mb-2 flex items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
          <input
            value={text} onChange={(e) => setText(e.target.value)} placeholder="Search projects" type="search" enterKeyHint="search"
            className="h-9 w-full rounded-xl bg-surface-sunk pl-8 pr-8 text-base text-ink outline-none placeholder:text-ink-muted focus:ring-2 focus:ring-brand/40 md:text-[14px]"
            aria-label="Search projects" data-testid="input-project-search"
          />
          {text && <button className="absolute right-0.5 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-full text-ink-muted hover:text-ink" onClick={() => setText('')} aria-label="Clear search" data-testid="button-clear-project-search"><X className="size-3.5" /></button>}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl bg-surface-sunk px-2.5 text-[13px] font-medium text-ink" aria-label={`Sort projects by ${SORTS.find((s) => s.value === sort)!.label}`} data-testid="button-project-sort">
              <ArrowUpDown className="size-4 text-ink-muted" /><span className="sm:hidden">{{ name: 'A–Z', recent: 'Recent', count: 'Count' }[sort]}</span><span className="max-sm:hidden">{SORTS.find((s) => s.value === sort)!.label}</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>Sort by</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={sort} onValueChange={chooseSort}>
              {SORTS.map((s) => <DropdownMenuRadioItem key={s.value} value={s.value} data-testid={`sort-${s.value}`}>{s.label}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-1 sm:gap-1.5" role="group" aria-label="Which projects">
        {SCOPES.map((s) => (
          <button
            key={s.value} onClick={() => setScope(s.value)} aria-pressed={scope === s.value}
            className={cn('h-8 min-w-8 shrink-0 rounded-full px-2 max-[390px]:px-1 text-[12px] font-medium sm:px-3 sm:text-[13px]', scope === s.value ? 'bg-ink text-surface' : 'bg-surface-sunk text-ink-muted hover:text-ink')}
            data-testid={`filter-scope-${s.value}`}
          >
            {s.label}
          </button>
        ))}
      </div>

      {first && (scope === 'worked' || scope === 'consultations') && (
        <p className="mb-3 px-1 text-[13px] leading-[18px] text-ink-muted" role="status">
          {scope === 'worked'
            ? 'Clients with a D-Tools project, a QuickBooks invoice or confirmed past work.'
            : 'No D-Tools project, QuickBooks invoice or confirmed past work on file.'}
          {first.historyLimited && ' Using saved QuickBooks records.'}
          {first.ambiguousClients && ' Unclear matches remain under Clients.'}
        </p>
      )}
      {(list.isLoading || loadingDirectory) && <ProjectsSkeleton />}
      {list.error && <p className="rounded-xl bg-surface px-4 py-8 text-center text-small text-ink-muted shadow-card">{errText(list.error)}</p>}
      {!list.isLoading && !loadingDirectory && !list.error && projects.length === 0 && (
        <div className="rounded-xl bg-surface px-6 py-10 text-center shadow-card" data-testid="text-no-projects">
          <div className="mx-auto mb-2 flex size-11 items-center justify-center rounded-full bg-brand-soft text-brand-ink"><Folder className="size-5" /></div>
          <p className="text-heading text-ink">{q || scope !== 'all' ? 'No projects match' : 'No photos yet'}</p>
          <p className="mx-auto mt-1 max-w-[280px] text-small text-ink-muted">{scope !== 'all' ? 'Select All to search every folder.' : q ? 'Try another name, customer or street.' : 'Take a photo to start your first folder.'}</p>
        </div>
      )}
      {projects.length > 0 && (
        <AlphabetIndex names={byName && !hasNextPage ? projects.map((p) => p.name) : []}>
          {/* Phones: rows with the cover, name, address and count. Wider: an album grid. */}
          <ul className="overflow-hidden rounded-xl bg-surface shadow-card sm:hidden" data-testid="list-photo-projects">
            {projects.map((p, i) => <ProjectRow key={p.key} p={p} index={i} />)}
          </ul>
          <ul className="hidden grid-cols-3 gap-x-4 gap-y-5 sm:grid md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6" data-testid="grid-photo-projects">
            {projects.map((p, i) => <ProjectCard key={p.key} p={p} index={i} />)}
          </ul>
        </AlphabetIndex>
      )}
      <div ref={sentinel} aria-hidden className="h-px" />
      {hasNextPage && !loadingDirectory && (
        <div className="mt-3 text-center"><Button variant="ghost" size="sm" className="text-brand" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage} data-testid="button-more-projects">{list.isFetchingNextPage ? 'Loading…' : 'More projects'}</Button></div>
      )}
    </div>
  );
}

const projectHref = (p: Pick<PhotoProject, 'key'>) => `/photos/${p.key}`;
const countText = (n: number) => `${n.toLocaleString()} photo${n === 1 ? '' : 's'}`;

function Cover({ p, className }: { p: PhotoProject; className?: string }) {
  return p.cover
    ? <img src={p.cover} alt="" loading="lazy" decoding="async" className={cn('object-cover', className)} draggable={false} />
    : <span className={cn('flex items-center justify-center bg-surface-sunk text-ink-muted', className)}><ImageOff className="size-5" /></span>;
}

function ProjectRow({ p, index }: { p: PhotoProject; index: number }) {
  const sub = p.kind === 'archive' ? p.address || p.customerName || 'Original project · ' + p.id : p.kind === 'job' ? p.address ?? p.customerName : p.kind === 'customer' ? p.address || 'Client photos' : 'Unassigned';
  return (
    <li data-alpha-index={index} className="border-b border-line last:border-b-0">
      <Link href={projectHref(p)} className="flex items-center gap-3 px-3 py-2.5 active:bg-surface-sunk" data-testid={`project-${p.key}`}>
        <Cover p={p} className="size-14 shrink-0 rounded-lg" />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-[15px] font-semibold leading-5 text-ink">{p.name}</span>
          {sub && <span className="block truncate text-[13px] leading-[18px] text-ink-muted">{sub}</span>}
          <span className="block text-[12px] leading-4 text-ink-muted"><span className="tabular-nums">{countText(p.count)}</span>{p.lastAt ? ` · ${shortWhen(p.lastAt)}` : ''}</span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-ink-muted/60" />
      </Link>
    </li>
  );
}

function ProjectCard({ p, index }: { p: PhotoProject; index: number }) {
  return (
    <li data-alpha-index={index}>
      <Link href={projectHref(p)} className="group block" data-testid={`project-card-${p.key}`}>
        <Cover p={p} className="aspect-square w-full rounded-xl transition-opacity group-hover:opacity-90" />
        <span className="mt-1.5 line-clamp-2 block text-[14px] font-semibold leading-[18px] text-ink">{p.name}</span>
        <span className="block truncate text-[12px] leading-4 text-ink-muted">{p.kind === 'archive' ? p.address || p.customerName || 'Original project · ' + p.id : p.kind === 'job' ? p.address ?? p.customerName : p.kind === 'customer' ? p.address || 'Client photos' : 'Unassigned'}</span>
        <span className="block text-[12px] leading-4 text-ink-muted">{countText(p.count)}{p.lastAt ? ` · ${shortWhen(p.lastAt)}` : ''}</span>
      </Link>
    </li>
  );
}

function ProjectsSkeleton() {
  return (
    <div className="overflow-hidden rounded-xl bg-surface shadow-card" aria-busy="true" aria-label="Loading projects" data-testid="projects-loading">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="flex items-center gap-3 border-b border-line px-3 py-2.5 last:border-b-0">
          <div className="size-14 animate-pulse rounded-lg bg-surface-sunk" />
          <div className="flex-1 space-y-1.5"><div className="h-3.5 w-2/3 animate-pulse rounded bg-surface-sunk" /><div className="h-3 w-1/2 animate-pulse rounded bg-surface-sunk" /></div>
        </div>
      ))}
    </div>
  );
}

// ---------- One project ----------

function OriginalProjectPicker({ projects, selected, onChange }: {
  projects: OriginalProject[]; selected: OriginalProject | null; onChange: (next: OriginalProject | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const options = useMemo(() => [...projects].sort((a, b) => compareNames(a.name, b.name) || a.id.localeCompare(b.id)), [projects]);
  if (!options.length && !selected) return null;
  return (
    <div className="mb-3 flex max-w-md items-center gap-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button type="button" data-testid="original-project-picker" className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-xl bg-surface-sunk px-3 text-left text-sm text-ink">
            <Folder className="size-4 shrink-0 text-brand" />
            <span className="min-w-0 flex-1 truncate">{selected?.name ?? 'Original project'}</span>
            <span className="max-w-[35%] truncate text-xs tabular-nums text-ink-muted">{selected ? '#' + selected.id : options.length}</span>
            <ChevronRight className="size-4 shrink-0 rotate-90 text-ink-muted" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" collisionPadding={12} className="w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-24px)] p-1">
          <Command label="Original project" className="h-auto bg-transparent">
            <CommandInput className="focus-visible:outline-offset-[-3px]! focus-visible:outline-2!" placeholder="Search by name or ID" data-testid="original-project-search" />
            <CommandList className="max-h-[min(18rem,35dvh)] overscroll-contain">
              <CommandEmpty>No matching projects.</CommandEmpty>
              {options.map(project => (
                <CommandItem key={project.id} value={project.id} keywords={[project.name]} data-testid={`original-project-${project.id}`}
                  className="min-h-11" onSelect={() => { onChange(project); setOpen(false); }}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{project.name}</span>
                    <span className="block break-all text-xs text-ink-muted">#{project.id}</span>
                  </span>
                  <span className="text-xs tabular-nums text-ink-muted">{project.count} {project.count === 1 ? 'photo' : 'photos'}</span>
                  {project.id === selected?.id && <Check className="text-brand" />}
                </CommandItem>
              ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {selected && <button type="button" aria-label="Clear original project" data-testid="clear-original-project"
        onClick={() => onChange(null)} className="grid size-11 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-surface-sunk"><X className="size-4" /></button>}
    </div>
  );
}

export function ProjectPhotosPage({ projectKey }: { projectKey: string }) {
  const access = usePhotoAccess();
  const [, navigate] = useLocation();
  const { data: p, error, isLoading } = usePhotoProject(projectKey);
  const [album, setAlbum] = useState<string>('');
  const [original, setOriginal] = useState<OriginalProject | null>(null);
  // Preserve an empty selection after a move rather than unexpectedly showing all unassigned photos.
  const scope = p ? { ...projectParams(p), originalProjectId: p.kind === 'archive' ? p.id ?? undefined : p.kind === 'none' ? original?.id : undefined } : null;
  const { data: facets } = useFacets(scope ?? undefined);
  useEffect(() => { setAlbum(''); setOriginal(null); }, [projectKey]);
  if (isLoading) return <div className="space-y-3"><div className="h-6 w-1/2 animate-pulse rounded bg-surface-sunk" /><div className="h-4 w-1/3 animate-pulse rounded bg-surface-sunk" /></div>;
  if (error || !p || !scope) return <p className="rounded-xl bg-surface px-4 py-8 text-center text-small text-ink-muted shadow-card" data-testid="text-project-missing">{error ? errText(error) : 'That project was not found.'}</p>;
  const tags = facets?.tags ?? [];
  const current = original && facets?.originalProjects?.find(o => o.id === original.id);
  const zip = p.kind === 'job' ? `/api/photos/zip?jobId=${p.id}` : null;
  const target = p.kind === 'job' ? { jobId: p.id, customerId: p.customerId, label: p.name } : p.kind === 'customer' ? { jobId: null, customerId: p.id, label: p.name } : null;
  const meta = [p.kind === 'archive' ? p.customerName ?? 'Original project' : p.kind === 'job' ? p.customerName : p.kind === 'customer' ? 'Client photos' : null, p.number].filter(Boolean).join(' · ');
  return (
    <div data-testid="photo-project-page" data-project={p.key}>
      <Link href="/photos" className="-ml-1 mb-1 inline-flex h-8 items-center gap-0.5 rounded-lg pr-2 text-[14px] font-medium text-brand" data-testid="link-back-projects"><ChevronLeft className="size-[18px]" /> Projects</Link>
      <div className="mb-3 flex flex-wrap items-start gap-x-3 gap-y-1.5">
        <div className="min-w-0 flex-1">
          <h1 className="text-[22px] font-semibold leading-7 text-ink" data-testid="text-project-name">{p.name}</h1>
          {meta && <p className="text-[13px] leading-[18px] text-ink-muted">{meta}</p>}
          {p.address && (
            <a href={`https://maps.apple.com/?q=${encodeURIComponent(p.address)}`} target="_blank" rel="noreferrer" className="mt-0.5 inline-flex max-w-full items-center gap-1 text-[13px] leading-[18px] text-ink-muted hover:text-brand" data-testid="link-project-address">
              <MapPin className="size-3.5 shrink-0" /><span className="truncate">{p.address}</span>
            </a>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2 max-sm:w-full empty:hidden">
          {p.kind === 'job' && (
            <Link href={`/projects/${p.id}?tab=photos`} className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-full bg-surface-sunk px-3 text-sm font-medium text-ink hover:text-brand" title="Open the job" aria-label="Open the job" data-testid="link-project-job"><ExternalLink className="size-4" /> Open job</Link>
          )}
          {zip && p.count > 0 && p.count <= 500 && (
            <a href={zip} download className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-full bg-surface-sunk px-3 text-sm font-medium text-ink hover:text-brand" title="Download every photo (zip)" aria-label="Download every photo" data-testid="button-project-zip"><Download className="size-4" /> Download ZIP</a>
          )}
        </div>
      </div>
      {access.take && target && (
        <div className="mb-3"><TakePhotosButtons target={target} small />
          {p.kind === 'customer' && <p className="mt-1.5 text-xs text-ink-muted">New photos go to this client’s folder without a job.</p>}
        </div>
      )}
      {p.kind === 'job' ? <PendingUploads jobId={p.id!} /> : p.kind === 'customer' ? <PendingUploads customerId={p.id!} /> : null}
      {p.kind === 'none' && (
        <OriginalProjectPicker projects={facets?.originalProjects ?? []} selected={current ?? original}
          onChange={next => { setOriginal(next); setAlbum(''); }} />
      )}
      {(tags.length > 0 || album) && (
        <div className="no-scrollbar -mx-4 mb-2 flex gap-1.5 overflow-x-auto px-4 sm:mx-0 sm:px-0" role="group" aria-label="Albums" data-testid="project-albums">
          <AlbumChip on={!album} onClick={() => setAlbum('')} label="All" count={original ? current?.count ?? 0 : p.count} testId="album-all" />
          {tags.map((t) => <AlbumChip key={t.tag} on={album === t.tag} onClick={() => setAlbum(album === t.tag ? '' : t.tag)} label={t.tag} count={t.count} testId={`album-${t.tag}`} />)}
        </div>
      )}
      <PhotoTimeline
        bleed
        folderKey={original ? `archive-${original.id}` : p.key}
        onFolderMoved={(count, destination) => {
          // A folder disappears from the directory when the last photo leaves.
          if (count === p.count && !original) navigate(projectHref(destination), { replace: true });
          else if (album) setAlbum('');
        }}
        params={{ ...scope, tag: album || undefined }}
        emptyText={original ? 'No photos match this selection. Clear the filter to see all unassigned photos.' : target && access.take ? 'No photos yet. Take the first one with the camera.' : 'No photos here.'}
      />
    </div>
  );
}

function AlbumChip({ on, onClick, label, count, testId }: { on: boolean; onClick: () => void; label: string; count: number; testId: string }) {
  return (
    <button
      onClick={onClick} aria-pressed={on} data-testid={testId}
      className={cn('inline-flex h-8 shrink-0 items-center gap-1 rounded-full px-3 text-[13px] font-medium', on ? 'bg-ink text-surface' : 'bg-surface-sunk text-ink-muted hover:text-ink')}
    >
      {on && label !== 'All' ? <Check className="size-3.5" /> : null}{label}<span className="tabular-nums opacity-70">{count}</span>
    </button>
  );
}

