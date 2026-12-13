// The Photos page (PHO-053): every job's photos in one timeline, filtered by job, customer, tag, person and date, with
// a caption search; select several to download as a zip or move. "Take photos" picks the job first (recent on top).
import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { PhotoTimeline, TakePhotosDialogButton, useFacets, usePhotoAccess } from './components';

type Filters = { q: string; jobId: string; customerId: string; tag: string; takenById: string; from: string; to: string; deleted: boolean };
const EMPTY: Filters = { q: '', jobId: '', customerId: '', tag: '', takenById: '', from: '', to: '', deleted: false };

const field = 'h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base md:text-sm';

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
  const extra = more ? '' : 'hidden sm:block';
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
      <div className="mb-5 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4" data-testid="photo-filters">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search captions and tags" className="h-10 text-base md:text-sm sm:col-span-2" aria-label="Search captions" data-testid="input-photo-search" />
        <select value={f.jobId} onChange={set('jobId')} className={cn(field, extra)} aria-label="Job" data-testid="select-photo-job">
          <option value="">All jobs</option>
          {facets?.jobs.map((j) => <option key={j.id} value={j.id}>{j.name}{j.customerName ? ` · ${j.customerName}` : ''} ({j.count})</option>)}
        </select>
        <select value={f.customerId} onChange={set('customerId')} className={cn(field, extra)} aria-label="Customer" data-testid="select-photo-customer">
          <option value="">All customers</option>
          {facets?.customers.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.count})</option>)}
        </select>
        <select value={f.tag} onChange={set('tag')} className={cn(field, extra)} aria-label="Tag" data-testid="select-photo-tag">
          <option value="">All tags</option>
          {facets?.tags.map((t) => <option key={t.tag} value={t.tag}>{t.tag} ({t.count})</option>)}
        </select>
        <select value={f.takenById} onChange={set('takenById')} className={cn(field, extra)} aria-label="Taken by" data-testid="select-photo-person">
          <option value="">Anyone</option>
          {facets?.people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.count})</option>)}
        </select>
        <label className={cn('items-center gap-2 text-sm text-muted-foreground', more ? 'flex' : 'hidden sm:flex')}><span className="w-10 shrink-0">From</span><input type="date" value={f.from} onChange={set('from')} className={field} data-testid="input-photo-from" /></label>
        <label className={cn('items-center gap-2 text-sm text-muted-foreground', more ? 'flex' : 'hidden sm:flex')}><span className="w-10 shrink-0">To</span><input type="date" value={f.to} onChange={set('to')} className={field} data-testid="input-photo-to" /></label>
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-4">
          <Button variant="outline" size="sm" className="min-h-10 sm:hidden" onClick={() => setMore((m) => !m)} aria-expanded={more} data-testid="button-photo-filters">{more ? 'Fewer filters' : 'Filters'}</Button>
          {access.admin && (
            <button
              onClick={() => setF((x) => ({ ...x, deleted: !x.deleted }))} aria-pressed={f.deleted}
              className={cn('rounded-full border px-3 py-1 text-xs touch:min-h-10', f.deleted ? 'border-destructive bg-destructive text-destructive-foreground' : 'hover:bg-accent')}
              data-testid="toggle-deleted-photos"
            >
              Deleted photos
            </button>
          )}
          {any && <Button variant="ghost" size="sm" className="touch:min-h-10" onClick={() => { setQ(''); setF(EMPTY); }} data-testid="button-clear-photo-filters">Clear filters</Button>}
        </div>
      </div>
      <PhotoTimeline params={params} showJob emptyText={any ? 'No photos match these filters.' : 'No photos yet. Take photos from a job, a customer, or with "Take photos" above.'} />
    </div>
  );
}
