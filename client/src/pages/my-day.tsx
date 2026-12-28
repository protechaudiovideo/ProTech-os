import { CrewStops } from './timeclock-app/components/today-stops';
import { useCrewPlan } from './timeclock-app/hooks/use-crew-plan';
import { directionsUrl } from '@/lib/directions';
import { justCallHref } from '@/lib/justcall';
import { BenchTests } from '@/pages/proposals/pages/engineering/BenchTests';
import { AskEngineering } from '@/components/engineering/AskEngineering';
// "My day" (plan 5.6, LIF-090..093): the phone view for technicians and project managers. Today's job(s) from the
// schedule and the crew, the address with directions, clock in/out, the daily report, a field change capture,
// the van sundries and pull list, the equipment with where it is (no prices) and the job's logins.
import { LoadError } from '@/components/load-error';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, CheckCircle2, Clock, ExternalLink, MapPin, NotebookPen, Phone, Ticket } from 'lucide-react';
import { StatusBadge } from '@/components/ds';
import { FieldVisits } from './crm/field-visits';
import { CrewSummary, ReportOrganizer } from './crm/daily-reports';
import { dayLabel, IssueList } from './crm/report-controls';
import type { ReportIssue, ReportSummary, ReportText } from '@shared/daily-reports';
import { Group } from './grouped';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useToast } from '@/hooks/use-toast';
import { get } from '@/lib/api';
import { PageHeader } from '@/components/page-chrome';
import { useAuth } from '@/hooks/use-auth';
import { AddChangeDialog, DailyReportForm, errorText, LoginsList, PullList, ReadinessLines, SundriesCard, type Readiness } from './crm/job-lifecycle';

interface DayJob {
  id: string; name: string; customerName: string | null; customerPhone: string | null; address: string | null; mapsUrl: string | null; assignedToMe: boolean;
  siteReview: { title: string; subtitle: string; href: string } | null;
  installStart: string | null; installEnd: string | null; bookedAt: string | null;
  readiness: Pick<Readiness, 'lines' | 'totals' | 'pullList' | 'sundries'>;
  logins: Array<{ id: string; label: string; kind: string; url: string | null }>;
  reportSubmitted: boolean; report: ReportSummary;
  previous: { date: string; author: string; sections: ReportText } | null;
}
interface MyDay { date: string; jobs: DayJob[]; issues: ReportIssue[]; dictationEnabled: boolean; upcoming: Array<{ id: string; name: string; customerName: string | null; installStart: string }> }

const longDate = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

export function MyDayPage() {
  const { user } = useAuth();
  const plan = useCrewPlan(user && user.access.timeclock && user.access.timeclock !== 'none' ? user.id : undefined);
  const hasPlan = !!plan.data?.stops.length;
  const showCrew = hasPlan || plan.isError;
  const [reporting, setReporting] = useState<string | null>(null);
  const { data, isLoading, error, refetch } = useQuery<MyDay>({
    queryKey: ['/api/lifecycle/my-day', user?.id], queryFn: () => get('/api/lifecycle/my-day'), enabled: !!user,
  });
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="My Day"
        className={showCrew ? 'max-md:mb-4' : undefined}
        description={'Projects · ' + (data ? longDate(data.date) : 'Today’s job')}
        actions={['edit', 'manage'].includes(user?.access.parkingtickets ?? 'none')
          ? <Button variant="outline" asChild><Link href="/parking-tickets/new" data-testid="link-myday-parking-ticket"><Ticket /> Parking ticket</Link></Button>
          : undefined}
      />
      {showCrew && <div className="mb-2"><CrewStops plan={plan} compact /></div>}
      {error && !data ? <LoadError label="your day" error={error} retry={() => void refetch()} /> : isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : (
        <div className="space-y-6">
          <ReportOrganizer key={user?.id + data.date} date={data.date} jobs={data.jobs.filter(j => j.report.canFile && !j.report.filed)}
            enabled={data.dictationEnabled} openJob={setReporting} />
          <IssueList issues={data.issues.filter(issue => issue.jobId !== reporting)} showJob />
          <BenchTests mine />
          {data.jobs.length === 0 && (
            <Card density="compact"><CardContent className="py-6 text-center text-small text-ink-muted" data-testid="text-no-job-today">{hasPlan ? 'No project visits on the calendar. Check the crew plan above.' : 'Nothing is scheduled for you today.'}</CardContent></Card>
          )}
          {data.jobs.map((j, i) => <DayJobCard hasPlan={hasPlan} key={user?.id + j.id} j={j} date={data.date} primary={i === 0 && !reporting}
            reporting={reporting === j.id} setReporting={open => setReporting(open ? j.id : null)} />)}
          {data.upcoming.length > 0 && (
            <Group title="Coming up">
              {data.upcoming.map((u) => (
                <Link key={u.id} href={`/projects/${u.id}`} className="flex min-h-11 flex-col gap-0.5 px-4 py-2.5 text-[15px] sm:flex-row sm:items-center sm:justify-between sm:gap-3 hover:bg-surface-sunk/60">
                  <span className="min-w-0 break-words">{u.customerName ? `${u.customerName} · ` : ''}{u.name}</span>
                  <span className="shrink-0 text-small text-ink-muted">{longDate(u.installStart)}</span>
                </Link>
              ))}
            </Group>
          )}
        </div>
      )}
    </div>
  );
}

function DayJobCard({ j, date, primary, reporting, setReporting, hasPlan }: {
  hasPlan: boolean;
  j: DayJob; date: string; primary: boolean; reporting: boolean; setReporting: (open: boolean) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const anchor = useRef<HTMLDivElement>(null);
  useEffect(() => { if (reporting) anchor.current?.scrollIntoView({ block: 'start' }); }, [reporting]);
  const [capturing, setCapturing] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['/api/lifecycle/my-day'] });
  const fail = (err: unknown) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' });
  const t = j.readiness.totals;
  return (
    <section className="space-y-5" data-testid={`my-day-job-${j.id}`}>
      <Card density="compact">
        <CardContent className="space-y-3 py-3.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-title text-ink" data-testid="text-day-job-name">{j.name}</h2>
              {j.customerName && <div className="text-small text-ink-muted">{j.customerName}</div>}
            </div>
            {j.assignedToMe && <StatusBadge tone="info" dot={false} className="mt-1">{hasPlan ? 'Project visit' : 'Your job'}</StatusBadge>}
          </div>
          {j.address && j.mapsUrl && (
            <a href={directionsUrl(j.address)} title="Directions in Google Maps" target="_blank" rel="noreferrer" className="flex min-h-11 items-start gap-2 text-[15px] text-brand hover:underline" data-testid="link-directions">
              <MapPin className="mt-0.5 size-4 shrink-0" aria-hidden /><span className="min-w-0 [overflow-wrap:anywhere]">{j.address}</span>
            </a>
          )}
          {j.siteReview && (
            <Link href={j.siteReview.href} data-testid="link-site-review" className="flex min-h-11 items-start gap-2">
              <MapPin className="mt-0.5 size-4 shrink-0 text-warn" />
              <span className="min-w-0">
                <span className="block text-[15px] font-medium text-brand">{j.siteReview.title}</span>
                <span className="block text-small text-ink-muted">{j.siteReview.subtitle}</span>
              </span>
            </Link>
          )}
          <div className="space-y-1 border-t border-line pt-3">
            <CrewSummary summary={j.report} />
            {j.report.canFile && !j.report.filed && <p className="text-small text-ink-muted">Before clocking out, file the report or arrange a paid handoff. Record your actual hours.</p>}
          </div>
          <div className="grid grid-cols-2 gap-2 [&_a]:min-h-11 [&_button]:min-h-11 [&_button]:whitespace-normal [&_button]:px-2">
            <Button variant="outline" asChild><Link href="/timeclock" data-testid="link-clock"><Clock /> Clock in/out</Link></Button>
            <Button variant={primary && !j.reportSubmitted ? 'default' : 'outline'}
              onClick={() => setReporting(!reporting)} aria-expanded={reporting} data-testid="button-day-report">
              {j.reportSubmitted ? <CheckCircle2 className="text-ok" /> : <NotebookPen />}
              {reporting ? 'Close report' : j.reportSubmitted ? 'Report filed' : j.report.canFile ? 'Daily report'
                : j.report.canManage && !j.report.lead ? 'Assign lead' : 'Crew notes'}
            </Button>
            <Button variant="outline" onClick={() => setCapturing(true)} data-testid="button-day-change"><Camera /> Add-on / change</Button>
            <AskEngineering jobId={j.id} />
            {j.customerPhone
              ? <Button variant="outline" asChild><a href={justCallHref(j.customerPhone)}><Phone /> Call client</a></Button>
              : <Button variant="outline" asChild><Link href={`/projects/${j.id}`}><ExternalLink /> Open job</Link></Button>}
          </div>
          {j.customerPhone && <Link href={`/projects/${j.id}`} className="inline-flex min-h-8 items-center text-small font-medium text-brand hover:underline" data-testid="link-open-job">Open the job</Link>}
        </CardContent>
      </Card>
      {reporting && <div ref={anchor} className="space-y-4">
        <DailyReportForm jobId={j.id} date={date} onDone={() => { setReporting(false); void refresh(); }} />
      </div>}
      <FieldVisits jobId={j.id} date={date} />
      {j.previous && <Card density="compact"><CardContent className="py-3">
        <details>
          <summary className="min-h-11 cursor-pointer py-2 text-body-strong">Last visit · {dayLabel(j.previous.date)} · {j.previous.author}</summary>
          {(['done','left','didntGoWell','notes','changeOrders'] as const).map((k, index) => j.previous!.sections[k] &&
            <div key={k} className="my-2 text-body">
              <p className="text-small text-ink-muted">{['Finished','Work left','Trouble','Notes','Change orders'][index]}</p>
              <p className="whitespace-pre-wrap break-words">{j.previous!.sections[k]}</p>
            </div>)}
        </details>
      </CardContent></Card>}
      {capturing && <AddChangeDialog jobId={j.id} money={false} onClose={() => setCapturing(false)} />}

      <Group title="Equipment" aside={<span data-testid="text-day-equipment">{t.ready} of {t.lines} {t.lines === 1 ? 'line' : 'lines'} here</span>} divided={false}>
        <ReadinessLines lines={j.readiness.lines} totals={t} />
      </Group>
      <Group title="Logins and Wi-Fi" divided={false} bodyClassName="px-4 py-3">
        <LoginsList jobId={j.id} logins={j.logins} canReveal />
      </Group>
      <SundriesCard jobId={j.id} sundries={j.readiness.sundries} canTick onChange={refresh} onFail={fail} />
      {j.readiness.pullList.length > 0 && <PullList pull={j.readiness.pullList} />}
    </section>
  );
}
