// The Photos page (PHO-053): every job's photos in one timeline, filtered by job, customer, tag, person and date, with
// a caption search; select several to download as a zip or move. "Take photos" picks the job first (recent on top).
import { useEffect, useState } from 'react';
import { Search, SlidersHorizontal } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { PhotoTimeline, TakePhotosDialogButton, useFacets, usePhotoAccess } from './components';

type Filters = { q: string; jobId: string; customerId: string; tag: string; takenById: string; from: string; to: string; deleted: boolean };
const EMPTY: Filters = { q: '', jobId: '', customerId: '', tag: '', takenById: '', from: '', to: '', deleted: false };

const field = 'h-9 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-base md:text-sm';

export function PhotosPage() {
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
  const params = { q: f.q, jobId: f.jobId, customerId: f.customerId, tag: f.tag, takenById: f.takenById, from: f.from, to: f.to, deleted: f.deleted ? '1' : undefined };
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Photos"
        description="Job photos from the field: take them on site, mark them up, caption and tag them."
        actions={access.take ? <TakePhotosDialogButton /> : undefined}
      />
      {/* Search with a small Filters button beside it on phones; the rest of the filters are compact fields (two per
          row on phones once opened, one row on desktop), with the Deleted and Clear pills under them. */}
      <div className="mb-4 space-y-2" data-testid="photo-filters">
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search captions and tags" className="h-9 pl-8 text-base md:text-sm" aria-label="Search captions" data-testid="input-photo-search" />
          </div>
          <Button variant="outline" size="sm" className="shrink-0 sm:hidden" onClick={() => setMore((m) => !m)} aria-expanded={more} data-testid="button-photo-filters"><SlidersHorizontal /> {more ? 'Fewer filters' : 'Filters'}</Button>
        </div>
        <div className={cn('grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6', more ? 'grid' : 'hidden sm:grid')}>
          <select value={f.jobId} onChange={set('jobId')} className={field} aria-label="Job" data-testid="select-photo-job">
            <option value="">All jobs</option>
            {facets?.jobs.map((j) => <option key={j.id} value={j.id}>{j.name}{j.customerName ? ` · ${j.customerName}` : ''} ({j.count})</option>)}
          </select>
          <select value={f.customerId} onChange={set('customerId')} className={field} aria-label="Customer" data-testid="select-photo-customer">
            <option value="">All customers</option>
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
          <label className="flex min-w-0 items-center gap-1.5 text-small text-ink-muted"><span className="shrink-0">From</span><input type="date" value={f.from} onChange={set('from')} className={field} data-testid="input-photo-from" /></label>
          <label className="flex min-w-0 items-center gap-1.5 text-small text-ink-muted"><span className="shrink-0">To</span><input type="date" value={f.to} onChange={set('to')} className={field} data-testid="input-photo-to" /></label>
        </div>
        {(access.admin || any) && (
          <div className="flex flex-wrap items-center gap-2">
            {access.admin && (
              <button
                onClick={() => setF((x) => ({ ...x, deleted: !x.deleted }))} aria-pressed={f.deleted}
                className={cn('rounded-full px-2.5 py-1 text-xs font-medium', f.deleted ? 'bg-destructive text-destructive-foreground' : 'bg-surface-sunk text-ink-muted hover:text-ink')}
                data-testid="toggle-deleted-photos"
              >
                Deleted photos
              </button>
            )}
            {any && <button className="rounded-full px-2.5 py-1 text-xs font-medium text-brand hover:bg-brand-soft" onClick={() => { setQ(''); setF(EMPTY); }} data-testid="button-clear-photo-filters">Clear filters</button>}
          </div>
        )}
      </div>
      <PhotoTimeline params={params} showJob emptyText={any ? 'No photos match these filters.' : 'No photos yet. Take photos from a job, a customer, or with "Take photos" above.'} />
    </div>
  );
}
