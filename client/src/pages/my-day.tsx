import { BenchTests } from '@/pages/proposals/pages/engineering/BenchTests';
import { AskEngineering } from '@/components/engineering/AskEngineering';
// "My day" (plan 5.6, LIF-090..093): the phone view for technicians and project managers. Today's job(s) from the
// schedule and the crew, the address with directions, clock in/out, the daily report, a field change capture,
// the van sundries and pull list, the equipment with where it is (no prices) and the job's logins.
import { LoadError } from '@/components/load-error';
import { useState } from 'react';
import { Link } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, CheckCircle2, Clock, ExternalLink, MapPin, NotebookPen, Phone, Ticket } from 'lucide-react';
import { StatusBadge } from '@/components/ds';
import { Group } from './grouped';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from './crm/light-card';
import { useToast } from '@/hooks/use-toast';
import { PageHeader } from '@/components/page-chrome';
import { useAuth } from '@/hooks/use-auth';
import { AddChangeDialog, DailyReportForm, errorText, LoginsList, PullList, ReadinessLines, SundriesCard, type Readiness } from './crm/job-lifecycle';

interface DayJob {
  id: string; name: string; customerName: string | null; customerPhone: string | null; address: string | null; mapsUrl: string | null; assignedToMe: boolean;
  installStart: string | null; installEnd: string | null; bookedAt: string | null;
  readiness: Pick<Readiness, 'lines' | 'totals' | 'pullList' | 'sundries'>;
  logins: Array<{ id: string; label: string; kind: string; url: string | null }>;
  reportSubmitted: boolean;
}
interface MyDay { date: string; jobs: DayJob[]; upcoming: Array<{ id: string; name: string; customerName: string | null; installStart: string }> }

const longDate = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

export function MyDayPage() {
  const { user } = useAuth();
  const { data, isLoading, error, refetch } = useQuery<MyDay>({ queryKey: ['/api/lifecycle/my-day'] });
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="My Day"
        description={'Projects · ' + (data ? longDate(data.date) : 'Today’s job')}
        actions={['edit', 'manage'].includes(user?.access.parkingtickets ?? 'none')
          ? <Button variant="outline" asChild><Link href="/parking-tickets/new" data-testid="link-myday-parking-ticket"><Ticket /> Parking ticket</Link></Button>
          : undefined}
      />
      {error && !data ? <LoadError label="your day" error={error} retry={() => void refetch()} /> : isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : (
        <div className="space-y-6">
          <BenchTests mine />
          {data.jobs.length === 0 && (
            <Card><CardContent className="py-6 text-center text-small text-ink-muted" data-testid="text-no-job-today">Nothing is scheduled for you today.</CardContent></Card>
          )}
          {data.jobs.map((j) => <DayJobCard key={j.id} j={j} />)}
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

function DayJobCard({ j }: { j: DayJob }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [reporting, setReporting] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['/api/lifecycle/my-day'] });
  const fail = (err: unknown) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' });
  const t = j.readiness.totals;
  return (
    <section className="space-y-5" data-testid={`my-day-job-${j.id}`}>
      <Card>
        <CardContent className="space-y-3 py-3.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-title text-ink" data-testid="text-day-job-name">{j.name}</h2>
              {j.customerName && <div className="text-small text-ink-muted">{j.customerName}</div>}
            </div>
            {j.assignedToMe && <StatusBadge tone="info" dot={false} className="mt-1">Your job</StatusBadge>}
          </div>
          {j.address && (
            <a href={j.mapsUrl ?? '#'} target="_blank" rel="noreferrer" className="flex min-h-8 items-start gap-2 text-[15px] text-brand hover:underline" data-testid="link-directions">
              <MapPin className="mt-0.5 size-4 shrink-0" /><span className="break-words">{j.address}</span>
            </a>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" asChild><Link href="/timeclock" data-testid="link-clock"><Clock /> Clock in/out</Link></Button>
            {j.reportSubmitted
              ? <Button variant="outline" onClick={() => setReporting((r) => !r)} data-testid="button-day-report"><CheckCircle2 className="text-green-600" /> Report filed</Button>
              : <Button onClick={() => setReporting((r) => !r)} data-testid="button-day-report"><NotebookPen /> Daily report</Button>}
            <Button variant="outline" onClick={() => setCapturing(true)} data-testid="button-day-change"><Camera /> Add-on / change</Button>
            <AskEngineering jobId={j.id} />
            {j.customerPhone
              ? <Button variant="outline" asChild><a href={`tel:${j.customerPhone}`}><Phone /> Call client</a></Button>
              : <Button variant="outline" asChild><Link href={`/projects/${j.id}`}><ExternalLink /> Open job</Link></Button>}
          </div>
          {j.customerPhone && <Link href={`/projects/${j.id}`} className="inline-flex min-h-8 items-center text-small font-medium text-brand hover:underline" data-testid="link-open-job">Open the job</Link>}
        </CardContent>
      </Card>
      {reporting && <DailyReportForm jobId={j.id} onDone={() => { setReporting(false); void refresh(); }} />}
      {capturing && <AddChangeDialog jobId={j.id} money={false} onClose={() => setCapturing(false)} />}

      <Group title="Equipment" aside={<span data-testid="text-day-equipment">{t.ready} of {t.lines} here</span>} divided={false}>
        <ReadinessLines lines={j.readiness.lines} />
      </Group>
      <Group title="Logins and Wi-Fi" divided={false} bodyClassName="px-4 py-3">
        <LoginsList jobId={j.id} logins={j.logins} canReveal />
      </Group>
      <SundriesCard jobId={j.id} sundries={j.readiness.sundries} canTick onChange={refresh} onFail={fail} />
      {j.readiness.pullList.length > 0 && <PullList pull={j.readiness.pullList} />}
    </section>
  );
}
