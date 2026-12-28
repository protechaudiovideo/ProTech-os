import { NewPhotoProject } from './NewPhotoProject';
import { ChoiceField } from '@/components/ui/choice-field';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { PageTools } from '@/shell/PageTools';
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
          {all && <PageHeader title="All photos" description="Browse photos by date taken." className="mb-3" />}
          {all ? <AllPhotos /> : <ProjectsHome header={(description) => <PhotosHeader description={description} />} />}
        </>
      )}
    </div>
  );
}

function PhotosHeader({ description }: { description: string }) {
  return <PageHeader title="Projects" description={description} className="mb-3" />;
}

type Filters = { order: string; q: string; jobId: string; customerId: string; tag: string; takenById: string; from: string; to: string; deleted: boolean };
const EMPTY: Filters = { order: '', q: '', jobId: '', customerId: '', tag: '', takenById: '', from: '', to: '', deleted: false };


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
      <div className="mb-3 space-y-2" data-testid="photo-filters">
        <PageTools action={access.take && <><NewPhotoProject /><TakePhotosDialogButton iconOnly /></>} search={
          <div className="relative">
            <Search className="pointer-events-none absolute z-10 left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search captions" leadingIconInset aria-label="Search captions" data-testid="input-photo-search" />
          </div>
        } filters={
          <Button variant="outline" className="shrink-0 sm:hidden" onClick={() => setMore((m) => !m)} aria-expanded={more} data-testid="button-photo-filters">
            <SlidersHorizontal /> Filters{active ? <span className="rounded-full bg-brand px-1.5 text-[11px] text-white">{active}</span> : null}
          </Button>
        } />
        <div className={cn('grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4', more ? 'grid' : 'hidden sm:grid')}>
          <ChoiceField value={f.order} onChange={set('order')} className="w-full" aria-label="Date taken" data-testid="select-photo-order">
            <option value="">Newest first</option>
            <option value="oldest">Oldest first</option>
          </ChoiceField>
          <ChoiceField value={f.jobId} onChange={set('jobId')} className="w-full" aria-label="Job" data-testid="select-photo-job">
            <option value="">All jobs</option>
            {facets?.jobs.map((j) => <option key={j.id} value={j.id}>{j.name}{j.customerName ? ` · ${j.customerName}` : ''} ({j.count})</option>)}
          </ChoiceField>
          <ChoiceField value={f.customerId} onChange={set('customerId')} className="w-full" aria-label="Client" data-testid="select-photo-customer">
            <option value="">All clients</option>
            {facets?.customers.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.count})</option>)}
          </ChoiceField>
          <ChoiceField value={f.tag} onChange={set('tag')} className="w-full" aria-label="Tag" data-testid="select-photo-tag">
            <option value="">All tags</option>
            {facets?.tags.map((t) => <option key={t.tag} value={t.tag}>{t.tag} ({t.count})</option>)}
          </ChoiceField>
          <ChoiceField value={f.takenById} onChange={set('takenById')} className="w-full" aria-label="Taken by" data-testid="select-photo-person">
            <option value="">Anyone</option>
            {facets?.people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.count})</option>)}
          </ChoiceField>
          <fieldset className="col-span-2 grid min-w-0 grid-cols-2 gap-2">
            <legend className="mb-1 text-xs font-medium text-ink-muted">Dates</legend>
            <label className={fieldLabelClass}>
              <span className="text-small text-ink-muted">From</span>
              <Input type="date" value={f.from} onChange={set('from')} data-testid="input-photo-from" />
            </label>
            <label className={fieldLabelClass}>
              <span className="text-small text-ink-muted">To</span>
              <Input type="date" value={f.to} onChange={set('to')} data-testid="input-photo-to" />
            </label>
          </fieldset>
        </div>
        {(access.admin || any) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {access.admin && (
              <Button size="sm" variant={f.deleted ? 'destructive' : 'outline'}
                onClick={() => setF((x) => ({ ...x, deleted: !x.deleted }))} aria-pressed={f.deleted}
                data-testid="toggle-deleted-photos"
              >
                Deleted photos
              </Button>
            )}
            {any && <Button variant="link" size="sm" onClick={() => { setQ(''); setF(EMPTY); }} data-testid="button-clear-photo-filters">Clear filters</Button>}
          </div>
        )}
      </div>
      <PhotoTimeline bleed params={params} showJob emptyText={any ? 'No photos match these filters.' : 'No photos yet. Take photos from a job, a customer, or with the camera button.'} />
    </>
  );
}
