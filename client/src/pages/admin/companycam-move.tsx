// Admin → Data move → CompanyCam (docs/features/companycam-move.md CCM-050..CCM-056): move every CompanyCam photo into
// ProTech OS. Dry run first (counts, size, how projects match customers), settle the review list, then Import; the
// page keeps a running import moving while it is open and the server's every-minute job does the rest. CompanyCam is
// only read; nothing is deleted there or here.
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2, CircleAlert, CircleDashed, CircleX, ListChecks, Loader2, Play, PlugZap, ScanSearch, Search, Square, UserPlus, Users,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tag } from '../clean-kit';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { PageHeader } from '@/components/page-chrome';
import { useToast } from '@/hooks/use-toast';
import { ApiError, get, post } from '@/lib/api';
import { AdminNav } from './nav';
import { DataMoveTabs } from './datamove-tabs';
import { ArchiveFolders } from './archive-folders';

type Counts = Partial<Record<'projectsListed' | 'projectsMatched' | 'projectsReview' | 'projectsDone' | 'photosListed' | 'copied' | 'alreadyHere' | 'skipped' | 'failed' | 'retried' | 'bytes' | 'apiCalls' | 'downloads' | 'rateLimited' | 'md5Mismatch' | 'activeMs' | 'verifiedProjects' | 'verifyMissing', number>>;
interface Report {
  company: string | null; projects: number; archivedProjects: number; photos: number; users: number; tags: number | null;
  sampledPhotos: number; averageBytes: number | null; estimatedBytes: number | null;
  match: { matched: number; needsReview: number; resolved: number; skipped: number }; notes: string[]; errors: string[];
}
interface Run {
  id: number; mode: 'dry_run' | 'import' | 'verify'; status: 'running' | 'done' | 'failed' | 'stopped'; phase: string | null; phaseLabel: string | null;
  phases: Array<{ key: string; label: string }>; options: { concurrency: number; comments: boolean }; counts: Counts; report: Report | null;
  error: string | null; ticks: number; startedByName: string | null; startedAt: string; finishedAt: string | null; updatedAt: string; waitingUntil: string | null;
}
interface Overview {
  archive?: { verified: number; projects: number; checkedAt: string };
  connection: { connected: boolean; companyName: string | null; source: string | null };
  run: Run | null; lastImport: Run | null; lastDryRun: Run | null; lastVerify: Run | null;
  photos: { copied: number; skipped: number; failed: number; pending: number; withWarnings?: number; bytes: number };
  projects: { total: number; matched: number; resolved: number; needsReview: number; skipped: number; done: number; verified: number; mismatched: number; importable: number; expectedPhotos: number | null };
  progress: { photosPerMinute: number | null; photosLeft: number | null; etaMinutes: number | null };
  maxAttempts: number;
}
interface ProjectRow {
  id: number; ccId: string; name: string; address: Record<string, string | null> | null; contact: { name?: string | null; email?: string | null; phone?: string | null } | null;
  archived: boolean; decision: string; method: string | null; note: string | null; customerId: string | null; customerName: string | null; jobId: string | null; jobName: string | null;
  candidates: Array<{ customerId: string; jobId?: string | null; name: string | null }>; ccPhotoCount: number | null; importState: string; copied: number; failed: number;
  verifyState: string | null; verifiedCcCount: number | null; verifiedLocalCount: number | null; resolvedByName: string | null;
}
interface ProjectList { items: ProjectRow[]; total: number; page: number; pageSize: number }
interface PickCustomer { id: string; name: string; address: string | null; jobs: Array<{ id: string; name: string; status: string }> }

const BASE = '/api/admin/datamove/companycam';
const KEY = [BASE];
const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');
const when = (d: string | null) => (d ? new Date(d).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const n = (v: number | null | undefined) => (v ?? 0).toLocaleString();
export function bytes(b: number | null | undefined): string {
  if (!b) return '0 MB';
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(0.1, b / 1024 ** 2).toFixed(1)} MB`;
}
const duration = (m: number | null) => (m === null ? '—' : m < 60 ? `about ${m} min` : `about ${Math.floor(m / 60)} h ${m % 60} min`);
const addressLine = (a: ProjectRow['address']) => (a ? [a.street_address_1, a.city, a.state, a.postal_code].filter(Boolean).join(', ') : '');
const METHOD: Record<string, string> = { address: 'by address', job_name: 'by job name', name: 'by name', contact: 'by contact', picked: 'picked by you', new_customer: 'its own customer' };

export function CompanyCamMovePage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data } = useQuery<Overview>({ queryKey: KEY, refetchInterval: (q) => (q.state.data?.run?.status === 'running' ? 4000 : false) });
  const [concurrency, setConcurrency] = useState(6);
  const [archiveUnmatched, setArchiveUnmatched] = useState(false);
  const [comments, setComments] = useState(true);
  const running = data?.run?.status === 'running';
  const refresh = () => qc.invalidateQueries({ queryKey: KEY, refetchType: 'all' }).then(() => qc.invalidateQueries({ queryKey: [`${BASE}/projects`] }));

  // Previews have no scheduled jobs: while a run is going and this page is open, keep it moving (same lease as the
  // every-minute job, so the two never overlap).
  useEffect(() => {
    if (!running) return;
    let stopped = false;
    void (async () => {
      while (!stopped) {
        try {
          const r = await post<{ message: string; run: Run | null }>(`${BASE}/tick`);
          await qc.invalidateQueries({ queryKey: KEY });
          if (!r.run || r.run.status !== 'running') {
            void qc.invalidateQueries({ queryKey: [`${BASE}/projects`] });
            break;
          }
          if (/Another call|slow down|Waiting/.test(r.message)) await new Promise((res) => setTimeout(res, 10_000));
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
    mutationFn: (mode: Run['mode']) => post<{ run: Run; message: string }>(`${BASE}/start`, { mode, concurrency, comments, archiveUnmatched: mode === 'import' && archiveUnmatched }),
    onSuccess: (r) => {
      if (r.run.mode === 'import') setArchiveUnmatched(false);
      toast({ title: r.run.mode === 'dry_run' ? 'Dry run started' : r.run.mode === 'verify' ? 'Check started' : 'Import started', description: 'Keep this page open while the transfer runs.' });
      void refresh();
    },
    onError: (err) => toast({ title: 'Not started', description: errorText(err), variant: 'destructive' }),
  });
  const stop = useMutation({
    mutationFn: () => post<Overview>(`${BASE}/stop`),
    onSuccess: () => { toast({ title: 'Stopped', description: 'Import again carries on where it stopped.' }); void refresh(); },
  });

  if (data?.archive) {
    const { verified, projects, checkedAt } = data.archive;
    return (
      <>
        <AdminNav />
        <div className="mx-auto max-w-6xl">
          <DataMoveTabs />
          <PageHeader title="Photo archive" description="The transfer is complete. The original service is disconnected." />
          <section className="space-y-3 rounded-xl bg-surface p-4 ring-1 ring-line/70" data-testid="photo-archive-receipt">
            <h2 className="font-semibold">{n(verified)} originals matched across {n(projects)} projects</h2>
            <p className="text-sm text-muted-foreground">Verified {when(checkedAt)}. This check covers the original photo files only.</p>
            {!!data.photos.withWarnings && <p className="text-sm text-muted-foreground">
              {n(data.photos.withWarnings)} with a warning about another version, a comment or a tag.
            </p>}
            <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm font-medium text-primary">
              <Link href="/photos">Open Photos</Link>
              <Link href="/photos/none">Review unassigned photos</Link>
            </div>
          </section>
          <ArchiveFolders />
        </div>
      </>
    );
  }
  const blocked = !data?.connection.connected || running || start.isPending;
  return (
    <>
      <AdminNav />
      <div className="mx-auto max-w-6xl">
        <DataMoveTabs />
        <PageHeader
          title={data ? "CompanyCam photo move" : "Photo archive"}
          description={data ? "Copy missing photos into Photos. CompanyCam stays read-only. Check the originals before disconnecting." : undefined}
          actions={(data?.connection.connected || running) && (
            <>
              {running ? (
                <Button variant="outline" size="sm" onClick={() => stop.mutate()} disabled={stop.isPending} data-testid="button-companycam-stop"><Square /> Stop</Button>
              ) : null}
              <Button variant="outline" size="sm" disabled={blocked} onClick={() => start.mutate('dry_run')} data-testid="button-companycam-dry-run"><ScanSearch /> Dry run</Button>
              <Button size="sm" disabled={blocked} onClick={() => start.mutate('import')} data-testid="button-companycam-import">
                {start.isPending ? <Loader2 className="animate-spin" /> : <Play />} Import
              </Button>
            </>
          )}
        />
        {data && (
          <div className="space-y-4">
            <ConnectionCard data={data} concurrency={concurrency} setConcurrency={setConcurrency} comments={comments} setComments={setComments} />
            {data.connection.connected && !running && (
              <div className="flex items-start gap-3 px-2">
                <Switch id="cc-archive" checked={archiveUnmatched} onCheckedChange={setArchiveUnmatched} disabled={start.isPending} />
                <div>
                  <Label htmlFor="cc-archive">Include unassigned projects in the next import</Label>
                  <p className="text-xs text-muted-foreground">Save new and unmatched projects in All Photos without assigning a client or job. Includes archived projects. Skipped projects stay skipped.</p>
                </div>
              </div>
            )}
            {(data.connection.connected || running || data.projects.total > 0) && <ProgressCard data={data} onVerify={() => start.mutate('verify')} verifyBlocked={blocked} />}
            {data.photos.withWarnings != null && data.photos.copied > 0 && (
              <p className="px-2 text-sm text-muted-foreground" data-testid="photo-copy-warnings">
                {data.photos.withWarnings
                  ? `Check ${n(data.photos.withWarnings)} copied photos with missing versions, comments or tags before disconnecting.`
                  : 'No copy warnings recorded for extra versions, comments or tags.'}
              </p>
            )}
            <OriginalsCheck blocked={blocked} />
            {data.lastDryRun?.report && <DryRunCard run={data.lastDryRun} />}
            <ReviewCard count={data.projects.needsReview} onChanged={refresh} />
            <ProjectsCard total={data.projects.total} onChanged={refresh} />
            {data.photos.failed > 0 && <FailedCard count={data.photos.failed} maxAttempts={data.maxAttempts} />}
          </div>
        )}
      </div>
    </>
  );
}

type Check = {
  status: 'idle' | 'running' | 'verified' | 'failed'; checked: number; verified: number; failed: number;
  storedPhotos: number; error: string | null; updatedAt: string | null;
};
const checkPath = BASE + '/original-audit';
function OriginalsCheck({ blocked }: { blocked: boolean }) {
  const qc = useQueryClient();
  const { data, isError } = useQuery<Check>({ queryKey: [checkPath], refetchInterval: q => q.state.data?.status === 'running' ? 8000 : false });
  const checking = data?.status === 'running';
  const start = useMutation({
    mutationFn: () => post<Check>(checkPath, { action: 'start' }),
    onSuccess: value => qc.setQueryData([checkPath], value),
  });
  useEffect(() => {
    if (!checking || blocked) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function tick() {
      let pause = 5000;
      try {
        const value = await post<Check>(checkPath, { action: 'tick' });
        if (closed) return;
        qc.setQueryData([checkPath], value);
        if (value.status !== 'running') return;
        // Never overlap requests. Back off on provider cooldowns and transient errors.
        if (!value.error) pause = 500;
      } catch { /* The server retains the checkpoint. */ }
      if (!closed) timer = setTimeout(tick, pause);
    }
    void tick();
    return () => { closed = true; clearTimeout(timer); };
  }, [checking, blocked, qc]);
  return (
    <section className="rounded-2xl border bg-card p-4 space-y-2 text-sm">
      <h2 className="font-semibold">Check original files</h2>
      <p className="text-muted-foreground">Compare every available CompanyCam photo with its stored original. This reads both copies and may take several hours. Comments, markups and videos need separate review.</p>
      {data && data.status !== 'idle' && <p role="status">
        {data.status === 'verified' ? 'Originals matched' : checking ? 'Checking' : 'Incomplete. Keep CompanyCam connected.'}
        {' · '}{n(data.verified)} matched of {n(data.storedPhotos)} stored · {n(data.failed)} failed · {when(data.updatedAt)}
        {data.error && <span className="block">{data.error.replaceAll('_', ' ')}</span>}
      </p>}
      {(isError || start.isError) && <p role="alert">Couldn’t confirm the check. Refresh to see its status.</p>}
      <Button size="sm" variant="outline" disabled={blocked || !data || checking || start.isPending} onClick={() => start.mutate()} data-testid="check-originals">
        {checking ? 'Checking originals…' : 'Check originals'}
      </Button>
    </section>
  );
}

function ConnectionCard({ data, concurrency, setConcurrency, comments, setComments }: {
  data: Overview; concurrency: number; setConcurrency: (n: number) => void; comments: boolean; setComments: (b: boolean) => void;
}) {
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
      <div className="px-4 py-3 flex flex-col gap-3 text-sm md:flex-row md:items-center md:justify-between">
        <span className="flex items-start gap-2" data-testid="text-companycam-move-connection">
          {data.connection.connected
            ? <><PlugZap className="mt-0.5 size-4 shrink-0 text-primary" /> <span>Connected as <span className="font-medium">{data.connection.companyName ?? 'your CompanyCam company'}</span>.</span></>
            : <><CircleAlert className="mt-0.5 size-4 shrink-0" /> <span>CompanyCam is not connected. <Link href="/admin/integrations" className="text-primary underline">Paste a token on Integrations → CompanyCam</Link>.</span></>}
        </span>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex items-center gap-2">
            <Label htmlFor="cc-concurrency" className="text-muted-foreground">Downloads at once</Label>
            <Select value={String(concurrency)} onValueChange={(v) => setConcurrency(Number(v))}>
              <SelectTrigger id="cc-concurrency" className="w-20" data-testid="select-companycam-concurrency"><SelectValue /></SelectTrigger>
              <SelectContent>{[1, 2, 3, 4, 5, 6, 7, 8].map((i) => <SelectItem key={i} value={String(i)}>{i}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <Switch id="cc-comments" checked={comments} onCheckedChange={setComments} data-testid="switch-companycam-comments" />
            <Label htmlFor="cc-comments" className="text-muted-foreground">Photo comments (one more CompanyCam call per photo)</Label>
          </div>
        </div>
      </div>
    </section>
  );
}

function RunBadge({ run }: { run: Run }) {
  if (run.status === 'running') return <Tag><Loader2 className="size-3 animate-spin" /> {run.phaseLabel ?? 'Working'}</Tag>;
  if (run.status === 'failed') return <Tag tone="bad">Stopped by a problem</Tag>;
  if (run.status === 'stopped') return <Tag>Stopped</Tag>;
  return <Tag>Done</Tag>;
}

function Stat({ label, value, sub, testId, tone }: { label: string; value: string; sub?: string; testId: string; tone?: 'warn' }) {
  return (
    <div className="min-w-0 rounded-lg bg-surface-sunk/60 p-2" data-testid={testId}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-lg font-semibold tabular-nums ${tone === 'warn' ? 'text-amber-700 dark:text-amber-400' : ''}`}>{value}</div>
      {sub && <div className="truncate text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

function ProgressCard({ data, onVerify, verifyBlocked }: { data: Overview; onVerify: () => void; verifyBlocked: boolean }) {
  const run = data.run && data.run.mode !== 'dry_run' ? data.run : data.lastImport;
  const c = run?.counts ?? {};
  const p = data.projects;
  const currentIndex = run?.phase ? run.phases.findIndex((s) => s.key === run.phase) : -1;
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid="card-companycam-progress">
      <div className="px-4 pb-2 pt-3">
        <h2 className="text-[15px] font-semibold leading-5">Copy</h2>
        <p className="mt-0.5 text-[13px] text-muted-foreground">Each photo comes over once, in CompanyCam’s own sizes (original, web, thumbnail and any marked-up version), with its time, who took it, where, its tags, caption and comments.</p>
      </div>
      <div className="px-4 pb-3 space-y-3 text-sm">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          <Stat label="Projects done" value={`${n(p.done)} of ${n(p.importable)}`} sub={p.needsReview ? `${n(p.needsReview)} wait for you` : undefined} testId="stat-projects-done" />
          <Stat label="Photos copied" value={n(data.photos.copied)} sub={data.projects.expectedPhotos !== null ? `of ${n(data.projects.expectedPhotos)} in CompanyCam` : undefined} testId="stat-photos-copied" />
          <Stat label="Skipped" value={n(data.photos.skipped)} sub="deleted or duplicates" testId="stat-photos-skipped" />
          <Stat label="Failed" value={n(data.photos.failed)} sub={data.photos.failed ? 'tried again later' : undefined} testId="stat-photos-failed" tone={data.photos.failed ? 'warn' : undefined} />
          <Stat label="Stored" value={bytes(data.photos.bytes)} testId="stat-bytes" />
          <Stat
            label="Speed" value={data.progress.photosPerMinute !== null ? `${data.progress.photosPerMinute}/min` : '—'}
            sub={data.progress.etaMinutes !== null && data.progress.photosLeft ? `${duration(data.progress.etaMinutes)} left` : undefined} testId="stat-rate"
          />
        </div>
        {!run ? (
          <p className="text-muted-foreground" data-testid="text-no-import">Nothing copied yet. Start with a dry run: it counts everything and matches projects to customers without copying.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground" data-testid="text-companycam-run">
              <RunBadge run={run} />
              <span>{run.mode === 'verify' ? 'Check' : 'Import'} started {when(run.startedAt)}{run.startedByName ? ` by ${run.startedByName}` : ''}</span>
              {run.finishedAt && <span>Finished {when(run.finishedAt)}</span>}
              <span>{run.options.concurrency} at once{run.options.comments ? ', with comments' : ''}</span>
            </div>
            {run.waitingUntil && run.status === 'running' && <p className="text-muted-foreground" data-testid="text-companycam-waiting">Waiting until {when(run.waitingUntil)} to try failed photos again.</p>}
            {run.error && <p className={`flex gap-2 ${run.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`} data-testid="text-companycam-error"><CircleX className="mt-0.5 size-4 shrink-0" /> {run.error}</p>}
            <ul className="divide-y divide-line rounded-lg border border-line" data-testid="list-companycam-phases">
              {run.phases.map((s, i) => {
                const done = run.status === 'done' || (currentIndex >= 0 && i < currentIndex);
                const now = run.status === 'running' && i === currentIndex;
                return (
                  <li key={s.key} className="flex items-center gap-2 px-3 py-2" data-testid={`row-phase-${s.key}`}>
                    {done ? <CheckCircle2 className="size-4 shrink-0 text-primary" /> : now ? <Loader2 className="size-4 shrink-0 animate-spin" /> : <CircleDashed className="size-4 shrink-0 text-muted-foreground" />}
                    <span className="font-medium">{s.label}</span>
                  </li>
                );
              })}
            </ul>
            <p className="text-xs text-muted-foreground" data-testid="text-companycam-run-counts">
              This run: {n(c.copied)} copied, {n(c.alreadyHere)} already here, {n(c.skipped)} skipped, {n(c.failed)} failed{c.retried ? `, ${n(c.retried)} tried again` : ''};
              {' '}{n(c.apiCalls)} CompanyCam calls, {n(c.downloads)} image downloads{c.rateLimited ? `, asked to slow down ${n(c.rateLimited)}×` : ''}{c.md5Mismatch ? `; ${n(c.md5Mismatch)} file(s) differ from CompanyCam’s checksum` : ''}.
            </p>
          </>
        )}
        <div className="flex flex-wrap items-center gap-3 border-t pt-3">
          <span className="flex items-center gap-2" data-testid="text-companycam-verify">
            <ListChecks className="size-4 shrink-0" />
            {p.verified ? `${n(p.verified)} project(s) checked against CompanyCam${p.mismatched ? `; ${n(p.mismatched)} still differ` : ': every count matches'}.` : 'Counts not checked against CompanyCam yet (the import checks them at the end).'}
          </span>
          <Button variant="outline" size="sm" disabled={verifyBlocked || !p.done} onClick={onVerify} data-testid="button-companycam-verify">Check counts again</Button>
        </div>
      </div>
    </section>
  );
}

function DryRunCard({ run }: { run: Run }) {
  const r = run.report!;
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid="card-companycam-dry-run">
      <div className="px-4 pb-2 pt-3">
        <h2 className="text-[15px] font-semibold leading-5">Dry run</h2>
        <p className="mt-0.5 text-[13px] text-muted-foreground">{run.status === 'running' ? 'Running…' : `${when(run.finishedAt ?? run.startedAt)}${run.startedByName ? ` by ${run.startedByName}` : ''}.`} Read only: no photo was copied.</p>
      </div>
      <div className="px-4 pb-3 space-y-3 text-sm">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label="Projects" value={n(r.projects)} sub={r.archivedProjects ? `${n(r.archivedProjects)} archived` : undefined} testId="text-dry-projects" />
          <Stat label="Photos" value={n(r.photos)} testId="text-dry-photos" />
          <Stat label="People" value={n(r.users)} sub={r.tags !== null ? `${n(r.tags)} tags` : undefined} testId="text-dry-users" />
          <Stat label="Size (estimate)" value={r.estimatedBytes !== null ? bytes(r.estimatedBytes) : '—'} sub={r.sampledPhotos ? `from ${r.sampledPhotos} photos` : undefined} testId="text-dry-size" />
        </div>
        <p data-testid="text-dry-match">
          <span className="font-medium">{n(r.match.matched)}</span> project(s) matched a customer by themselves, <span className="font-medium">{n(r.match.needsReview)}</span> wait for you
          {r.match.resolved ? <>, <span className="font-medium">{n(r.match.resolved)}</span> settled by you</> : null}{r.match.skipped ? <>, {n(r.match.skipped)} skipped</> : null}.
        </p>
        {r.notes.length > 0 && <ul className="list-disc space-y-1 pl-5 text-muted-foreground" data-testid="list-dry-notes">{r.notes.map((x) => <li key={x}>{x}</li>)}</ul>}
        {r.errors.length > 0 && <ul className="space-y-1 text-destructive">{r.errors.map((e) => <li key={e}>{e}</li>)}</ul>}
      </div>
    </section>
  );
}

// ---------- review list and projects ----------

function useProjects(view: string, q: string, page: number) {
  const url = `${BASE}/projects?view=${view}&page=${page}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`;
  return useQuery<ProjectList>({ queryKey: [`${BASE}/projects`, view, q, page], queryFn: () => get<ProjectList>(url) });
}

function ReviewCard({ count, onChanged }: { count: number; onChanged: () => void }) {
  const [page, setPage] = useState(1);
  const { data } = useProjects('review', '', page);
  const [picking, setPicking] = useState<ProjectRow | null>(null);
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid="card-companycam-review">
      <div className="px-4 pb-2 pt-3">
        <h2 className="flex items-center gap-1.5 text-[15px] font-semibold leading-5">Needs you {count > 0 && <Tag data-testid="badge-review-count">{n(count)}</Tag>}</h2>
        <p className="mt-0.5 text-[13px] text-muted-foreground">Projects no single customer matched (by address, name or contact). Pick the customer and job, keep the project as its own customer, or skip it. Their photos come over on the next import.</p>
      </div>
      <div className="px-4 pb-3 space-y-2 text-sm">
        {!data?.items.length ? (
          <p className="text-muted-foreground" data-testid="text-review-empty">Nothing waiting.</p>
        ) : (
          <ul className="divide-y divide-line rounded-lg border border-line" data-testid="list-companycam-review">
            {data.items.map((p) => <ReviewRow key={p.id} p={p} onPick={() => setPicking(p)} onChanged={onChanged} />)}
          </ul>
        )}
        <Pager data={data} page={page} setPage={setPage} />
      </div>
      {picking && <PickDialog project={picking} onClose={() => setPicking(null)} onChanged={onChanged} />}
    </section>
  );
}

function useResolve(onChanged: () => void) {
  const { toast } = useToast();
  return useMutation({
    mutationFn: ({ id, body }: { id: number; body: Record<string, unknown> }) => post<{ decision: string }>(`${BASE}/projects/${id}/resolve`, body),
    onSuccess: (r) => {
      toast({ title: r.decision === 'skipped' ? 'Skipped' : r.decision === 'needs_review' ? 'Back on the review list' : 'Saved', description: r.decision === 'skipped' ? 'Its photos are not copied.' : undefined });
      onChanged();
    },
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
}

function ReviewRow({ p, onPick, onChanged }: { p: ProjectRow; onPick: () => void; onChanged: () => void }) {
  const resolve = useResolve(onChanged);
  return (
    <li className="flex flex-col gap-2 px-3 py-3" data-testid={`row-review-${p.ccId}`}>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium break-words">{p.name || '(no name)'}</span>
          {p.archived && <Tag>Archived</Tag>}
          {p.ccPhotoCount !== null && <span className="text-xs text-muted-foreground">{n(p.ccPhotoCount)} photo(s)</span>}
        </div>
        {addressLine(p.address) && <div className="text-muted-foreground break-words">{addressLine(p.address)}</div>}
        {p.contact?.name || p.contact?.email || p.contact?.phone ? <div className="text-xs text-muted-foreground break-words">Contact: {[p.contact?.name, p.contact?.email, p.contact?.phone].filter(Boolean).join(' · ')}</div> : null}
        {p.note && <div className="text-xs text-amber-700 dark:text-amber-400">{p.note}</div>}
        {p.candidates.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1.5">
            {p.candidates.map((c) => (
              <Button key={`${c.customerId}-${c.jobId ?? ''}`} size="sm" variant="secondary" disabled={resolve.isPending}
                onClick={() => resolve.mutate({ id: p.id, body: { action: 'customer', customerId: c.customerId, jobId: c.jobId ?? null } })}
                data-testid={`button-candidate-${p.ccId}`}>
                {c.name ?? 'Customer'}
              </Button>
            ))}
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={onPick} data-testid={`button-pick-${p.ccId}`}><Users /> Pick customer</Button>
        <Button size="sm" variant="outline" disabled={resolve.isPending} onClick={() => resolve.mutate({ id: p.id, body: { action: 'new_customer' } })} data-testid={`button-own-${p.ccId}`}>
          <UserPlus /> Keep as its own customer
        </Button>
        <Button size="sm" variant="ghost" disabled={resolve.isPending} onClick={() => resolve.mutate({ id: p.id, body: { action: 'skip' } })} data-testid={`button-skip-${p.ccId}`}>Skip</Button>
      </div>
    </li>
  );
}

function PickDialog({ project, onClose, onChanged }: { project: ProjectRow; onClose: () => void; onChanged: () => void }) {
  const [q, setQ] = useState(project.address?.street_address_1 ?? project.name);
  const [term, setTerm] = useState(q);
  const [chosen, setChosen] = useState<PickCustomer | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const { data, isFetching } = useQuery<{ items: PickCustomer[] }>({
    queryKey: [`${BASE}/customers`, term], queryFn: () => get<{ items: PickCustomer[] }>(`${BASE}/customers?q=${encodeURIComponent(term)}`),
  });
  const resolve = useResolve(() => { onChanged(); onClose(); });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto" data-testid="dialog-companycam-pick">
        <DialogHeader>
          <DialogTitle>Whose photos are these?</DialogTitle>
          <DialogDescription className="break-words">{project.name}{addressLine(project.address) ? ` · ${addressLine(project.address)}` : ''}</DialogDescription>
        </DialogHeader>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setTerm(q); setChosen(null); setJobId(null); }}>
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Customer name or address" aria-label="Find a customer" className="min-w-0 flex-1" data-testid="input-companycam-pick-search" />
          <Button type="submit" size="sm" variant="outline" aria-label="Search"><Search /></Button>
        </form>
        <ul className="max-h-64 divide-y overflow-y-auto rounded-md border text-sm" data-testid="list-companycam-pick">
          {isFetching && !data ? <li className="px-3 py-2 text-muted-foreground">Looking…</li> : null}
          {data && !data.items.length && <li className="px-3 py-2 text-muted-foreground">No customer found. Try a name or the street.</li>}
          {data?.items.map((c) => (
            <li key={c.id}>
              <button
                type="button" onClick={() => { setChosen(c); setJobId(null); }}
                className={`flex w-full flex-col items-start px-3 py-2 text-left hover:bg-muted ${chosen?.id === c.id ? 'bg-muted' : ''}`}
                data-testid={`option-customer-${c.id}`}
              >
                <span className="font-medium">{c.name}</span>
                {c.address && <span className="text-xs text-muted-foreground">{c.address}</span>}
              </button>
            </li>
          ))}
        </ul>
        {chosen && (
          <fieldset className="space-y-1 text-sm" data-testid="fieldset-companycam-job">
            <legend className="mb-1 font-medium">Job (optional)</legend>
            <label className="flex min-h-10 items-center gap-2"><input type="radio" name="cc-job" checked={jobId === null} onChange={() => setJobId(null)} /> No job: on the customer</label>
            {chosen.jobs.map((j) => (
              <label key={j.id} className="flex min-h-10 items-center gap-2"><input type="radio" name="cc-job" checked={jobId === j.id} onChange={() => setJobId(j.id)} /> {j.name}</label>
            ))}
          </fieldset>
        )}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!chosen || resolve.isPending} onClick={() => chosen && resolve.mutate({ id: project.id, body: { action: 'customer', customerId: chosen.id, jobId } })} data-testid="button-companycam-pick-save">
            Use {chosen ? chosen.name : 'this customer'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Pager({ data, page, setPage }: { data: ProjectList | undefined; page: number; setPage: (n: number) => void }) {
  if (!data || data.total <= data.pageSize) return null;
  const last = Math.ceil(data.total / data.pageSize);
  return (
    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
      <span>Page {page} of {last} ({n(data.total)})</span>
      <span className="flex gap-2">
        <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
        <Button size="sm" variant="outline" disabled={page >= last} onClick={() => setPage(page + 1)}>Next</Button>
      </span>
    </div>
  );
}

const VIEWS = [{ key: 'matched', label: 'Copied or to copy' }, { key: 'skipped', label: 'Skipped' }, { key: 'all', label: 'All' }] as const;

function ProjectsCard({ total, onChanged }: { total: number; onChanged: () => void }) {
  const [view, setView] = useState<(typeof VIEWS)[number]['key']>('matched');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const { data } = useProjects(view, q, page);
  const [picking, setPicking] = useState<ProjectRow | null>(null);
  const resolve = useResolve(onChanged);
  if (!total) return null;
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid="card-companycam-projects">
      <div className="px-4 pb-2 pt-3">
        <h2 className="text-[15px] font-semibold leading-5">Projects</h2>
        <p className="mt-0.5 text-[13px] text-muted-foreground">Where each CompanyCam project’s photos go, and how many came over. A match can be changed until its photos are copied.</p>
      </div>
      <div className="px-4 pb-3 space-y-3 text-sm">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Which projects">
            {VIEWS.map((v) => (
              <Button key={v.key} size="sm" variant={view === v.key ? 'secondary' : 'ghost'} role="tab" aria-selected={view === v.key} onClick={() => { setView(v.key); setPage(1); }} data-testid={`tab-projects-${v.key}`}>{v.label}</Button>
            ))}
          </div>
          <Input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Find a project or street" aria-label="Find a project" className="sm:w-64" data-testid="input-companycam-projects-search" />
        </div>
        {!data?.items.length ? <p className="text-muted-foreground">None.</p> : (
          <ul className="divide-y divide-line rounded-lg border border-line" data-testid="list-companycam-projects">
            {data.items.map((p) => (
              <li key={p.id} className="flex flex-col gap-1 px-3 py-2 md:flex-row md:items-center md:justify-between" data-testid={`row-project-${p.ccId}`}>
                <div className="min-w-0">
                  <div className="font-medium break-words">{p.name || '(no name)'}{p.archived ? <span className="ml-2 text-xs font-normal text-muted-foreground">archived</span> : null}</div>
                  <div className="text-xs text-muted-foreground break-words">
                    {p.decision === 'unassigned' ? 'Unassigned' : p.decision === 'skipped' ? 'Skipped' : p.decision === 'needs_review' ? 'Waits for you' : (
                      <>→ {p.customerId ? <Link href={`/customers/${p.customerId}`} className="text-primary hover:underline">{p.customerName ?? 'Customer'}</Link> : '—'}{p.jobName ? ` · ${p.jobName}` : ''} ({METHOD[p.method ?? ''] ?? p.method})</>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs md:justify-end">
                  <span className="tabular-nums" data-testid={`text-project-count-${p.ccId}`}>
                    {n(p.copied)}{p.ccPhotoCount !== null ? ` of ${n(p.ccPhotoCount)}` : ''} copied{p.failed ? `, ${n(p.failed)} failed` : ''}
                  </span>
                  {p.verifyState === 'done' && (p.verifiedLocalCount === p.verifiedCcCount
                    ? <Tag className="gap-1"><CheckCircle2 className="size-3" /> Counts match</Tag>
                    : <Tag className="gap-1 text-amber-700 dark:text-amber-400"><CircleAlert className="size-3" /> {n(p.verifiedLocalCount)} of {n(p.verifiedCcCount)}</Tag>)}
                  {p.copied === 0 && p.decision !== 'needs_review' && (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => setPicking(p)} data-testid={`button-change-${p.ccId}`}>Change</Button>
                      {p.decision !== 'skipped' && <Button size="sm" variant="ghost" disabled={resolve.isPending} onClick={() => resolve.mutate({ id: p.id, body: { action: 'skip' } })}>Skip</Button>}
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        <Pager data={data} page={page} setPage={setPage} />
      </div>
      {picking && <PickDialog project={picking} onClose={() => setPicking(null)} onChanged={onChanged} />}
    </section>
  );
}

function FailedCard({ count, maxAttempts }: { count: number; maxAttempts: number }) {
  const { data } = useQuery<{ items: Array<{ ccId: string; attempts: number; lastError: string | null; projectName: string | null; updatedAt: string }> }>({ queryKey: [`${BASE}/failed`] });
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid="card-companycam-failed">
      <div className="px-4 pb-2 pt-3">
        <h2 className="text-[15px] font-semibold leading-5">Photos not copied ({n(count)})</h2>
        <p className="mt-0.5 text-[13px] text-muted-foreground">Each is tried again a few minutes later, up to {maxAttempts} times per import. Import again tries them all once more; nothing already copied is downloaded again.</p>
      </div>
      <div className="px-4 pb-3">
        <ul className="divide-y divide-line rounded-lg border border-line text-sm" data-testid="list-companycam-failed">
          {(data?.items ?? []).map((f) => (
            <li key={f.ccId} className="flex flex-col gap-0.5 px-3 py-2">
              <span className="font-medium break-words">{f.projectName ?? 'Project'} · photo {f.ccId}</span>
              <span className="text-xs text-muted-foreground break-words">{f.lastError ?? 'Unknown problem'} ({f.attempts} {f.attempts === 1 ? 'try' : 'tries'})</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
