// The Photos tabs on the job page and the customer page (PHO-051, PHO-052).
import { useState } from 'react';
import { cn } from '@/lib/utils';
import { PendingUploads, PhotoTimeline, TakePhotosButtons, TakePhotosDialogButton, useFacets, usePhotoAccess } from './components';

export function JobPhotosTab({ jobId, jobName, customerId }: { jobId: string; jobName: string; customerId: string | null }) {
  const access = usePhotoAccess();
  return (
    <div data-testid="tab-content-photos">
      {access.take && <div className="mb-3"><TakePhotosButtons target={{ jobId, customerId, label: jobName }} /></div>}
      <PendingUploads jobId={jobId} />
      <PhotoTimeline params={{ jobId }} emptyText={access.take ? 'No photos yet. Take the first one with the camera button.' : 'No photos of this job yet.'} />
    </div>
  );
}

/** All of a customer's photos (every job, and the ones with no job), with a job filter. */
export function CustomerPhotosTab({ customerId, customerName }: { customerId: string; customerName: string }) {
  const access = usePhotoAccess();
  const { data: facets } = useFacets(customerId);
  const [job, setJob] = useState<string>('all');
  const chip = (key: string, label: string, count?: number) => (
    <button
      key={key} onClick={() => setJob(key)} aria-pressed={job === key}
      className={cn('whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium touch:min-h-10', job === key ? 'bg-brand-soft text-brand-ink' : 'bg-surface-sunk text-ink-muted hover:text-ink')}
      data-testid={`filter-job-${key}`}
    >
      {label}{count != null ? <span className="ml-1 opacity-70">{count}</span> : null}
    </button>
  );
  const total = (facets?.customers.find((c) => c.id === customerId)?.count) ?? undefined;
  const withJob = (facets?.jobs ?? []).reduce((s, j) => s + j.count, 0);
  return (
    <div data-testid="tab-content-photos">
      {access.take && <div className="mb-3"><TakePhotosDialogButton customer={{ id: customerId, name: customerName }} /></div>}
      <PendingUploads customerId={customerId} />
      {!!facets?.jobs.length && (
        <div className="no-scrollbar -mx-1 mb-3 flex gap-1.5 overflow-x-auto px-1 pb-1" data-testid="filter-photo-jobs">
          {chip('all', 'All jobs', total)}
          {facets.jobs.map((j) => chip(j.id, j.name, j.count))}
          {total != null && total > withJob && chip('none', 'No job', total - withJob)}
        </div>
      )}
      <PhotoTimeline
        params={{ customerId, jobId: job !== 'all' && job !== 'none' ? job : undefined, noJob: job === 'none' ? '1' : undefined }}
        showJob={job === 'all'}
        emptyText="No photos for this customer yet."
      />
    </div>
  );
}
