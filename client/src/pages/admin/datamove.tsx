import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
// Admin → Data move (Phase 6, docs/phase-6-plan.md): copy each Replit app's production data into
// ProTech OS. Sources are only read. The worker copies in the background (every minute, ~4 minutes at
// a time) and this page shows progress, the checks and who or what could not be matched.
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { Tag } from '../clean-kit';
import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleAlert, CircleX, Download, Play, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { ApiError, post } from '@/lib/api';
import { PageHeader } from '../main';
import { DataMoveFiles } from './datamove-files';
import { AdminNav } from './nav';

type CheckStatus = 'pass' | 'warn' | 'fail';
interface Step { key: string; label: string; status: string; rowsRead: number; rowsWritten: number; rowsReplaced: number; rowsSkipped: number; skipped: Record<string, number>; error: string | null }
interface Check { id: number; step: string | null; kind: string; status: CheckStatus; message: string }
interface Unmatched { id: number; kind: 'person' | 'customer'; key: string; label: string; rows: number; details: { what?: Record<string, number> } }
interface Run {
  id: number; app: string; kind: string; status: string; environment: string; error: string | null; ticks: number; startedBy: string | null;
  createdAt: string; startedAt: string | null; finishedAt: string | null; updatedAt: string; steps: Step[]; checks: Check[]; unmatched: Unmatched[];
}
interface App { key: string; label: string; envVar: string; configured: boolean; steps: Array<{ key: string; label: string }>; notCopied: Record<string, string>; latestRun: Run | null }
interface Overview { environment: string; kind: 'rehearsal' | 'final'; blocked: string | null; apps: App[] }

const ACTIVE = ['queued', 'running'];
const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');
const when = (d: string | null) => (d ? new Date(d).toLocaleString() : '—');

export function DataMovePage() {
  const { data } = useQuery<Overview>({
    queryKey: ['/api/admin/datamove'],
    refetchInterval: (q) => (q.state.data?.apps.some((a) => a.latestRun && ACTIVE.includes(a.latestRun.status)) ? 5000 : false),
  });
  const qc = useQueryClient();
  const active = Boolean(data?.apps.some((a) => a.latestRun && ACTIVE.includes(a.latestRun.status)));
  // Previews don't run scheduled jobs: while a copy is active and this page is open, keep it moving, one short step
  // at a time (the server's lease means this never overlaps the every-minute job in production).
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    void (async () => {
      while (!stopped) {
        try {
          const { message } = await post<{ message: string }>('/api/admin/datamove/tick');
          await qc.invalidateQueries({ queryKey: ['/api/admin/datamove'] });
          if (message === 'No data move is running.' || message.startsWith('Refused')) break;
        } catch {
          await new Promise((r) => setTimeout(r, 10_000));
        }
      }
    })();
    return () => {
      stopped = true;
    };
  }, [active, qc]);
  const what = data?.kind === 'final' ? 'final copy' : 'rehearsal';
  return (
    <>
    <AdminNav />
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Data move"
        description="Copies each Replit app's production data into ProTech OS. The apps' databases are only read; nothing on Replit changes. Running it again updates what was copied, it never duplicates."
      />
      {data && (
        <Card density="compact" className="mb-4">
          <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2 px-4 py-3 text-sm [&>svg]:mt-0.5" data-testid="text-datamove-environment">
            {data.blocked ? (
              <><CircleX className="size-4 shrink-0 text-destructive" /><span>{data.blocked}</span></>
            ) : data.kind === 'final' ? (
              <><CircleAlert className="size-4 shrink-0 text-amber-600 dark:text-amber-400" /><span>Production: this is the <strong>final copy</strong> into the live database.</span></>
            ) : (
              <><CheckCircle2 className="size-4 shrink-0 text-primary" /><span>{data.environment === 'preview' ? 'Preview' : 'This server'}: a <strong>rehearsal</strong> copies into this deployment’s own database, separate from production.</span></>
            )}
          </div>
        </Card>
      )}
      <LayoutStack space="section">
        {data?.apps.some(a => !a.configured) && <p className="rounded-lg bg-warn-soft p-3 text-sm">
          Connections needed · {data.apps.filter(a => !a.configured).map(a => a.label).join(', ')}
        </p>}
        {data?.apps.map((a) => <DataMoveRun key={a.key} app={a} blocked={!!data.blocked} what={what} />)}
      </LayoutStack>
      <DataMoveFiles />
    </div>
    </>
  );
}

function DataMoveRun({ app, blocked, what }: { app: App; blocked: boolean; what: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const run = app.latestRun;
  const active = !!run && ACTIVE.includes(run.status);
  const refresh = () => qc.invalidateQueries({ queryKey: ['/api/admin/datamove'] });
  const start = useMutation({
    mutationFn: () => post<Run>(`/api/admin/datamove/apps/${app.key}/start`),
    onSuccess: () => { toast({ title: `${app.label}: ${what} queued`, description: 'The worker picks it up within a minute.' }); refresh(); },
    onError: (err) => toast({ title: 'Not started', description: errorText(err), variant: 'destructive' }),
  });
  const resume = useMutation({
    mutationFn: () => post<Run>(`/api/admin/datamove/runs/${run!.id}/resume`),
    onSuccess: () => { toast({ title: `${app.label}: resuming`, description: 'It carries on where it stopped.' }); refresh(); },
    onError: (err) => toast({ title: 'Not resumed', description: errorText(err), variant: 'destructive' }),
  });
  const people = run?.unmatched.filter((u) => u.kind === 'person') ?? [];
  const customers = run?.unmatched.filter((u) => u.kind === 'customer') ?? [];
  return (
    <Card density="compact" data-testid={`card-datamove-${app.key}`}>
      <CardHeader>
        <LayoutRow space="group" className="items-start justify-between">
          <div>
            <h2 className="text-[15px] font-semibold leading-5">{app.label}</h2>
            <details className="mt-1 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
              <DisclosureSummary className="py-1">{app.configured ? 'Source configured' : 'Connection required'}</DisclosureSummary>
              {app.configured ? (
                <span className="inline-flex items-center gap-1.5" data-testid={`text-configured-${app.key}`}><CheckCircle2 className="size-3.5 text-primary" /> <code className="text-xs">{app.envVar}</code> is set.</span>
              ) : (
                <span className="inline-flex items-center gap-1.5" data-testid={`text-configured-${app.key}`}><CircleAlert className="size-3.5" /> Not set up: <code className="text-xs">{app.envVar}</code> needs adding in Vercel.</span>
              )}
            </details>
          </div>
          <LayoutRow>
            {run?.status === 'failed' && (
              <Button variant="outline" size="sm" disabled={blocked || resume.isPending} onClick={() => resume.mutate()} data-testid={`button-resume-${app.key}`}>
                <RotateCcw /> Resume {what}
              </Button>
            )}
            <Button size="sm" disabled={blocked || !app.configured || active || start.isPending} onClick={() => start.mutate()} data-testid={`button-start-${app.key}`}>
              <Play /> {run ? `Start a new ${what}` : `Start ${what}`}
            </Button>
          </LayoutRow>
        </LayoutRow>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {!run ? (
          <p className="text-muted-foreground" data-testid={`text-no-run-${app.key}`}>Not copied yet. Copies {app.steps.map((s) => s.label.toLowerCase()).join(', ')}.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
              <span>Run {run.id}</span>
              <RunStatus status={run.status} />
              <span className="capitalize">{run.kind}</span>
              <span>Started {when(run.startedAt ?? run.createdAt)}{run.startedBy ? ` by ${run.startedBy}` : ''}</span>
              {run.finishedAt && <span>Finished {when(run.finishedAt)}</span>}
            </div>
            {run.status === 'queued' && <p className="text-muted-foreground">Waiting for the worker (it runs every minute).</p>}
            {run.error && <p className="flex gap-2 text-destructive" data-testid={`text-run-error-${app.key}`}><CircleX className="mt-0.5 size-4 shrink-0" /> {run.error}</p>}
            <div className="overflow-x-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow><TableHead>Step</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Read</TableHead><TableHead className="text-right">Copied</TableHead><TableHead className="text-right">Skipped</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {run.steps.map((s) => (
                    <TableRow key={s.key} data-testid={`row-step-${app.key}-${s.key}`}>
                      <TableCell>{s.label}{s.rowsReplaced > 0 && <div className="text-xs text-muted-foreground">{s.rowsReplaced} seeded rows replaced with production’s</div>}</TableCell>
                      <TableCell><RunStatus status={s.status} /></TableCell>
                      <TableCell className="text-right tabular-nums">{s.rowsRead}</TableCell>
                      <TableCell className="text-right tabular-nums">{s.rowsWritten}</TableCell>
                      <TableCell className="text-right tabular-nums" title={Object.entries(s.skipped).map(([w, n]) => `${w}: ${n}`).join('\n')}>{s.rowsSkipped}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {run.checks.length > 0 && (
              <div>
                <h3 className="mb-2 font-medium">Checks</h3>
                <ul className="space-y-1.5" data-testid={`list-checks-${app.key}`}>
                  {run.checks.map((c) => (
                    <li key={c.id} className="flex gap-2">
                      <CheckBadge status={c.status} />
                      <span><span className="text-muted-foreground">{c.step ? `${run.steps.find((s) => s.key === c.step)?.label ?? c.step} · ` : ''}{KIND[c.kind] ?? c.kind}:</span> {c.message}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {(people.length > 0 || customers.length > 0) && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <UnmatchedList title="People not matched" hint="No ProTech OS user has this email. Add the person in Admin → Users (or tell the build which user it is), then run again." rows={people} csv={`/api/admin/datamove/runs/${run.id}/unmatched.csv?kind=person`} testid={`unmatched-people-${app.key}`} />
                <UnmatchedList title="Customers not matched" hint="No single customer matches. Their rows are listed for review." rows={customers} csv={`/api/admin/datamove/runs/${run.id}/unmatched.csv?kind=customer`} testid={`unmatched-customers-${app.key}`} />
              </div>
            )}
          </>
        )}
        {Object.keys(app.notCopied).length > 0 && (
          <details className="text-muted-foreground">
            <DisclosureSummary className="py-0">Not copied on purpose</DisclosureSummary>
            <ul className="mt-1 list-disc pl-5">{Object.entries(app.notCopied).map(([t, why]) => <li key={t}><code className="text-xs">{t}</code>: {why}</li>)}</ul>
          </details>
        )}
      </CardContent>
    </Card>
  );
}

const KIND: Record<string, string> = { tables: 'Tables', columns: 'Columns', count: 'Rows', extra: 'Extra rows', money: 'Money', sample: 'Sample records', conflicts: 'Not copied', unmatched: 'Matching' };

function RunStatus({ status }: { status: string }) {
  const label: Record<string, string> = { queued: 'Queued', running: 'Copying', pending: 'Waiting', done: 'Done', failed: 'Stopped' };
  return <Tag tone={status === 'failed' ? 'bad' : status === 'done' ? 'good' : 'muted'}>{label[status] ?? status}</Tag>;
}

function CheckBadge({ status }: { status: CheckStatus }) {
  if (status === 'pass') return <CheckCircle2 aria-label="pass" className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />;
  if (status === 'warn') return <CircleAlert aria-label="warning" className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />;
  return <CircleX aria-label="fail" className="mt-0.5 size-4 shrink-0 text-destructive" />;
}

function UnmatchedList({ title, hint, rows, csv, testid }: { title: string; hint: string; rows: Unmatched[]; csv: string; testid: string }) {
  if (!rows.length) return <div />;
  return (
    <div data-testid={testid}>
      <LayoutRow wrap={false} className="mb-1 justify-between">
        <h3 className="font-medium">{title} ({rows.length})</h3>
        <Button asChild variant="outline" size="sm"><a href={csv} download data-testid={`${testid}-csv`}><Download /> CSV</a></Button>
      </LayoutRow>
      <p className="mb-2 text-xs text-muted-foreground">{hint}</p>
      <ul className="divide-y divide-line rounded-lg border border-line">
        {rows.slice(0, 20).map((u) => (
          <li key={u.id} className="flex items-center justify-between gap-3 px-3 py-1.5">
            <span className="min-w-0"><span className="block truncate">{u.label}</span><span className="block truncate text-xs text-muted-foreground">{u.key}</span></span>
            <span className="shrink-0 text-xs text-muted-foreground">{Object.entries(u.details.what ?? {}).map(([w, n]) => `${n} ${w}`).join(', ') || `${u.rows} rows`}</span>
          </li>
        ))}
      </ul>
      {rows.length > 20 && <p className="mt-1 text-xs text-muted-foreground">And {rows.length - 20} more in the CSV.</p>}
    </div>
  );
}
