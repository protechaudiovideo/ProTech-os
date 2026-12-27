import { useContext, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { addDays } from '@shared/proposals/dates';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { paneTitleFocusClass } from '@/components/ui/kit-styles';
import { easternDate } from '@shared/today';
import { GroupSection } from '@/components/ds/list';
import { Segmented } from '@/components/ds/segmented';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { rowPad } from '@/components/ui/collection-styles';
import { PilotUser } from '@/shell/PilotHeader';
import { Button, ErrorState, Loading } from '../../components/ui';
import { osFetch } from '../../lib/osApi';

interface Summary {
  reviewed: number;
  unchanged: number;
  material: number;
  byCategory: Record<string, number>;
  bySystem: Record<string, { reviewed: number; unchanged: number }>;
}
interface Proposal {
  quoteId: string;
  displayName: string;
  number: string;
  version: number;
  reviewedAt: string | null;
  changes: string[];
  deltaCents: number;
}
interface Project {
  jobId: string;
  jobName: string;
  completedOn: string | null;
  quotedHours: number | null;
  originalHours: number | null;
  approvedChangeHours: number | null;
  signedFieldHours: number | null;
  signedTechnicianHours: number | null;
  additionHours: number | null;
  quotedProgrammingHours: number | null;
  programmingHours: number | null;
  onSiteHours: number | null;
  personHours: number | null;
  remoteHours: number | null;
  varianceHours: number | null;
  issues: string[];
}
interface Performance {
  learning: Summary & {
    tracked: number;
    pending: number;
    weekly: Summary;
    recent: Proposal[];
    sent: number;
    accepted: number;
  };
  field: { total: number; items: Project[] } | null;
}

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', signDisplay: 'exceptZero' });
const shortDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function dayLabel(iso: string) {
  return shortDay.format(new Date(iso + 'T12:00:00Z'));
}

function hours(n: number | null) {
  return n == null ? 'Unknown' : Number(n.toFixed(2)) + ' hr';
}

function ProposalLine({ item }: { item: Proposal }) {
  const date = item.reviewedAt && dayLabel(easternDate(new Date(item.reviewedAt)));
  return (
    <Link to={'/quotes/' + encodeURIComponent(item.quoteId) + '?tab=review'} className={'block hover:bg-muted/40 focus-visible:-outline-offset-2 ' + rowPad}>
      <span className="flex flex-wrap items-baseline justify-between gap-x-2">
        <span className="text-row text-primary">{item.displayName || item.number}</span>
        {item.deltaCents !== 0 && <span className="text-small tabular-nums">{currency.format(item.deltaCents / 100)}</span>}
      </span>
      <span className="block text-small text-ink-muted">
        {item.displayName && item.number + ' · '}v{item.version}
        {date && ' · ' + date}
        {item.changes.length > 0 && ' · ' + item.changes.join(', ')}
      </span>
    </Link>
  );
}

function ProjectLine({ item }: { item: Project }) {
  const difference = item.varianceHours;
  return (
    <details className={rowPad}>
      <DisclosureSummary density="inline" secondary={
        'Quoted ' + hours(item.quotedHours) + ' · Original work ' + hours(item.originalHours)
      }>
        <span className="flex flex-wrap items-baseline justify-between gap-x-2">
          <span className="text-row">{item.jobName}</span>
          {difference == null
            ? <span className="text-small text-warn">Check records</span>
            : <span className="text-small tabular-nums">{difference === 0 ? 'On estimate' :
              hours(Math.abs(difference)) + (difference > 0 ? ' over' : ' under')}</span>}
        </span>
      </DisclosureSummary>
      <div className="grid gap-1 pt-2 text-small">
        {item.issues.map(issue => <p key={issue}>{issue}</p>)}
        <p>Programming · {hours(item.quotedProgrammingHours)} quoted · {hours(item.programmingHours)} logged</p>
        <p>On site · {hours(item.onSiteHours)} elapsed</p>
        <p>Total labor · {hours(item.personHours)} across all staff · {hours(item.remoteHours)} remote</p>
        {item.signedTechnicianHours != null && <p>Office changes · {hours(item.signedTechnicianHours)} across all staff</p>}
        {(item.signedFieldHours != null || item.signedTechnicianHours == null) && (
          <p>Field changes · {hours(item.signedFieldHours ?? item.approvedChangeHours)} crew time</p>
        )}
        <p>Additions · {hours(item.additionHours)} across all staff</p>
        <a className="justify-self-start text-primary hover:underline" href={'/projects/' + encodeURIComponent(item.jobId)}>View project</a>
      </div>
    </details>
  );
}

function Dashboard({ data }: { data: Performance }) {
  const { learning, field } = data;
  const [period, setPeriod] = useState<'week' | 'all'>('week');
  const weekly = period === 'week';
  const end = easternDate();
  const start = addDays(end, -6);
  const within = (day: string | null) => !weekly || (!!day && day >= start && day <= end);
  const totals = weekly ? learning.weekly : learning;
  const changes = Object.entries(totals.byCategory).sort((a, b) => b[1] - a[1]);
  const systems = Object.entries(totals.bySystem ?? {}).sort((a, b) => b[1].reviewed - a[1].reviewed);
  const pending = learning.recent.filter(q => !q.reviewedAt);
  const edited = learning.recent.filter(q => q.reviewedAt && q.changes.length && within(easternDate(new Date(q.reviewedAt))));
  const projects = field?.items.filter(job => within(job.completedOn));

  const measured = projects?.filter(job => job.varianceHours != null && job.quotedHours && job.quotedHours > 0) ?? [];
  const close = measured.filter(job => Math.abs(job.varianceHours!) <= 0.15 * job.quotedHours!).length;
  return (
    <div className="grid min-w-0 gap-4 [overflow-wrap:anywhere]" data-testid="performance-report">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <Segmented aria-label="Review period" size="compact" options={[
          { value: 'week', label: 'Last 7 days' }, { value: 'all', label: 'All time' },
        ]} value={period} onChange={setPeriod} />
        <span className="text-small text-ink-muted">{weekly ? dayLabel(start) + ' – ' + dayLabel(end) + ' · Eastern' :
          learning.tracked + ' tracked · ' + learning.sent + ' sent · ' + learning.accepted + ' accepted'}</span>
      </div>
      <div className="grid gap-1" aria-live="polite">
        <div className="text-pane-title font-semibold tabular-nums">
          {totals.reviewed ? totals.unchanged + ' of ' + totals.reviewed + ' presented without material edits'
            : weekly ? 'No first presentations in the last 7 days' : 'No first presentations yet'}
        </div>
        <p className="text-small text-ink-muted">
          {changes.length ? 'What changed · ' + changes.map(([key, n]) => key + ' ' + n).join(' · ') :
            'Each consultation draft is compared with the first version you present.'}
        </p>
        {!!systems.length && <details>
          <DisclosureSummary density="inline">By system</DisclosureSummary>
          <div className="grid gap-1 pt-2 text-small md:grid-cols-2 md:gap-x-5">
            {systems.map(([name, s]) => <p className="flex flex-wrap justify-between gap-x-2" key={name}>
              <span>{name}</span>
              <span className="text-ink-muted tabular-nums">{s.unchanged} of {s.reviewed} unchanged</span>
            </p>)}
          </div>
          <p className="pt-1 text-small text-ink-muted">A proposal can include more than one system.</p>
        </details>}
      </div>
      <div className={'grid min-w-0 items-start gap-4' + (field ? ' md:grid-cols-2' : '')}>
        <div className="grid min-w-0 gap-3">
          <GroupSection divided title={'Awaiting review · ' + learning.pending}>
            {pending.map(q => <ProposalLine key={q.quoteId} item={q} />)}
            {!pending.length && <p className={rowPad}>{learning.pending
              ? 'Open Consultations for older drafts.' : 'New consultation drafts will appear here.'}</p>}
          </GroupSection>
          <GroupSection divided title="Edited before presenting">
            {edited.map(q => <ProposalLine key={q.quoteId} item={q} />)}
            {!edited.length && <p className={rowPad}>{totals.material
              ? 'No matching drafts in the recent list.' : 'No edits recorded for this period.'}</p>}
          </GroupSection>
          {learning.recent.length < learning.tracked && <p className="text-small text-ink-muted">
            Lists use the latest {learning.recent.length} of {learning.tracked} tracked proposals.
          </p>}
        </div>
        {field && projects && <div className="grid min-w-0 gap-2">
          <GroupSection divided title="Completed projects">
            {projects.map(j => <ProjectLine key={j.jobId} item={j} />)}
            {!projects.length && <p className={rowPad}>No recent completions in this period.</p>}
          </GroupSection>
          {!!measured.length && <div className="text-small text-ink-muted">
            {close} of {measured.length} comparable jobs within 15% of quoted hours
          </div>}
          <p className="text-small text-ink-muted">
            {field.items.length < field.total && 'Review covers the latest ' + field.items.length + ' of ' + field.total + ' jobs. '}
            {projects.length ? 'Original work excludes additions. Remote time can include programming.' :
              'Link time entries to each project to compare hours after completion.'}
          </p>
        </div>}
      </div>
    </div>
  );
}

function PerformanceReport({ userId }: { userId: string }) {
  const query = useQuery({
    queryKey: ['estimator-performance', userId],
    queryFn: () => osFetch<Performance>('/consultations/performance'),
    gcTime: 0,
    retry: false,
  });
  if (query.data && !query.isError) return <Dashboard data={query.data} />;
  return (
    <div className="fl-root fl-pane-body">
      {query.isError ? <ErrorState title="Couldn’t load the review" error={query.error} onRetry={() => query.refetch()} />
        : <Loading rows={3} />}
    </div>
  );
}

export function EstimatorPerformance() {
  const user = useContext(PilotUser);
  const [params, setParams] = useSearchParams();
  if (!user?.isAdmin || user.kind === 'device' || user.access.proposals !== 'manage') return null;
  const open = params.get('performance') === '1' && params.get('new') !== '1';
  const toggle = (show: boolean) => {
    const next = new URLSearchParams(params);
    if (show) next.set('performance', '1');
    else next.delete('performance');
    setParams(next, { replace: true });
  };
  return (
    <>
      <Button inset="compact" aria-haspopup="dialog" onClick={() => toggle(true)} data-testid="estimator-performance">
        Performance
      </Button>
      <Dialog open={open} onOpenChange={toggle}>
        <DialogContent closeFirst className="flex max-w-4xl flex-col overflow-hidden"
          onOpenAutoFocus={event => {
            const title = (event.target as HTMLElement).querySelector<HTMLElement>('[data-report-title]');
            if (title) { event.preventDefault(); title.focus({ preventScroll: true }); }
          }}>
          <DialogHeader className="shrink-0">
            <DialogTitle data-report-title="" tabIndex={-1} className={paneTitleFocusClass}>Estimator performance</DialogTitle>
            <DialogDescription className="sr-only">Compare consultation drafts, first presentations and completed work.</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 overflow-y-auto overscroll-contain px-1 text-control">
            {open && <PerformanceReport userId={user.id} />}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
