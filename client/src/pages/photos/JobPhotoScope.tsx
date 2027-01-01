import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearch } from 'wouter';
import { Segmented } from '@/components/ds/segmented';

export function useJobPhotoCounts(jobId: string, customerId: string | null | undefined, enabled: boolean) {
  const job = useQuery<{ count: number }>({
    queryKey: [`/api/photos/count?jobId=${jobId}`], enabled: enabled && !!jobId,
  });
  const client = useQuery<{ count: number }>({
    queryKey: [`/api/photos/count?customerId=${customerId}`], enabled: enabled && !!customerId,
  });
  const jobCount = job.data?.count;
  const clientCount = client.data?.count;
  return { jobCount, clientCount, badge: jobCount === 0 && customerId ? clientCount : jobCount };
}

// A client-wide view is a read filter only. Captures always stay on the current job.
export function useJobPhotoScope(jobId: string | null, customerId: string | null, enabled: boolean) {
  const counts = useJobPhotoCounts(jobId ?? '', customerId, enabled && !!jobId);
  const search = useSearch();
  const [choice, setChoice] = useState<'job' | 'client' | null>(null);
  const { jobCount, clientCount } = counts;
  const available = !!(enabled && jobId && customerId);
  const wide = available && (choice === 'client' || (choice === null && (
    new URLSearchParams(search).get('photoScope') === 'client' ||
    (jobCount === 0 && clientCount != null && clientCount > 0)
  )));
  return { available, wide, jobCount, clientCount, setChoice };
}

export function JobPhotoScope({ scope }: { scope: ReturnType<typeof useJobPhotoScope> }) {
  if (!scope.available) return null;
  return (
    <Segmented<'job' | 'client'>
      aria-label="Photo scope" testId="job-photo-scope" size="compact" fill={false}
      value={scope.wide ? 'client' : 'job'} onChange={scope.setChoice}
      options={[
        { value: 'job', label: 'This job', count: scope.jobCount, testId: 'photos-this-job' },
        { value: 'client', label: 'All client photos', count: scope.clientCount, testId: 'photos-all-client' },
      ]}
    />
  );
}
