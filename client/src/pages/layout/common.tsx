// Shared pieces of the Layout list screens: the section navigation, a plan row, the job picker and "New plan".
import { JobPicker as SharedJobPicker } from '@/components/ds/job-picker';
import { useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, DraftingCompass, Ellipsis, LoaderCircle, Shapes, Trash2 } from 'lucide-react';
import { ModuleTabs } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { ListGroup, ListRow, StatusBadge } from '@/components/ds';
import { useToast } from '@/hooks/use-toast';
import { del, get, post } from '@/lib/api';
import { planFolders, planStatus, usePlanVersions } from './PlanVersions';
import { ChoiceField } from '@/components/ui/choice-field';
import { API, plural, shortDate, useLayoutAccess, type LayoutJob, type PlanSummary, type PlanView } from './api';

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

const order = { current: 0, draft: 1, previous: 2 };

export function PlanList({ plans, title, testId }: { plans: PlanSummary[]; title?: ReactNode; testId?: string }) {
  const [filter, setFilter] = useState('');
  const folders = planFolders(plans);
  const noFolder = plans.some(plan => !plan.folder);
  const available = filter === 'root' ? noFolder : folders.some(name => filter === 'folder-' + name);
  const selected = available ? filter : '';
  const rows = plans.filter(plan => !selected || (selected === 'root' ? !plan.folder : selected === 'folder-' + plan.folder))
    .sort((a, b) => order[a.status ?? 'current'] - order[b.status ?? 'current']);
  return (
    <ListGroup title={title} testId={testId} action={folders.length > 0 && (
      <ChoiceField density="filter" aria-label="Filter plans by folder" className="max-w-44 truncate"
        value={selected} onChange={e => setFilter(e.target.value)} data-testid="plan-folder-filter">
        <option value="">All folders</option>
        {noFolder && <option value="root">No folder</option>}
        {folders.map(name => <option key={name} value={'folder-' + name}>{name}</option>)}
      </ChoiceField>
    )}>
      {rows.map(plan => <PlanRow key={plan.id} plan={plan} />)}
    </ListGroup>
  );
}

function PlanRow({ plan }: { plan: PlanSummary }) {
  const summary = [plan.folder, shortDate(plan.updatedAt), plan.updatedByName].filter(Boolean).join(' · ');
  const counts = [plural(plan.floors, 'floor'), plural(plan.devices, 'device')].join(' · ');
  const meta = <span title={summary + ' · ' + counts}>{summary}<span className="max-sm:sr-only"> · {counts}</span></span>;
  const status = plan.status ?? 'current';
  const badge = <StatusBadge tone={status === 'current' ? 'ok' : 'neutral'} density="compact" dot={false}>{planStatus[status]}</StatusBadge>;
  const { canEdit, canManage } = useLayoutAccess();
  const href = `/plans/${plan.id}`;
  if (!canEdit) {
    return <ListRow title={plan.name} meta={meta} icon={DraftingCompass} tone="info" href={href} end={badge} testId={`link-plan-${plan.id}`} />;
  }
  // Stretch the title link over the row, keeping the menu a separate tab stop outside the link.
  return (
    <ListRow testId={`link-plan-${plan.id}`} meta={meta} icon={DraftingCompass} tone="info"
      title={<Link href={href} className="after:absolute after:inset-0 after:end-10"><span className="text-ink">{plan.name}</span></Link>}
      className="relative pe-1 hover:bg-surface-sunk/60"
      end={<>{badge}<PlanMenu plan={plan} canManage={canManage} /></>}
    />
  );
}

function PlanMenu({ plan, canManage }: { plan: PlanSummary; canManage: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const versions = usePlanVersions(plan);
  const [confirming, setConfirming] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const url = `${API}/plans/${plan.id}`;
  const action = useMutation({
    mutationFn: async (command: 'duplicate' | 'delete') => {
      if (command === 'duplicate') return post<PlanView>(`${url}/duplicate`);
      await del(url);
    },
    onSuccess: (copy) => {
      setConfirming(false);
      void qc.invalidateQueries({ queryKey: ['layout-home'] });
      void qc.invalidateQueries({ queryKey: ['layout-job'] });
      toast(copy ? { title: 'Plan duplicated', description: copy.name } : { title: 'Plan deleted' });
    },
    onError: (e: Error, command) => {
      if (command === 'duplicate') toast({ title: 'Could not duplicate the plan', description: e.message, variant: 'destructive' });
    },
  });
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={trigger} variant="ghost" size="sm" iconOnly="always" className="relative"
            aria-label={`Plan options for ${plan.name}`} data-testid={`button-plan-menu-${plan.id}`} disabled={action.isPending}>
            {action.isPending ? <LoaderCircle className="motion-safe:animate-spin" /> : <Ellipsis />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {versions.items}
          <DropdownMenuItem onSelect={() => action.mutate('duplicate')}><Copy /> Duplicate</DropdownMenuItem>
          {canManage && !plan.issued && (
            <DropdownMenuItem tone="destructive" onSelect={() => { action.reset(); setConfirming(true); }}>
              <Trash2 /> Delete
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {versions.dialog}
      {canManage && (
        <AlertDialog open={confirming} onOpenChange={open => { if (!action.isPending) setConfirming(open); }}>
          <AlertDialogContent onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus(); }}>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete plan?</AlertDialogTitle>
              <AlertDialogDescription className="wrap-anywhere">
                This removes “{plan.name}” and all its floors and devices. Other plans stay unchanged.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {action.isError && <p role="alert" className="text-small text-danger">{action.error.message}</p>}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={action.isPending}>Cancel</AlertDialogCancel>
              <Button variant="destructive" onClick={() => action.mutate('delete')} disabled={action.isPending}>
                {action.isPending ? 'Deleting…' : 'Delete plan'}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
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
