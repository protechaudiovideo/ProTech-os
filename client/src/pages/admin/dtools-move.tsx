// Admin → Data move → D-Tools move-out (D-43, docs/features/dtools-move.md DTM-050..056): bring everything from
// D-Tools into ProTech OS (dry run first, then import; run again as often as needed), see what still needs Ben, and
// cut over when nothing is missing. D-Tools is only read; nothing is deleted there or here.
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleAlert, CircleDashed, CircleX, Loader2, Play, PlugZap, Power, RotateCcw, ScanSearch } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tag } from '../clean-kit';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { PageHeader } from '@/components/page-chrome';
import { useToast } from '@/hooks/use-toast';
import { ApiError, post } from '@/lib/api';
import { AdminNav } from './nav';
import { DataMoveTabs } from './datamove-tabs';

type Count = { read: number; created: number; updated: number; skipped: number; needsReview: number };
interface Report {
  totals: Record<string, number | null>; alreadyHere: Record<string, number>; fields: Record<string, string[]>; unknownFields: Record<string, string[]>; notes: string[]; errors: string[];
}
interface Run {
  id: number; mode: 'dry_run' | 'import'; status: 'running' | 'done' | 'failed'; step: string | null; stepLabel: string | null; counts: Record<string, Count>;
  report: Report | null; error: string | null; ticks: number; startedByName: string | null; startedAt: string; finishedAt: string | null; updatedAt: string;
}
interface ReviewItem { id: number; kind: string; dtoolsId: string; label: string; localId: string | null; note: string | null }
interface Overview {
  configured: boolean;
  cutover: { active: boolean; cutAt: string | null; cutByName: string | null; undoneAt: string | null; undoneByName: string | null };
  steps: Array<{ key: string; label: string }>;
  run: Run | null; lastImport: Run | null; lastDryRun: Run | null;
  totals: Record<string, Record<string, number>>;
  review: { items: ReviewItem[]; customersToPick: number };
}

const KEY = ['/api/admin/datamove/dtools'];
const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');
const when = (d: string | null) => (d ? new Date(d).toLocaleString() : '—');
const KIND_LABEL: Record<string, string> = { customer: 'Customer', product: 'Product', project: 'Job', equipment: 'Equipment list', opportunity: 'Opportunity', quote: 'Quote' };

export function DToolsMovePage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data } = useQuery<Overview>({ queryKey: KEY, refetchInterval: (q) => (q.state.data?.run?.status === 'running' ? 5000 : false) });
  const running = data?.run?.status === 'running';
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });

  // Previews do not run the every-minute job: while a run is going and this page is open, keep it moving (same
  // lease as the job, so the two never overlap).
  useEffect(() => {
    if (!running) return;
    let stopped = false;
    void (async () => {
      while (!stopped) {
        try {
          const r = await post<{ message: string; run: Run | null }>('/api/admin/datamove/dtools/tick');
          await qc.invalidateQueries({ queryKey: KEY });
          if (!r.run || r.run.status !== 'running') break;
          if (/Another call/.test(r.message)) await new Promise((res) => setTimeout(res, 5_000));
        } catch {
          await new Promise((res) => setTimeout(res, 10_000));
        }
      }
    })();
    return () => {
      stopped = true;
    };
  }, [running, qc]);

  const start = useMutation({
    mutationFn: (mode: 'dry_run' | 'import') => post<{ run: Run; message: string }>('/api/admin/datamove/dtools/start', { mode }),
    onSuccess: (r) => { toast({ title: r.run.mode === 'dry_run' ? 'Dry run finished' : 'Import started', description: r.run.mode === 'dry_run' ? 'Nothing was written.' : 'It keeps going while this page is open, and every minute on the server.' }); refresh(); },
    onError: (err) => toast({ title: 'Not started', description: errorText(err), variant: 'destructive' }),
  });
  const cut = useMutation({
    mutationFn: () => post<Overview>('/api/admin/datamove/dtools/cut-over', { confirm: 'CUT OVER' }),
    onSuccess: () => { toast({ title: 'D-Tools cut over', description: 'The D-Tools sync and the Projects auto-import are off. ProTech OS is the master.' }); refresh(); },
    onError: (err) => toast({ title: 'Not cut over', description: errorText(err), variant: 'destructive' }),
  });
  const undo = useMutation({
    mutationFn: () => post<Overview>('/api/admin/datamove/dtools/undo-cut-over'),
    onSuccess: () => { toast({ title: 'Cut over undone', description: 'The D-Tools sync and the Projects auto-import are back as they were.' }); refresh(); },
    onError: (err) => toast({ title: 'Not undone', description: errorText(err), variant: 'destructive' }),
  });

  const blocked = !data?.configured || !!data?.cutover.active || running || start.isPending;
  return (
    <>
      <AdminNav />
      <div className="mx-auto max-w-6xl">
        <DataMoveTabs />
        <PageHeader
          title="D-Tools move-out"
          description="Brings everything useful from D-Tools into ProTech OS so D-Tools can be dropped. D-Tools is only read, nothing is deleted, and running it again updates instead of duplicating."
          actions={(
            <>
              <Button variant="outline" size="sm" disabled={blocked} onClick={() => start.mutate('dry_run')} data-testid="button-dtools-dry-run">
                <ScanSearch /> Dry run
              </Button>
              <Button size="sm" disabled={blocked} onClick={() => start.mutate('import')} data-testid="button-dtools-import">
                {start.isPending ? <Loader2 className="animate-spin" /> : <Play />} Import now
              </Button>
            </>
          )}
        />
        {data && (
          <div className="space-y-4">
            <ConnectionCard data={data} />
            <RunCard data={data} />
            {data.lastDryRun?.report && <DryRunCard run={data.lastDryRun} />}
            <ReviewCard data={data} />
            <CutOverCard data={data} cut={() => cut.mutate()} undo={() => undo.mutate()} busy={cut.isPending || undo.isPending} />
          </div>
        )}
      </div>
    </>
  );
}

function ConnectionCard({ data }: { data: Overview }) {
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
      <div className="px-4 py-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm" data-testid="text-dtools-connection">
        {data.configured ? (
          <span className="flex items-center gap-2"><PlugZap className="size-4 shrink-0 text-primary" /> D-Tools keys are set on this server.</span>
        ) : (
          <span className="flex items-center gap-2"><CircleAlert className="size-4 shrink-0" /> D-Tools is not set up on this server (the preview has the keys). Runs start there.</span>
        )}
        {data.cutover.active && (
          <Tag data-testid="badge-cut-over">Cut over {when(data.cutover.cutAt)}</Tag>
        )}
      </div>
    </section>
  );
}

function RunStatus({ run }: { run: Run }) {
  if (run.status === 'running') return <Tag><Loader2 className="size-3 animate-spin" /> {run.stepLabel ? `Working on ${run.stepLabel.toLowerCase()}` : 'Working'}</Tag>;
  if (run.status === 'failed') return <Tag tone="bad">Stopped</Tag>;
  return <Tag>Done</Tag>;
}

function CountLine({ c }: { c: Count | undefined }) {
  if (!c) return <span className="text-muted-foreground">Not yet</span>;
  const parts: Array<[number, string, string?]> = [
    [c.read, 'read'], [c.created, 'new'], [c.updated, 'updated'], [c.skipped, 'unchanged or skipped'], [c.needsReview, 'need you', 'text-amber-700 dark:text-amber-400'],
  ];
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-0.5">
      {parts.map(([n, label, cls]) => <span key={label} className={n && cls ? cls : undefined}><span className="font-medium tabular-nums">{n}</span> {label}</span>)}
    </span>
  );
}

function RunCard({ data }: { data: Overview }) {
  const run = data.lastImport;
  const currentIndex = run?.step ? data.steps.findIndex((s) => s.key === run.step) : -1;
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid="card-dtools-import">
      <div className="px-4 pb-2 pt-3">
        <h2 className="text-[15px] font-semibold leading-5">Import</h2>
        <p className="mt-0.5 text-[13px] text-muted-foreground">
          Customers, the product catalog, jobs and their equipment lists, opportunities and quotes. Imported quotes are read-only history in Proposals; use Revise there to make a new version.
          Equipment lists come in marked “Imported from D-Tools — not reconciled”: nothing is ordered for them, and finished jobs stay history.
        </p>
      </div>
      <div className="px-4 pb-3 space-y-3 text-sm">
        {!run ? (
          <p className="text-muted-foreground" data-testid="text-no-import">Nothing imported yet. Start with a dry run: it reads a little of everything and shows what D-Tools really sends.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground" data-testid="text-import-run">
              <RunStatus run={run} />
              <span>Started {when(run.startedAt)}{run.startedByName ? ` by ${run.startedByName}` : ''}</span>
              {run.finishedAt && <span>Finished {when(run.finishedAt)}</span>}
            </div>
            {run.error && <p className="flex gap-2 text-destructive" data-testid="text-import-error"><CircleX className="mt-0.5 size-4 shrink-0" /> {run.error}</p>}
            <ul className="divide-y divide-line rounded-lg border border-line" data-testid="list-import-steps">
              {data.steps.map((s, i) => {
                const done = run.status === 'done' || (run.status === 'running' && i < currentIndex) || (run.status === 'failed' && currentIndex >= 0 && i < currentIndex);
                const now = run.status === 'running' && i === currentIndex;
                return (
                  <li key={s.key} className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-center sm:justify-between" data-testid={`row-step-${s.key}`}>
                    <span className="flex items-center gap-2 font-medium">
                      {done ? <CheckCircle2 className="size-4 text-primary" /> : now ? <Loader2 className="size-4 animate-spin" /> : <CircleDashed className="size-4 text-muted-foreground" />}
                      {s.label}
                    </span>
                    <span className="text-xs text-muted-foreground sm:text-sm" data-testid={`text-counts-${s.key}`}><CountLine c={run.counts[s.key]} /></span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}

const TOTAL_LABELS: Record<string, string> = { customers: 'Customers', products: 'Products', projects: 'Jobs', equipment: 'Equipment lists', opportunities: 'Opportunities', quotes: 'Quotes', changeOrders: 'Change orders (sample)' };

function DryRunCard({ run }: { run: Run }) {
  const r = run.report!;
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid="card-dtools-dry-run">
      <div className="px-4 pb-2 pt-3">
        <h2 className="text-[15px] font-semibold leading-5">Dry run</h2>
        <p className="mt-0.5 text-[13px] text-muted-foreground">{when(run.finishedAt ?? run.startedAt)}{run.startedByName ? ` by ${run.startedByName}` : ''}. Read only; nothing was written.</p>
      </div>
      <div className="px-4 pb-3 space-y-3 text-sm">
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {Object.keys(TOTAL_LABELS).filter((k) => k in r.totals || k in r.alreadyHere).map((k) => (
            <div key={k} className="rounded-lg bg-surface-sunk/60 p-2" data-testid={`text-dry-${k}`}>
              <dt className="text-xs text-muted-foreground">{TOTAL_LABELS[k]}</dt>
              <dd><span className="text-lg font-semibold tabular-nums">{r.totals[k] ?? '—'}</span> <span className="text-xs text-muted-foreground">in D-Tools</span></dd>
              {k in r.alreadyHere && <dd className="text-xs text-muted-foreground">{r.alreadyHere[k]} here already</dd>}
            </div>
          ))}
        </dl>
        {r.notes.length > 0 && <ul className="list-disc space-y-1 pl-5" data-testid="list-dry-notes">{r.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
        {r.errors.length > 0 && <ul className="space-y-1 text-destructive">{r.errors.map((e) => <li key={e} className="flex gap-2"><CircleX className="mt-0.5 size-4 shrink-0" /> {e}</li>)}</ul>}
        {Object.keys(r.unknownFields).length > 0 && (
          <p className="text-muted-foreground" data-testid="text-dry-unknown">
            New fields D-Tools sent (kept in the raw copy): {Object.entries(r.unknownFields).map(([k, v]) => `${k}: ${v.join(', ')}`).join('; ')}.
          </p>
        )}
        <details className="text-muted-foreground">
          <summary className="cursor-pointer">Field names D-Tools sent</summary>
          <ul className="mt-1 space-y-1 break-words">{Object.entries(r.fields).map(([k, v]) => <li key={k}><span className="font-medium text-foreground">{k}</span>: {v.join(', ')}</li>)}</ul>
        </details>
      </div>
    </section>
  );
}

function ReviewCard({ data }: { data: Overview }) {
  const items = data.review.items;
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid="card-dtools-review">
      <div className="px-4 pb-2 pt-3">
        <h2 className="text-[15px] font-semibold leading-5">Needs you</h2>
        <p className="mt-0.5 text-[13px] text-muted-foreground">Things the import could not settle by itself. Fix them, then run the import again.</p>
      </div>
      <div className="px-4 pb-3 space-y-3 text-sm">
        {data.review.customersToPick > 0 && (
          <p className="flex flex-wrap items-center gap-2" data-testid="text-customers-to-pick">
            <CircleAlert className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            {data.review.customersToPick} D-Tools client{data.review.customersToPick === 1 ? '' : 's'} did not match a customer.
            <Link href="/crm/d-tools" className="text-primary underline">Pick the customer in Customers → D-Tools and review</Link>
          </p>
        )}
        {items.length === 0 && data.review.customersToPick === 0 ? (
          <p className="text-muted-foreground" data-testid="text-review-empty">Nothing waiting.</p>
        ) : (
          <ul className="divide-y divide-line rounded-lg border border-line" data-testid="list-review">
            {items.slice(0, 100).map((i) => (
              <li key={i.id} className="flex flex-col gap-1 px-3 py-2" data-testid={`row-review-${i.kind}-${i.dtoolsId}`}>
                <span className="flex flex-wrap items-center gap-2">
                  <Tag>{KIND_LABEL[i.kind] ?? i.kind}</Tag>
                  {i.kind === 'quote' && i.localId ? (
                    <Link href={`/proposals/quotes/${i.localId}`} className="font-medium text-primary hover:underline">{i.label}</Link>
                  ) : (
                    <span className="font-medium">{i.label}</span>
                  )}
                </span>
                {i.note && <span className="text-muted-foreground">{i.note}</span>}
              </li>
            ))}
          </ul>
        )}
        {items.length > 100 && <p className="text-xs text-muted-foreground">And {items.length - 100} more.</p>}
      </div>
    </section>
  );
}

function CutOverCard({ data, cut, undo, busy }: { data: Overview; cut: () => void; undo: () => void; busy: boolean }) {
  const [confirm, setConfirm] = useState<'cut' | 'undo' | null>(null);
  const c = data.cutover;
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid="card-dtools-cut-over">
      <div className="px-4 pb-2 pt-3">
        <h2 className="text-[15px] font-semibold leading-5">Cut over</h2>
        <p className="mt-0.5 text-[13px] text-muted-foreground">
          When nothing is missing, cut over: ProTech OS becomes the master and D-Tools has no part in anything new. The hourly D-Tools sync and the Projects
          auto-import switch off and this import stops. Nothing is deleted, here or in D-Tools, and you can undo it.
        </p>
      </div>
      <div className="px-4 pb-3 flex flex-wrap items-center gap-3 text-sm">
        {c.active ? (
          <>
            <span className="flex items-center gap-2" data-testid="text-cut-over"><Power className="size-4 shrink-0 text-primary" /> Cut over {when(c.cutAt)}{c.cutByName ? ` by ${c.cutByName}` : ''}.</span>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirm('undo')} data-testid="button-undo-cut-over"><RotateCcw /> Undo cut over</Button>
          </>
        ) : (
          <>
            {c.undoneAt && <span className="text-muted-foreground" data-testid="text-cut-over-undone">Last cut over undone {when(c.undoneAt)}{c.undoneByName ? ` by ${c.undoneByName}` : ''}.</span>}
            <Button variant="destructive" size="sm" disabled={busy || data.run?.status === 'running'} onClick={() => setConfirm('cut')} data-testid="button-cut-over"><Power /> Cut over</Button>
          </>
        )}
      </div>
      <AlertDialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === 'undo' ? 'Undo the cut over?' : 'Cut over from D-Tools?'}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === 'undo'
                ? 'The hourly D-Tools sync and the Projects auto-import go back to how they were, and the import can run again.'
                : 'The hourly D-Tools sync and the Projects auto-import switch off, and this import stops. Everything already brought over stays. You can undo this.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-cut-over">Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (confirm === 'undo') undo(); else cut(); setConfirm(null); }} data-testid="button-confirm-cut-over">
              {confirm === 'undo' ? 'Undo cut over' : 'Cut over'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
