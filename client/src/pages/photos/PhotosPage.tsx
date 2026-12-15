// The Photos app (docs/features/photos.md). Two sections (ModuleTabs, the phone's floating bar):
//  - Projects (/photos): every project with photos, like CompanyCam (PHO-100), and one project at /photos/<key>
//    (`job-<id>`, `customer-<id>` for a customer's photos on no job, `none` for unassigned).
//  - All photos (/photos/all, PHO-053): every job's photos in one timeline, filtered by job, customer, tag, person
//    and date, with a caption search; select several to save or move.
// "Take photos" picks the job first (recent on top). Old links (/photos?jobId=…) open All photos with that filter.
import { useEffect, useState } from 'react';
import { useLocation, useSearch } from 'wouter';
import { FolderOpen, Images, Search, SlidersHorizontal } from 'lucide-react';
import { ModuleTabs, PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { PhotoTimeline, TakePhotosDialogButton, useFacets, usePhotoAccess } from './components';
import { ProjectPhotosPage, ProjectsHome } from './projects';

export function PhotosPage() {
  const [location] = useLocation();
  const search = useSearch();
  const legacyFilter = location === '/photos' && /(^|&)(jobId|customerId|tag)=/.test(search);
  const all = location === '/photos/all' || legacyFilter;
  const projectKey = !all && location.startsWith('/photos/') ? decodeURIComponent(location.slice('/photos/'.length).split('/')[0]!) : null;
  useEffect(() => { window.scrollTo(0, 0); }, [location]);
  return (
    <div className="mx-auto max-w-6xl">
      <ModuleTabs
        label="Photos"
        tabs={[
          { href: '/photos', label: 'Projects', icon: FolderOpen, testId: 'tab-photos-projects', active: !all },
          { href: '/photos/all', label: 'All photos', icon: Images, testId: 'tab-photos-all', active: all },
        ]}
        className="mb-3"
      />
      {projectKey ? (
        <ProjectPhotosPage key={projectKey} projectKey={projectKey} />
      ) : (
        <>
          {all && <PhotosHeader description="Browse photos by date taken." />}
          {all ? <AllPhotos /> : <ProjectsHome header={(description) => <PhotosHeader description={description} />} />}
        </>
      )}
    </div>
  );
}

/** The page title with the one "Take photos" (it asks which job first). */
function PhotosHeader({ description }: { description: string }) {
  const access = usePhotoAccess();
  return <PageHeader title="Photos" description={description} actions={access.take ? <TakePhotosDialogButton small /> : undefined} className="mb-3" />;
}

type Filters = { order: string; q: string; jobId: string; customerId: string; tag: string; takenById: string; from: string; to: string; deleted: boolean };
const EMPTY: Filters = { order: '', q: '', jobId: '', customerId: '', tag: '', takenById: '', from: '', to: '', deleted: false };

const field = 'h-9 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-base md:text-sm';

function AllPhotos() {
  const access = usePhotoAccess();
  const { data: facets } = useFacets();
  const [f, setF] = useState<Filters>(() => {
    const s = new URLSearchParams(window.location.search);
    return { ...EMPTY, jobId: s.get('jobId') ?? '', customerId: s.get('customerId') ?? '', tag: s.get('tag') ?? '' };
  });
  const [q, setQ] = useState('');
  // Phones show the search and a Filters button; the rest of the filters open below it.
  const [more, setMore] = useState(false);
  useEffect(() => { const t = setTimeout(() => setF((x) => ({ ...x, q: q.trim() })), 300); return () => clearTimeout(t); }, [q]);
  const set = (k: keyof Filters) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const any = Object.entries(f).some(([k, v]) => (k === 'deleted' ? v : !!v));
  const params = { order: f.order || 'newest', q: f.q, jobId: f.jobId, customerId: f.customerId, tag: f.tag, takenById: f.takenById, from: f.from, to: f.to, deleted: f.deleted ? '1' : undefined };
  const active = [f.order, f.deleted, f.jobId, f.customerId, f.tag, f.takenById, f.from, f.to].filter(Boolean).length;
  return (
    <>
      {/* Search with a small Filters button beside it on phones; the rest of the filters are compact fields (two per
          row on phones once opened, one row on desktop), with the Deleted and Clear pills under them. */}
      <div className="mb-3 space-y-2" data-testid="photo-filters">
        <div className="flex items-center gap-1.5">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search captions and tags" className="h-9 pl-8 text-base md:text-sm" aria-label="Search captions" data-testid="input-photo-search" />
          </div>
          <Button variant="outline" size="sm" className="h-9 shrink-0 sm:hidden" onClick={() => setMore((m) => !m)} aria-expanded={more} data-testid="button-photo-filters">
            <SlidersHorizontal /> Filters{active ? <span className="rounded-full bg-brand px-1.5 text-[11px] text-white">{active}</span> : null}
          </Button>
        </div>
        <div className={cn('grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4', more ? 'grid' : 'hidden sm:grid')}>
          <select value={f.order} onChange={set('order')} className={field} aria-label="Date taken" data-testid="select-photo-order">
            <option value="">Newest first</option>
            <option value="oldest">Oldest first</option>
          </select>
          <select value={f.jobId} onChange={set('jobId')} className={field} aria-label="Job" data-testid="select-photo-job">
            <option value="">All jobs</option>
            {facets?.jobs.map((j) => <option key={j.id} value={j.id}>{j.name}{j.customerName ? ` · ${j.customerName}` : ''} ({j.count})</option>)}
          </select>
          <select value={f.customerId} onChange={set('customerId')} className={field} aria-label="Client" data-testid="select-photo-customer">
            <option value="">All clients</option>
            {facets?.customers.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.count})</option>)}
          </select>
          <select value={f.tag} onChange={set('tag')} className={field} aria-label="Tag" data-testid="select-photo-tag">
            <option value="">All tags</option>
            {facets?.tags.map((t) => <option key={t.tag} value={t.tag}>{t.tag} ({t.count})</option>)}
          </select>
          <select value={f.takenById} onChange={set('takenById')} className={field} aria-label="Taken by" data-testid="select-photo-person">
            <option value="">Anyone</option>
            {facets?.people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.count})</option>)}
          </select>
          <fieldset className="col-span-2 grid min-w-0 grid-cols-2 gap-2">
            <legend className="mb-1 text-xs font-medium text-ink-muted">Dates</legend>
            <label className="flex min-w-0 flex-col gap-1 text-small text-ink-muted"><span className="shrink-0">From</span><input type="date" value={f.from} onChange={set('from')} className={field} data-testid="input-photo-from" /></label>
            <label className="flex min-w-0 flex-col gap-1 text-small text-ink-muted"><span className="shrink-0">To</span><input type="date" value={f.to} onChange={set('to')} className={field} data-testid="input-photo-to" /></label>
          </fieldset>
        </div>
        {(access.admin || any) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {access.admin && (
              <button
                onClick={() => setF((x) => ({ ...x, deleted: !x.deleted }))} aria-pressed={f.deleted}
                className={cn('h-8 rounded-full px-3 text-[13px] font-medium', f.deleted ? 'bg-destructive text-destructive-foreground' : 'bg-surface-sunk text-ink-muted hover:text-ink')}
                data-testid="toggle-deleted-photos"
              >
                Deleted photos
              </button>
            )}
            {any && <button className="h-8 rounded-full px-3 text-[13px] font-medium text-brand hover:bg-brand-soft" onClick={() => { setQ(''); setF(EMPTY); }} data-testid="button-clear-photo-filters">Clear filters</button>}
          </div>
        )}
      </div>
      <PhotoTimeline bleed params={params} showJob emptyText={any ? 'No photos match these filters.' : 'No photos yet. Take photos from a job, a customer, or with "Take photos" above.'} />
    </>
  );
}
