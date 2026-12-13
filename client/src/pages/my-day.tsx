// "My day" (plan 5.6, LIF-090..093): the phone view for technicians and project managers. Today's job(s) from the
// schedule and the crew, the address with directions, clock in/out, the daily report, a field change capture,
// the van sundries and pull list, the equipment with where it is (no prices) and the job's logins.
import { useState } from 'react';
import { Link } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, CheckCircle2, Clock, ExternalLink, MapPin, NotebookPen, Phone, Ticket } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
  const { data, isLoading } = useQuery<MyDay>({ queryKey: ['/api/lifecycle/my-day'] });
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="My day"
        description={data ? longDate(data.date) : 'Today’s job'}
        actions={['edit', 'manage'].includes(user?.access.parkingtickets ?? 'none')
          ? <Button variant="outline" asChild><Link href="/parking-tickets/new" data-testid="link-myday-parking-ticket"><Ticket /> Parking ticket</Link></Button>
          : undefined}
      />
      {isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : (
        <div className="space-y-6">
          {data.jobs.length === 0 && (
            <Card><CardContent className="py-8 text-center text-sm text-muted-foreground" data-testid="text-no-job-today">Nothing is scheduled for you today.</CardContent></Card>
          )}
          {data.jobs.map((j) => <DayJobCard key={j.id} j={j} />)}
          {data.upcoming.length > 0 && (
            <Card>
              <CardHeader className="pb-3"><CardTitle className="text-base">Coming up</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                {data.upcoming.map((u) => (
                  <Link key={u.id} href={`/projects/${u.id}`} className="flex items-center justify-between gap-2 hover:underline">
                    <span className="min-w-0 truncate">{u.customerName ? `${u.customerName} · ` : ''}{u.name}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{longDate(u.installStart)}</span>
                  </Link>
                ))}
              </CardContent>
            </Card>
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
    <section className="space-y-3" data-testid={`my-day-job-${j.id}`}>
      <Card>
        <CardContent className="space-y-3 py-4">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="font-heading text-lg font-semibold leading-tight" data-testid="text-day-job-name">{j.name}</h2>
              {j.customerName && <div className="text-sm text-muted-foreground">{j.customerName}</div>}
            </div>
            {j.assignedToMe && <Badge variant="secondary" className="shrink-0">Your job</Badge>}
          </div>
          {j.address && (
            <a href={j.mapsUrl ?? '#'} target="_blank" rel="noreferrer" className="flex items-start gap-2 text-sm text-primary hover:underline" data-testid="link-directions">
              <MapPin className="mt-0.5 size-4 shrink-0" /><span className="break-words">{j.address}</span>
            </a>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" asChild><Link href="/timeclock" data-testid="link-clock"><Clock /> Clock in/out</Link></Button>
            {j.reportSubmitted
              ? <Button variant="outline" onClick={() => setReporting((r) => !r)} data-testid="button-day-report"><CheckCircle2 className="text-green-600" /> Report filed</Button>
              : <Button onClick={() => setReporting((r) => !r)} data-testid="button-day-report"><NotebookPen /> Daily report</Button>}
            <Button variant="outline" onClick={() => setCapturing(true)} data-testid="button-day-change"><Camera /> Add-on / change</Button>
            {j.customerPhone
              ? <Button variant="outline" asChild><a href={`tel:${j.customerPhone}`}><Phone /> Call client</a></Button>
              : <Button variant="outline" asChild><Link href={`/projects/${j.id}`}><ExternalLink /> Open job</Link></Button>}
          </div>
          {j.customerPhone && <Link href={`/projects/${j.id}`} className="block text-xs text-primary hover:underline" data-testid="link-open-job">Open the job</Link>}
        </CardContent>
      </Card>
      {reporting && <DailyReportForm jobId={j.id} onDone={() => { setReporting(false); void refresh(); }} />}
      {capturing && <AddChangeDialog jobId={j.id} money={false} onClose={() => setCapturing(false)} />}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
          <CardTitle className="text-base">Equipment</CardTitle>
          <span className="text-xs text-muted-foreground" data-testid="text-day-equipment">{t.ready} of {t.lines} here</span>
        </CardHeader>
        <CardContent className="p-0"><ReadinessLines lines={j.readiness.lines} /></CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">Logins and Wi-Fi</CardTitle></CardHeader>
        <CardContent><LoginsList jobId={j.id} logins={j.logins} canReveal /></CardContent>
      </Card>
      <SundriesCard jobId={j.id} sundries={j.readiness.sundries} canTick onChange={refresh} onFail={fail} />
      {j.readiness.pullList.length > 0 && <PullList pull={j.readiness.pullList} />}
    </section>
  );
}
