// Shared pieces of the Layout list screens: the section tabs (ModuleTabs, which also feed the phone's floating
// navigation), a plan row, the job picker and "New plan".
import { useState } from 'react';
import { useLocation } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DraftingCompass, Search, Shapes } from 'lucide-react';
import { useTouchTablet } from '@/hooks/use-touch-tablet';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { ModuleTabs } from '@/components/page-chrome';
import { ListRow } from '@/components/ds';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { get, post } from '@/lib/api';
import { API, plural, shortDate, type LayoutJob, type PlanSummary, type PlanView } from './api';

export function LayoutNav() {
  const [location] = useLocation();
  const tablet = useTouchTablet();
  return (
    <ModuleTabs
      label="Floor Plan Design sections"
      end={tablet && <SidebarTrigger className="size-11" data-testid="button-sidebar-toggle" />}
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
  const { data: jobs = [], isLoading } = useQuery<LayoutJob[]>({
    queryKey: ['layout-jobs', q], queryFn: () => get<LayoutJob[]>(`${API}/jobs?q=${encodeURIComponent(q.trim())}`), enabled: open,
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>New plan: pick the job</DialogTitle>
          <DialogDescription>A design plan always belongs to a job. Its address goes on the title block.</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
          <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Job, number or customer" className="pl-8" data-testid="input-job-search" aria-label="Search jobs" />
        </div>
        <div className="max-h-80 overflow-y-auto rounded-xl border border-line" data-glass-off="">
          {isLoading ? <p className="p-4 text-small text-ink-muted">Loading…</p>
            : !jobs.length ? <p className="p-4 text-small text-ink-muted">No jobs match.</p>
              : jobs.map((j) => (
                <button key={j.id} type="button" disabled={busy} onClick={() => onPick(j)} data-testid={`option-job-${j.id}`}
                  className="flex min-h-11 w-full items-start gap-2 border-b border-line px-3 py-2.5 text-left last:border-b-0 hover:bg-surface-sunk/60 disabled:opacity-50">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{j.name}</span>
                    <span className="block truncate text-small text-ink-muted">{[j.number, j.customerName, j.address].filter(Boolean).join(' · ')}</span>
                  </span>
                  {j.status !== 'active' && <span className="shrink-0 text-label text-ink-muted">{j.status}</span>}
                </button>
              ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
