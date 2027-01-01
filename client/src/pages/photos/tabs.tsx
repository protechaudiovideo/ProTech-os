// The Photos tabs on the job page and the customer page (PHO-051, PHO-052).
import { JobPhotoScope, useJobPhotoScope } from './JobPhotoScope';
import { useState } from 'react';
import { Segmented } from '@/components/ds/segmented';
import { PendingUploads, PhotoTimeline, TakePhotosButtons, TakePhotosDialogButton, useFacets, usePhotoAccess } from './components';

export function JobPhotosTab({ jobId, jobName, customerId }: { jobId: string; jobName: string; customerId: string | null }) {
  const access = usePhotoAccess();
  const scope = useJobPhotoScope(jobId, customerId, access.see);
  return (
    <div data-testid="tab-content-photos">
      {(access.take || scope.available) && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <JobPhotoScope scope={scope} />
          {access.take && <TakePhotosButtons target={{ jobId, customerId, label: jobName }} />}
        </div>
      )}
      <PendingUploads jobId={jobId} />
      <PhotoTimeline
        key={scope.wide ? 'client' : 'job'}
        params={scope.wide && customerId ? { customerId } : { jobId }}
        showJob={scope.wide}
        emptyText={scope.wide ? 'No photos for this client yet.' : 'No photos assigned to this job yet.'}
      />
    </div>
  );
}

/** All of a customer's photos (every job, and the ones with no job), with a job filter. */
export function CustomerPhotosTab({ customerId, customerName }: { customerId: string; customerName: string }) {
  const access = usePhotoAccess();
  const { data: facets } = useFacets(customerId);
  const [job, setJob] = useState<string>('all');
  const option = (value: string, label: string, count?: number) => ({
    value, label, count, testId: `filter-job-${value}`,
    ariaLabel: count == null ? label : `${label}, ${count} ${count === 1 ? 'photo' : 'photos'}`,
  });
  const total = (facets?.customers.find((c) => c.id === customerId)?.count) ?? undefined;
  const withJob = (facets?.jobs ?? []).reduce((s, j) => s + j.count, 0);
  return (
    <div data-testid="tab-content-photos">
      {access.take && <div className="mb-3"><TakePhotosDialogButton customer={{ id: customerId, name: customerName }} /></div>}
      <PendingUploads customerId={customerId} />
      {!!facets?.jobs.length && (
        <Segmented
          aria-label="Filter photos by job" testId="filter-photo-jobs"
          size="compact" fill={false} className="mb-3 w-fit max-sm:w-full [&>button]:min-h-6"
          value={job} onChange={setJob}
          options={[
            option('all', 'All jobs', total),
            ...facets.jobs.map((j) => option(j.id, j.name, j.count)),
            ...(total != null && total > withJob ? [option('none', 'No job', total - withJob)] : []),
          ]}
        />
      )}
      <PhotoTimeline
        params={{ customerId, jobId: job !== 'all' && job !== 'none' ? job : undefined, noJob: job === 'none' ? '1' : undefined }}
        showJob={job === 'all'}
        emptyText="No photos for this customer yet."
      />
    </div>
  );
}
