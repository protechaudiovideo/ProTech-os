// A job's design plans (/layout/jobs/:coreProjectId), linked from the job page; "New plan" starts one on this job.
import { useQuery } from '@tanstack/react-query';
import { DraftingCompass, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ds';
import { PageHeader } from '@/components/page-chrome';
import { get } from '@/lib/api';
import { API, useLayoutAccess, type LayoutJob, type PlanSummary } from './api';
import { LayoutNav, PlanList, useNewPlan } from './common';

export default function JobPage({ coreProjectId }: { coreProjectId: string }) {
  const { canEdit } = useLayoutAccess();
  const create = useNewPlan();
  const { data, isLoading, error } = useQuery<{ job: LayoutJob; plans: PlanSummary[] }>({
    queryKey: ['layout-job', coreProjectId], queryFn: () => get(`${API}/jobs/${coreProjectId}`),
  });
  const start = data && canEdit ? () => create.mutate(data.job) : undefined;

  if (isLoading) return <p className="p-6 text-small text-ink-muted">Loading…</p>;
  if (error || !data) return <p className="p-6 text-small text-ink-muted">{(error as Error | null)?.message ?? 'Job not found.'}</p>;
  const { job, plans } = data;
  const details = [job.number, job.customerName, job.address].filter(Boolean).join(' · ');
  const hasFolders = plans.some(plan => plan.folder);
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={job.name} description={hasFolders ? undefined : details}
        actions={start && <Button size="sm" onClick={start} disabled={create.isPending} data-testid="button-job-new-plan"><Plus /> New plan</Button>} />
      <LayoutNav />
      {plans.length ? (
        <PlanList title={hasFolders ? details : undefined} testId="list-job-plans" plans={plans} />
      ) : (
        <EmptyState icon={DraftingCompass} title="No design plans on this job yet"
          description={canEdit ? 'Start a plan, upload the floor-plan PDFs and place the devices.' : 'A project manager starts the plan for this job.'} />
      )}
    </div>
  );
}
