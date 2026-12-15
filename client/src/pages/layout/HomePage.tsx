// Layout home (D-49): design plans grouped by job, with search; "New plan" picks the job first.
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { DraftingCompass, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState, ListGroup } from '@/components/ds';
import { Input } from '@/components/ui/input';
import { LoadError } from '@/components/load-error';
import { PageHeader } from '@/components/page-chrome';
import { get } from '@/lib/api';
import { API, useLayoutAccess, type LayoutHome } from './api';
import { JobPicker, LayoutNav, PlanRow, useNewPlan } from './common';

function useDebounced<T>(value: T, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export default function HomePage() {
  const { canEdit } = useLayoutAccess();
  const [q, setQ] = useState('');
  const query = useDebounced(q.trim());
  const [picking, setPicking] = useState(false);
  const create = useNewPlan();
  const { data, isLoading, error, refetch } = useQuery<LayoutHome>({
    queryKey: ['layout-home', query], queryFn: () => get<LayoutHome>(`${API}/home${query ? `?q=${encodeURIComponent(query)}` : ''}`),
  });
  const empty = !error && !isLoading && data && !data.jobs.length;

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Layout" description="Floor-plan design plans for each job: device icons, rooms, cable runs and PDF export."
        actions={canEdit ? <Button size="sm" onClick={() => setPicking(true)} className="md:hidden" data-testid="button-fab-new-plan"><Plus /> New plan</Button> : undefined}
        primaryAction={canEdit ? { label: 'New plan', icon: Plus, onClick: () => setPicking(true), testId: 'button-new-plan' } : undefined} />
      <LayoutNav />
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Plan, job, customer or address" className="pl-9" aria-label="Search plans" data-testid="input-plan-search" />
      </div>
      {isLoading && <p className="py-8 text-center text-small text-ink-muted">Loading…</p>}
      {error && <LoadError label="plans" error={error} retry={() => void refetch()} />}
      {empty && (
        <EmptyState className="mt-6" icon={DraftingCompass} title={query ? 'No plans match' : 'No design plans yet'}
          description={query ? 'Try a job number, customer or street.' : canEdit ? 'Start one from a job: upload its floor-plan PDFs, then place the devices.' : 'Plans appear here once a project manager starts one for a job.'} />
      )}
      {data?.jobs.map(({ job, plans }) => (
        <ListGroup key={job.id} testId={`group-job-${job.id}`}
          title={<Link href={`/jobs/${job.id}`} className="hover:text-ink" data-testid={`link-job-${job.id}`}>{[job.name, job.customerName].filter(Boolean).join(' · ')}</Link>}>
          {plans.map((p) => <PlanRow key={p.id} plan={p} />)}
        </ListGroup>
      ))}
      <JobPicker open={picking} onOpenChange={setPicking} busy={create.isPending} onPick={(job) => create.mutate(job)} />
    </div>
  );
}
