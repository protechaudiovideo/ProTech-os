// A job's design plans (/layout/jobs/:coreProjectId), linked from the job page; "New plan" starts one on this job.
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, DraftingCompass, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState, ListGroup } from '@/components/ds';
import { PageHeader } from '@/components/page-chrome';
import { get } from '@/lib/api';
import { API, useLayoutAccess, type LayoutJob, type PlanSummary } from './api';
import { LayoutNav, PlanRow, useNewPlan } from './common';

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
  return (
    <div className="mx-auto max-w-4xl">
      <Link href="/" className="mb-1 inline-flex min-h-8 items-center gap-1 text-small text-ink-muted hover:text-ink"><ChevronLeft className="size-4" /> All plans</Link>
      <PageHeader title={job.name} description={[job.number, job.customerName, job.address].filter(Boolean).join(' · ')}
        actions={start ? <Button size="sm" onClick={start} disabled={create.isPending} className="md:hidden" data-testid="button-fab-new-plan"><Plus /> New plan</Button> : undefined}
        primaryAction={start ? { label: 'New plan', icon: Plus, onClick: start, disabled: create.isPending, testId: 'button-job-new-plan' } : undefined} />
      <LayoutNav />
      {plans.length ? (
        <ListGroup testId="list-job-plans">{plans.map((p) => <PlanRow key={p.id} plan={p} />)}</ListGroup>
      ) : (
        <EmptyState icon={DraftingCompass} title="No design plans on this job yet"
          description={canEdit ? 'Start a plan, upload the floor-plan PDFs and place the devices.' : 'A project manager starts the plan for this job.'} />
      )}
    </div>
  );
}
