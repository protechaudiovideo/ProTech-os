// Shared pieces of the Layout list screens: the section navigation, a plan row, the job picker and "New plan".
import { JobPicker as SharedJobPicker } from '@/components/ds/job-picker';
import { useState } from 'react';
import { useLocation } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DraftingCompass, Shapes } from 'lucide-react';
import { ModuleTabs } from '@/components/page-chrome';
import { ListRow } from '@/components/ds';
import { useToast } from '@/hooks/use-toast';
import { get, post } from '@/lib/api';
import { API, plural, shortDate, type LayoutJob, type PlanSummary, type PlanView } from './api';

export function LayoutNav() {
  const [location] = useLocation();
  return (
    <ModuleTabs
      label="Floor Plan Design sections"
      location={location}
      tabs={[
        { href: '/', label: 'Plans', icon: DraftingCompass, testId: 'tab-layout-plans', active: location === '/' || location.startsWith('/jobs') },
        { href: '/icons', label: 'Icon key', icon: Shapes, testId: 'tab-layout-icons' },
      ]}
    />
  );
}

export function PlanRow({ plan }: { plan: PlanSummary }) {
  const meta = [plural(plan.floors, 'floor'), plural(plan.devices, 'device'), `${shortDate(plan.updatedAt)}${plan.updatedByName ? `, ${plan.updatedByName}` : ''}`].join(' · ');
  return <ListRow title={plan.name} meta={meta} icon={DraftingCompass} tone="info" href={`/plans/${plan.id}`} testId={`link-plan-${plan.id}`} />;
}

/** Starts a plan on a job and opens it. */
export function useNewPlan() {
  const [, navigate] = useLocation();
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: (job: LayoutJob) => post<PlanView>(`${API}/jobs/${job.id}/plans`, {}),
    onSuccess: (plan) => {
      void qc.invalidateQueries({ queryKey: ['layout-home'] });
      void qc.invalidateQueries({ queryKey: ['layout-job'] });
      navigate(`/plans/${plan.id}`);
    },
    onError: (e: Error) => toast({ title: 'Could not start the plan', description: e.message, variant: 'destructive' }),
  });
}

/** Pick a job (search by name, number or customer). */
export function JobPicker({ open, onOpenChange, onPick, busy }: { open: boolean; onOpenChange: (o: boolean) => void; onPick: (job: LayoutJob) => void; busy?: boolean }) {
  const [q, setQ] = useState('');
  const results = useQuery<LayoutJob[]>({
    queryKey: ['layout-jobs', q], queryFn: () => get<LayoutJob[]>(`${API}/jobs?q=${encodeURIComponent(q.trim())}`), enabled: open,
  });
  return (
    <SharedJobPicker
      title="New plan: pick the job"
      description="A design plan always belongs to a job. Its address goes on the title block."
      open={open} onOpenChange={onOpenChange} busy={busy} onPick={onPick}
      value={q} onValueChange={setQ} results={results}
    />
  );
}
