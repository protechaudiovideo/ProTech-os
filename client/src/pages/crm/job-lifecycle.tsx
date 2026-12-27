import { LayoutRow } from '@/components/ui/layout-stack';
// The job lifecycle on the job hub (plan 5.3, 5.5, 5.6; docs/features/lifecycle.md): the stage bar with "what's
// blocking", schedule and crew, client messages, the Readiness tab (kickoff checklist, T-2 readiness, pull list,
// van sundries), Change orders, Daily reports and Logins. The server decides who may do what; the page only
// shows what the server allows (permissions come with the lifecycle answer).
import { ChoiceField } from '@/components/ui/choice-field';
import { TextActionDialog } from '@/components/ui/text-action-dialog';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useAuth } from '@/hooks/use-auth';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Camera, Check, CheckCircle2, ChevronDown, Circle, Copy, Eye, EyeOff, FileText, KeyRound, Plus, Trash2 } from 'lucide-react';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { FieldStack } from '@/components/ui/field-stack';
import { Badge } from '@/components/ui/badge';
import { StatusBadge } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { PROJECT_STAGES } from '@shared/project-stages';
import { useToast } from '@/hooks/use-toast';
import { ApiError, del, patch, post, put } from '@/lib/api';
import { cn } from '@/lib/utils';
import { CO_KIND_LABELS, CO_STATUS_LABELS, type ChangeLaborUnit } from '@shared/lifecycle';
import { ChangeOrderClientRow } from './change-order-client';
import { FieldChangeDialog, fieldKinds, technicianCount } from './field-change-dialog';
import { FieldVisits } from './field-visits';
import { MaterialsReview } from './materials-review';
import type { MaterialsLinkReview } from '@shared/job-links';
import { TemporaryAccess } from './job-access';
import { ReviewFields, ReviewSummary, emptyReview, reviewComplete, type ReviewDraft } from './change-review';
import { CHANGE_ORDER_TECH_CAP, CHANGE_ORDER_TECH_RATE_CENTS, type ChangeReview, type FieldChangeInput } from '@shared/field-change';

// ---------- Types (server answers) ----------

export interface Permissions { canSeeKickoff?: boolean; assignedKickoff?: boolean; runsJobs: boolean; field: boolean; money: boolean; approve: boolean; intake: boolean; canFieldChange?: boolean }
interface StageState { key: string; label: string; done: boolean; how: 'auto' | 'manual' | null; detail: string | null; blockers: string[]; canConfirm: boolean }
interface KickoffState { key: string; label: string; done: boolean; how: 'auto' | 'manual' | null; detail: string | null }
export interface LifecycleView {
  jobId: string; projectStage: string | null; stages: StageState[]; current: { key: string; label: string } | null; blocking: string[];
  versionedKickoff?: boolean; kickoff: KickoffState[]; kickoffDone: boolean; readyBlockers: string[];
  schedule: { installStart: string | null; installEnd: string | null; crew: Array<{ id: string; name: string }>; bookings: Array<{ id: string; title: string; startsAt: string }> };
  racks: { count: number; locked: number };
  permissions: Permissions;
}
export interface ReadinessLine { id: string; name: string; location: string | null; system: string | null; status: string; required: number; onHand: number; inTransit: number; short: number; verifyQuantity: boolean; ready: boolean; staged: boolean; eta: string | null; pickupLocation: string | null; hold?: string | null }
export interface Readiness {
  lines: ReadinessLine[]; totals: { lines: number; ready: number; inTransit: number; short: number; toVerify: number };
  pullList: Array<{ from: string; items: Array<{ id: string; name: string; quantity: number; location: string | null; staged: boolean }> }>;
  sundries: Array<{ item: string; checked: boolean; byName: string | null }>;
  blockers?: string[]; ready?: boolean; hasMaterialsList?: boolean;
  materialsReview?: MaterialsLinkReview;
}
interface CoLine {
  review?: ChangeReview | null;
  id: string; kind: string; description: string; quantity: number; technicians: number | null; hours: number | null; note: string | null; photoUrl: string | null;
  source: string; createdByName: string | null; createdAt: string; promise: { note: string; by: string; on: string | null } | null;
  unitPriceCents?: number | null; creditCents?: number | null; amountCents?: number | null;
}
interface ChangeOrder { laborUnit: ChangeLaborUnit; sourceReview?:ChangeReview; scopeAccepted: boolean; revisedById?:string; privateEquipmentCostCents?:number | null; fixedPrice?: boolean; field?: FieldChangeInput | null; clientSigned?: boolean; clientDeclined?: boolean; id: string; seq: number; status: string; readyAt: string | null; decidedAt: string | null; decisionNote: string | null; sentAt: string | null; lines: CoLine[]; laborRateCents?: number; totalCents?: number; unpriced?: number }
interface Login { expiresAt?: string | null; id: string; label: string; kind: string; url: string | null }
export const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');
export const usd = (c: number | null | undefined) => (c == null ? '—' : `${c < 0 ? '−' : ''}$${(Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const shortDate = (d: string | null) => (d ? new Date(d.length === 10 ? `${d}T12:00:00` : d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : '—');
const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function useLifecycle(jobId: string) {
  return useQuery<LifecycleView>({ queryKey: [`/api/lifecycle/jobs/${jobId}`] });
}

function useRefresh(jobId: string) {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ predicate: (q) => {
    const k = String(q.queryKey[0]);
    return k.startsWith(`/api/lifecycle/jobs/${jobId}`) || k.startsWith(`/api/jobs/${jobId}`) || k.startsWith('/api/lifecycle/my-day');
  } });
}

function useFail() {
  const { toast } = useToast();
  return (err: unknown) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' });
}

// ---------- Stage bar (LIF-001..006) ----------

export function StageBar({ jobId, view }: { jobId: string; view: LifecycleView }) {
  const refresh = useRefresh(jobId);
  const fail = useFail();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const current = view.stages.find((s) => s.key === view.current?.key);
  const strip = useRef<HTMLOListElement>(null);
  // Leave the first stage intact when the current one is already visible.
  useEffect(() => {
    const list = strip.current;
    const el = list?.querySelector<HTMLElement>('[aria-current="step"]');
    if (!list || !el) return;
    const stage = el.getBoundingClientRect();
    const bounds = list.getBoundingClientRect();
    if (stage.left < bounds.left || stage.right > bounds.right) {
      list.scrollLeft += stage.left - bounds.left - 24;
    }
  }, [view.current?.key]);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); await refresh(); } catch (err) { fail(err); } finally { setBusy(false); }
  };
  return (
    <Card density="compact" className="mb-4" data-testid="card-stage-bar">
      <CardContent className="space-y-2.5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <LayoutRow wrap={false}>
              <span className="text-muted-foreground">Project stage:</span>
              {view.permissions.runsJobs ? (
                <Select value={view.projectStage ?? ''} onValueChange={(v) => act(() => put(`/api/lifecycle/jobs/${jobId}/project-stage`, { stage: v }))} disabled={busy}>
                  <SelectTrigger className="w-48" aria-label="Project stage" data-testid="select-project-stage"><SelectValue placeholder="Pick a stage">{view.projectStage}</SelectValue></SelectTrigger>
                  <SelectContent>{PROJECT_STAGES.map((st) => <SelectItem key={st} value={st}>{st}</SelectItem>)}</SelectContent>
                </Select>
              ) : (
                <span className="font-semibold" data-testid="text-project-stage">{view.projectStage ?? '—'}</span>
              )}
            </LayoutRow>
            <div>
              <span className="text-muted-foreground">Next step: </span>
              <span className="font-semibold" data-testid="text-current-stage">{view.current?.label ?? 'Service'}</span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {current?.canConfirm && (
              <Button size="sm" disabled={busy} onClick={() => act(() => post(`/api/lifecycle/jobs/${jobId}/stages/${current.key}/confirm`, {}))} data-testid={`button-confirm-stage-${current.key}`}>
                <Check /> {current.key === 'ready' ? 'Mark ready' : `Mark “${current.label}” done`}
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => setOpen((o) => !o)} data-testid="button-stage-details" aria-expanded={open}>
              All stages <ChevronDown className={cn('transition-transform', open && 'rotate-180')} />
            </Button>
          </div>
        </div>
        <ol ref={strip} className="no-scrollbar -mx-1 flex gap-1 overflow-x-auto px-1 pb-1" aria-label="Job stages">
          {view.stages.map((s) => {
            const isCurrent = s.key === view.current?.key;
            return (
              <li key={s.key} className={cn('flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[12px] leading-4',
                s.done ? 'bg-ok-soft text-ok'
                  : isCurrent ? 'bg-brand-soft font-semibold text-brand-ink' : 'bg-surface-sunk text-ink-muted')}
                data-testid={`stage-${s.key}`} data-done={s.done} aria-current={isCurrent ? 'step' : undefined} title={s.detail ?? s.blockers[0] ?? ''}>
                {s.done ? <CheckCircle2 className="size-3.5" /> : <Circle className="size-3.5" />}
                {s.label}
              </li>
            );
          })}
        </ol>
        {view.blocking.length > 0 && (
          <div className="rounded-lg bg-warn-soft/60 px-3 py-2.5 text-small" data-testid="list-blocking">
            <div className="mb-0.5 flex items-center gap-1.5 font-semibold text-ink"><AlertTriangle className="size-3.5 text-warn" /> What’s blocking</div>
            <ul className="ml-5 list-disc space-y-0.5 text-ink-muted">
              {view.blocking.map((b) => <li key={b}>{b}</li>)}
            </ul>
          </div>
        )}
        {open && (
          <div className="divide-y divide-line rounded-lg border border-line text-sm" data-testid="list-stage-details">
            {view.stages.map((s) => (
              <div key={s.key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <div className="font-medium">{s.label}</div>
                  <div className="text-xs text-muted-foreground">{s.done ? s.detail : s.blockers.join(' ')}</div>
                </div>
                {view.permissions.runsJobs && s.how === 'manual' && (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => act(() => del(`/api/lifecycle/jobs/${jobId}/stages/${s.key}`))} data-testid={`button-undo-stage-${s.key}`}>Undo</Button>
                )}
                {!s.done && s.canConfirm && s.key !== view.current?.key && (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => act(() => post(`/api/lifecycle/jobs/${jobId}/stages/${s.key}/confirm`, {}))} data-testid={`button-confirm-stage-${s.key}`}>Confirm</Button>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ---------- Schedule and crew ----------

export function ScheduleCard({ jobId, view }: { jobId: string; view: LifecycleView }) {
  const [editing, setEditing] = useState(false);
  const s = view.schedule;
  return (
    <Card density="compact" data-testid="card-schedule">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
        <CardTitle>Install</CardTitle>
        {view.permissions.runsJobs && <Button size="sm" variant="outline" onClick={() => setEditing(true)} data-testid="button-edit-schedule">Edit</Button>}
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <div><span className="text-muted-foreground">Dates: </span><span data-testid="text-install-dates">{s.installStart ? `${shortDate(s.installStart)}${s.installEnd && s.installEnd !== s.installStart ? ` to ${shortDate(s.installEnd)}` : ''}` : 'Not scheduled'}</span></div>
        <div><span className="text-muted-foreground">Crew: </span><span data-testid="text-crew">{s.crew.length ? s.crew.map((c) => c.name).join(', ') : 'Nobody assigned'}</span></div>
        {s.bookings.length > 0 && <div className="text-xs text-muted-foreground">On the calendar: {s.bookings.map((b) => when(b.startsAt)).join(', ')}</div>}
      </CardContent>
      {editing && <ScheduleDialog jobId={jobId} view={view} onClose={() => setEditing(false)} />}
    </Card>
  );
}

function ScheduleDialog({ jobId, view, onClose }: { jobId: string; view: LifecycleView; onClose: () => void }) {
  const refresh = useRefresh(jobId);
  const fail = useFail();
  const { data: people = [] } = useQuery<Array<{ id: string; name: string }>>({ queryKey: ['/api/lifecycle/people'] });
  const [start, setStart] = useState(view.schedule.installStart ?? '');
  const [end, setEnd] = useState(view.schedule.installEnd ?? '');
  const [crew, setCrew] = useState<string[]>(view.schedule.crew.map((c) => c.id));
  const save = async () => {
    try {
      await put(`/api/lifecycle/jobs/${jobId}/schedule`, { installStart: start || null, installEnd: end || start || null, crewUserIds: crew });
      await refresh();
      onClose();
    } catch (err) { fail(err); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent viewport="small" className="overflow-y-auto">
        <DialogHeader><DialogTitle>Install dates and crew</DialogTitle><DialogDescription>The crew sees this job on their phone’s “My Day”.</DialogDescription></DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FieldStack><Label htmlFor="install-start">First install day</Label><Input id="install-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} data-testid="input-install-start" /></FieldStack>
          <FieldStack><Label htmlFor="install-end">Last install day</Label><Input id="install-end" type="date" value={end} onChange={(e) => setEnd(e.target.value)} data-testid="input-install-end" /></FieldStack>
        </div>
        <div className="space-y-1">
          <Label>Crew</Label>
          <div className="grid grid-cols-1 max-h-48 gap-1 overflow-y-auto rounded-md border p-2 sm:grid-cols-2">
            {people.map((u) => (
              <label key={u.id} className="flex items-center gap-2 text-sm">
                <Checkbox checked={crew.includes(u.id)} onCheckedChange={(c) => setCrew((x) => (c ? [...x, u.id] : x.filter((v) => v !== u.id)))} data-testid={`check-crew-${u.id}`} />
                {u.name}
              </label>
            ))}
          </div>
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button onClick={save} data-testid="button-save-schedule">Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------- Client messages (LIF-050..055) ----------

export { CommsCard } from './job-messages';

// ---------- Readiness tab (LIF-020, LIF-030..033) ----------

export function ReadinessTab({ jobId, view, onKickoff }: { jobId: string; view: LifecycleView; onKickoff?: () => void }) {
  const { data: r, refetch, isError } = useQuery<Readiness>({
    queryKey: [`/api/lifecycle/jobs/${jobId}/readiness`],
    staleTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: true,
  });
  const refresh = useRefresh(jobId);
  const fail = useFail();
  const toggleKickoff = async (key: string, done: boolean) => {
    try { await post(`/api/lifecycle/jobs/${jobId}/kickoff/${key}`, { done }); await refresh(); } catch (err) { fail(err); }
  };
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      <div className="space-y-4 lg:col-span-2">
        {view.permissions.field && <FieldVisits jobId={jobId} />}
        <Card density="compact" data-testid="card-readiness">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
            <CardTitle>All equipment</CardTitle>
            {r?.hasMaterialsList && <span className="text-small text-ink-muted" data-testid="text-readiness">
              {r.totals.ready} of {r.totals.lines} {r.totals.lines === 1 ? 'line' : 'lines'} here
            </span>}
          </CardHeader>
          <CardContent className="p-0">
            {isError ? (
              <div className="p-4 text-body" role="status">Equipment could not be checked.
                <Button variant="ghost" size="action" onClick={() => void refetch()}>Try again</Button>
              </div>
            ) : !r ? <p className="p-4 text-sm text-muted-foreground">Loading…</p> : !r.hasMaterialsList ? (
              <MaterialsReview key={jobId} review={r.materialsReview}
                refresh={async () => (await refetch({ throwOnError: true })).data?.materialsReview} />
            ) : <ReadinessLines lines={r.lines} totals={r.totals} />}
          </CardContent>
        </Card>
        {r && r.pullList.length > 0 && <PullList pull={r.pullList} />}
      </div>
      <div className="space-y-4">
        <Card density="compact" data-testid="card-kickoff">
          <CardHeader className="pb-3"><CardTitle>Kickoff checklist</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            {view.versionedKickoff && view.permissions.canSeeKickoff && (
              <Button variant="secondary" className="mb-1 w-full" onClick={onKickoff} data-testid="open-kickoff">
                Open kickoff package
              </Button>
            )}
            {view.kickoff.map((k) => (
              <div key={k.key} className="flex items-start gap-2">
                <Checkbox
                  id={`kickoff-${k.key}`} checked={k.done} disabled={!view.permissions.runsJobs || k.how === 'auto'}
                  onCheckedChange={(c) => toggleKickoff(k.key, !!c)} data-testid={`check-kickoff-${k.key}`} className="mt-0.5"
                />
                <label htmlFor={`kickoff-${k.key}`} className="min-w-0">
                  <div>{k.label}</div>
                  {k.detail && <div className="text-xs text-muted-foreground">{k.detail}</div>}
                  {k.key === 'rack_design' && <Link href={`/rack-builder/jobs/${jobId}`} className="text-xs text-primary hover:underline" data-testid="link-kickoff-racks">Open the job’s racks</Link>}
                </label>
              </div>
            ))}
          </CardContent>
        </Card>
        {r && <SundriesCard jobId={jobId} sundries={r.sundries} canTick={view.permissions.field} canEdit={view.permissions.runsJobs} onChange={refresh} onFail={fail} />}
      </div>
    </div>
  );
}

function EquipmentStatus({ line }: { line: ReadinessLine }) {
  if (line.hold) return <StatusBadge tone="warn">On hold</StatusBadge>;
  if (line.verifyQuantity) return <StatusBadge tone="warn">{line.short} to verify</StatusBadge>;
  if (line.short) return <StatusBadge tone="danger">{line.short} short</StatusBadge>;
  if (line.ready) return <StatusBadge tone="ok">Here</StatusBadge>;
  return <StatusBadge tone="info">{line.inTransit} in transit</StatusBadge>;
}

export function ReadinessLines({ lines, totals }: Pick<Readiness, 'lines' | 'totals'>) {
  if (!lines.length) return <p className="p-4 text-sm text-muted-foreground">No equipment lines.</p>;
  // The API's short total includes unconfirmed quantities. Count each line once.
  const verify = totals.toVerify ?? 0;
  const short = totals.short - verify;
  const summary = [
    verify && `${verify} line${verify === 1 ? '' : 's'} to verify`,
    short && `${short} short`,
    totals.inTransit && `${totals.inTransit} in transit`,
  ].filter(Boolean).join(' · ');
  return (
    <>
      {summary && <p className="border-b border-line px-4 py-2 text-small text-ink-muted" data-testid="equipment-counts">{summary}</p>}
      <ul className="divide-y divide-line text-sm" data-testid="list-readiness-lines">
        {lines.map((l) => (
          <li key={l.id} className="flex items-start justify-between gap-3 px-4 py-2.5" data-testid={`readiness-line-${l.id}`}>
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <div className="font-medium">{l.name}</div>
              {l.hold && <div className="text-small text-warn">{l.hold}</div>}
              <div className="text-small text-ink-muted">{[l.status, l.location, l.pickupLocation].filter(Boolean).join(' · ')}{l.eta && !l.ready ? ` · due ${shortDate(l.eta)}` : ''}</div>
            </div>
            <div className="shrink-0 text-right tabular-nums">
              <EquipmentStatus line={l} />
              <div className="text-small text-ink-muted">
                {l.verifyQuantity && !l.onHand ? `${l.required} required` : `${l.onHand} of ${l.required}${l.ready ? '' : ' here'}`}
                {l.hold && !!l.short && <div>{l.short} {l.verifyQuantity ? 'to verify' : 'short'}</div>}
                {!!l.inTransit && (!!l.short || l.hold) && <div>{l.inTransit} coming</div>}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

export function PullList({ pull }: { pull: Readiness['pullList'] }) {
  return (
    <Card density="compact" data-testid="card-pull-list">
      <CardHeader className="pb-3"><CardTitle>Pull list</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        {pull.map((g) => (
          <div key={g.from}>
            <div className="mb-1 text-xs font-medium text-muted-foreground">From {g.from}</div>
            <ul className="space-y-1">
              {g.items.map((i) => (
                <li key={i.id} className="flex justify-between gap-2"><span className={cn(i.staged && 'text-muted-foreground line-through')}>{i.name}</span><span className="tabular-nums">× {i.quantity}</span></li>
              ))}
            </ul>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export function SundriesCard({ jobId, sundries, canTick, canEdit, onChange, onFail }: { jobId: string; sundries: Readiness['sundries']; canTick: boolean; canEdit?: boolean; onChange: () => unknown; onFail: (e: unknown) => void }) {
  const done = sundries.filter((s) => s.checked).length;
  return (
    <Card density="compact" data-testid="card-sundries">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
        <CardTitle>Van sundries <span className="text-sm font-normal text-muted-foreground">{done}/{sundries.length}</span></CardTitle>
        {canEdit && <Link href="/job-settings" className="text-xs text-primary hover:underline" data-testid="link-edit-sundries">Edit list</Link>}
      </CardHeader>
      <CardContent className="space-y-1.5 text-sm">
        {sundries.map((s, i) => (
          <label key={s.item} className="flex min-h-8 items-center gap-2">
            <Checkbox checked={s.checked} disabled={!canTick} data-testid={`check-sundry-${i}`}
              onCheckedChange={async (c) => { try { await post(`/api/lifecycle/jobs/${jobId}/sundries`, { item: s.item, checked: !!c }); await onChange(); } catch (err) { onFail(err); } }} />
            <span className={cn(s.checked && 'text-muted-foreground')}>{s.item}</span>
          </label>
        ))}
      </CardContent>
    </Card>
  );
}

// ---------- Change orders (LIF-040..049) ----------

const STATUS_VARIANT: Record<string, 'default' | 'secondary' | 'outline' | 'destructive'> = { draft: 'outline', ready: 'default', approved: 'secondary', sent: 'secondary', declined: 'outline' };

export function ChangeOrdersTab({ jobId }: { jobId: string }) {
  const { data } = useQuery<{ changeOrders: ChangeOrder[]; permissions: Permissions }>({ queryKey: [`/api/lifecycle/jobs/${jobId}/change-orders`] });
  // Plan 5.9: a change order can become a change-order proposal in Proposals (people who edit proposals).
  const { user } = useAuth();
  const proposals = !!user && (user.isAdmin || ['edit', 'manage'].includes(user.access.proposals ?? 'none'));
  const { data: coProposals } = useQuery<{ links: Array<{ changeOrderId: string; url: string }> }>({ queryKey: [`/api/proposals/os/jobs/${jobId}/change-order-proposals`], enabled: proposals });
  const [adding, setAdding] = useState(false);
  const [quoting, setQuoting] = useState<{ parent?: ChangeOrder; source?: CoLine; revision?: ChangeOrder } | null>(null);
  const { data: lifecycle } = useLifecycle(jobId);
  const refresh = useRefresh(jobId);
  if (!data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const schedule = lifecycle?.schedule;
  const p = data.permissions;
  const previous = quoting?.revision;
  const equipment = previous?.lines.filter(l => l.kind === 'equipment');
  return (
    <div className="space-y-4">
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">{p.canFieldChange
          ? 'Quote a standard addition or price an existing draft item. Ben reviews discounts, courtesies and exceptions.'
          : 'Capture changes for the office to review and price.'}</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          {p.canFieldChange && <Button onClick={() => setQuoting({})} data-testid="button-field-change"><Plus /> New field change</Button>}
          {(p.field || p.runsJobs) && <Button variant={p.canFieldChange ? 'outline' : 'default'} onClick={() => setAdding(true)} data-testid="button-add-change">
            {p.canFieldChange ? 'Add to office draft' : <><Plus /> Add a change</>}
          </Button>}
        </div>
      </div>
      {data.changeOrders.length === 0 && <Card density="compact"><CardContent className="py-8 text-center text-sm text-muted-foreground">No change orders yet.</CardContent></Card>}
      {data.changeOrders.map((co) => <ChangeOrderCard key={co.id} jobId={jobId} co={co} p={p} onExtend={() => setQuoting({ parent: co })}
        onConvert={source => setQuoting({ source })} onRevise={() => setQuoting({ revision: co, parent: data.changeOrders.find(r => r.id === co.field?.parentId) })} proposalUrl={proposals ? coProposals?.links.find((l) => l.changeOrderId === co.id)?.url ?? null : undefined} />)}
      {p.canFieldChange && quoting && (
        <FieldChangeDialog key={jobId} jobId={jobId} parent={quoting.parent} source={quoting.source}
          revision={previous?.field ? { id:previous.id, seq:previous.seq, input:previous.field, items:previous.field.items.map((item,i) => ({
            product:{ id:item.productId, name:equipment?.[i]?.description ?? 'Verify equipment', sku:'', priceCents:item.unitPriceCents }, quantity:String(item.quantity),
          })) } : undefined} onClose={() => setQuoting(null)}
          onSaved={() => { setQuoting(null); void refresh(); }}
          calendar={schedule ? <>
            <p>{schedule.installStart ? `Install ${shortDate(schedule.installStart)}${schedule.installEnd && schedule.installEnd !== schedule.installStart ? ` to ${shortDate(schedule.installEnd)}` : ''}` : 'No installation dates set.'}</p>
            {schedule.crew.length > 0 && <p>{schedule.crew.map(c => c.name).join(', ')}</p>}
            {schedule.bookings.map(b => <p key={b.id}>{when(b.startsAt)} · {b.title}</p>)}
          </> : 'Job schedule unavailable.'} />
      )}
      {adding && <AddChangeDialog jobId={jobId} money={p.money} onClose={() => setAdding(false)} />}
    </div>
  );
}

function ChangeOrderCard({ jobId, co, p, onExtend, onConvert, onRevise, proposalUrl }: {
  onConvert: (line:CoLine) => void; onRevise:() => void; onExtend: () => void; jobId: string; co: ChangeOrder; p: Permissions; proposalUrl?: string | null }) {
  const refresh = useRefresh(jobId);
  const fail = useFail();
  const [busy, setBusy] = useState(false);
  const [, navigate] = useLocation();
  const qc = useQueryClient();
  const makeProposal = async () => {
    setBusy(true);
    try {
      const r = await post<{ url: string }>(`/api/proposals/os/change-orders/${co.id}/proposal`);
      await qc.invalidateQueries({ queryKey: [`/api/proposals/os/jobs/${jobId}/change-order-proposals`] });
      navigate(r.url);
    } catch (err) { fail(err); } finally { setBusy(false); }
  };
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); await refresh(); } catch (err) { fail(err); } finally { setBusy(false); }
  };
  const editable = co.status === 'draft' && !co.fixedPrice;
  const courtesy = co.field?.kind === 'courtesy';
  const requiresReview = co.lines.some(line => line.kind !== 'note' && !line.review);
  const separateApproval = co.lines.some(line => line.kind === 'credit' || line.review?.ourMistake || (line.review && line.review.exception !== 'standard'));
  const fieldStatus = co.status === 'ready' ? 'Ready for Ben' : co.status === 'declined' ? 'Returned' :
    courtesy ? 'No charge recorded' : co.clientDeclined ? 'Client declined' : co.scopeAccepted ? 'Client signed' : co.status === 'sent' ? 'Awaiting signature' : 'Fixed price';
  const lines = co.field ? co.lines.filter(line => line.kind !== 'note') : co.lines;
  return (
    <Card density="compact" data-testid={`card-change-order-${co.seq}`}>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
        <LayoutRow>
          <CardTitle>Change order {co.seq}</CardTitle>
          <Badge variant={STATUS_VARIANT[co.status] ?? 'outline'} data-testid={`status-change-order-${co.seq}`}>{co.fixedPrice ? fieldStatus : co.status === 'sent' && !co.sentAt ? 'Link ready' : CO_STATUS_LABELS[co.status] ?? co.status}</Badge>
        </LayoutRow>
        {p.money && co.totalCents != null && <div className="text-sm font-semibold tabular-nums" data-testid={`total-change-order-${co.seq}`}>{usd(co.totalCents)}{co.unpriced ? <span className="ml-1 text-xs font-normal text-amber-700"> · {co.unpriced} to price</span> : null}</div>}
      </CardHeader>
      <CardContent className="space-y-3 p-0">
        {!co.scopeAccepted && !courtesy && co.status !== 'declined' && (
          <p className="px-4 text-[13px] text-warn">Extra work is on hold until the client signs.</p>
        )}
        {co.field && (
          <div className="space-y-1 px-4 text-sm [overflow-wrap:anywhere]">
            <p className="font-medium">{fieldKinds[co.field.kind]}{co.field.separateTrip && ' · Separate trip'}</p>
            {co.field.review && <ReviewSummary review={co.field.review} />}
            {co.field.sourceItemId && <div className="border-l-2 pl-2 text-[13px] text-muted-foreground">
              <p>Original office request</p>
              {co.sourceReview && <ReviewSummary review={co.sourceReview} />}
            </div>}
            <p className="whitespace-pre-wrap">{co.field.description}</p>
            {co.privateEquipmentCostCents !== undefined && <p className="text-[13px]">Private equipment cost · {co.privateEquipmentCostCents == null ? 'Incomplete' : usd(co.privateEquipmentCostCents)}</p>}
            {courtesy && <p className="text-small">{co.field.technicians ? `${co.field.technicians} × ${co.field.minutes} min` : `${co.field.minutes} crew minutes`} · {co.status === 'courtesy' ? 'No invoice' : 'Proposed no charge'}</p>}
            <p className="text-muted-foreground">{co.field.schedule}</p>
            {p.canFieldChange && co.field.reason && <p className="text-muted-foreground">Private note · {co.field.reason}</p>}
          </div>
        )}
        <ul className="divide-y border-y text-sm">
          {lines.map((l) => <CoLineRow onConvert={() => onConvert(l)} fixedPrice={co.fixedPrice} laborUnit={co.laborUnit} key={l.id} line={l} p={p} editable={editable} jobId={jobId} rate={co.laborRateCents} />)}
          {lines.length === 0 && <li className="px-4 py-3 text-muted-foreground">No lines.</li>}
        </ul>
        {co.decisionNote && <p className="px-4 text-xs text-muted-foreground">Ben’s note: {co.decisionNote}</p>}
        {!courtesy && !(co.fixedPrice && co.status === 'ready') && <ChangeOrderClientRow refresh={refresh} coId={co.id} seq={co.seq} status={co.status} hasLines={co.lines.length > 0}
          canSend={p.runsJobs && p.money && !(proposalUrl && co.status === 'approved')} canApprove={p.approve && p.money && !proposalUrl && !separateApproval && !requiresReview && !co.fixedPrice}
          field={co.fixedPrice || co.clientSigned ? {
            signed: !!co.clientSigned, declined: !!co.clientDeclined, onExtend: p.canFieldChange ? onExtend : undefined,
          } : undefined} />}
        <div className="flex flex-wrap gap-2 px-4 pb-4">
          {co.field && (co.status === 'declined' || co.clientDeclined) && !co.revisedById &&
            <Button variant="outline" onClick={onRevise}>Revise field change</Button>}
          {co.revisedById && <p className="text-sm text-muted-foreground">A newer revision is on this job.</p>}
          {co.status === 'draft' && p.runsJobs && p.money && co.lines.length > 0 && (
            <Button disabled={busy || requiresReview || !!co.unpriced} onClick={() => act(() => post(`/api/lifecycle/change-orders/${co.id}/send`))} data-testid={`button-send-change-order-${co.seq}`}>Send to Ben for approval</Button>
          )}
          {co.status === 'ready' && p.approve && (
            <>
              <Button disabled={busy} onClick={() => act(() => post(`/api/lifecycle/change-orders/${co.id}/approve`))} data-testid={`button-approve-change-order-${co.seq}`}>{courtesy ? 'Approve no charge' : 'Approve'}</Button>
              <TextActionDialog
                title={`Send change order ${co.seq} back?`} label="What should change? (optional)" submitLabel="Send back"
                onConfirm={note => void act(() => post(`/api/lifecycle/change-orders/${co.id}/decline`, { note }))}
              >
                <Button variant="outline" disabled={busy} data-testid={`button-decline-change-order-${co.seq}`}>Send back</Button>
              </TextActionDialog>
            </>
          )}
          {co.status === 'ready' && !p.approve && <span className="text-xs text-muted-foreground">Waiting for Ben’s approval.</span>}
          {!co.fixedPrice && !proposalUrl && co.status === 'approved' && p.runsJobs && p.money && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => act(() => post(`/api/lifecycle/change-orders/${co.id}/mark-sent`))} data-testid={`button-mark-sent-change-order-${co.seq}`}>Mark sent to client</Button>
          )}
          {!co.fixedPrice && proposalUrl !== undefined && (proposalUrl || co.status === 'approved') && co.lines.length > 0 && (
            proposalUrl
              ? <Button size="sm" variant="outline" asChild><Link href={proposalUrl} data-testid={`link-co-proposal-${co.seq}`}>Open change-order proposal</Link></Button>
              : <Button size="sm" variant="outline" disabled={busy} onClick={() => void makeProposal()} data-testid={`button-co-proposal-${co.seq}`}>Make a change-order proposal</Button>
          )}
          {p.money && !courtesy && ['approved','sent'].includes(co.status) && co.lines.length > 0 && (
            <Button size="sm" variant="ghost" asChild><a href={`/api/lifecycle/change-orders/${co.id}/pdf`} target="_blank" rel="noreferrer" data-testid={`link-pdf-change-order-${co.seq}`}><FileText /> PDF</a></Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function CoLineRow({ line: l, p, editable, jobId, rate, fixedPrice, laborUnit, onConvert }: { laborUnit: ChangeLaborUnit; onConvert:() => void; fixedPrice?: boolean; line: CoLine; p: Permissions; editable: boolean; jobId: string; rate?: number }) {
  const refresh = useRefresh(jobId);
  const fail = useFail();
  const [price, setPrice] = useState(l.unitPriceCents != null ? String(l.unitPriceCents / 100) : '');
  const [editing, setEditing] = useState(false);
  const [review, setReview] = useState<ReviewDraft>(l.review ?? emptyReview);
  const [pending,setPending] = useState(false);
  const priceable = p.money && editable && (l.kind === 'scope' || l.kind === 'equipment');
  const detail = l.kind === 'labor'
    ? laborUnit === 'elapsed_crew_hour'
      ? `${l.hours ?? '?'} crew hr${rate != null ? ` at ${usd(rate)}/hr` : ''}${!fixedPrice && l.technicians ? ` · ${l.technicians} tech${l.technicians === 1 ? '' : 's'}` : ''}`
      : laborUnit === 'capped_technician_hour' && l.technicians && l.technicians > CHANGE_ORDER_TECH_CAP && p.money
        ? `${l.technicians} techs · ${CHANGE_ORDER_TECH_CAP} billed × ${l.hours ?? '?'} hr${rate != null ? ` at ${usd(rate)}/hr each` : ''}`
        : `${l.technicians ?? '?'} tech${l.technicians === 1 ? '' : 's'} × ${l.hours ?? '?'} hr${rate != null ? ` at ${usd(rate)}/hr each` : ''}`
    : l.kind === 'credit' && l.promise ? `Promised by ${l.promise.by}${l.promise.on ? ` on ${shortDate(l.promise.on)}` : ''}: ${l.promise.note}`
      : l.quantity !== 1 ? `Qty ${l.quantity}` : null;
  return (
    <li className="flex flex-wrap items-start justify-between gap-2 px-4 py-2.5" data-testid={`co-line-${l.id}`}>
      <div className="flex min-w-0 flex-[1_1_14rem] gap-3">
        {l.photoUrl && <a href={l.photoUrl} target="_blank" rel="noreferrer" className="shrink-0"><img src={l.photoUrl} alt="" className="size-12 rounded object-cover" /></a>}
        <div className="min-w-0">
          <div className="font-medium [overflow-wrap:anywhere]">{l.description}</div>
          {l.review && <ReviewSummary review={l.review} />}
          <div className="text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{[CO_KIND_LABELS[l.kind] ?? l.kind, detail, l.note, l.createdByName ? `by ${l.createdByName}` : null].filter(Boolean).join(' · ')}</div>
        </div>
      </div>
      <LayoutRow>
        {p.canFieldChange && editable && !fixedPrice && l.kind === 'scope' && l.unitPriceCents == null &&
          <Button variant="outline" onClick={onConvert}>Quote on site</Button>}
        {p.runsJobs && p.money && editable && l.kind !== 'note' && (
          <Button variant="outline" onClick={() => setEditing(true)}>{l.review ? 'Edit details' : 'Record requester'}</Button>
        )}
        {editing && <Dialog open onOpenChange={setEditing}>
          <DialogContent>
            <DialogHeader><DialogTitle>Review the change</DialogTitle><DialogDescription>{l.description}</DialogDescription></DialogHeader>
            <ReviewFields prefix="office" value={review} set={setReview} />
            <DialogFooter>
              <Button variant="outline" onClick={() => setEditing(false)}>Cancel</Button>
              <Button disabled={pending || !reviewComplete(review)} onClick={async () => {
                setPending(true);
                try { await patch(`/api/lifecycle/change-order-items/${l.id}`,{review}); await refresh(); setEditing(false); }
                catch (err) { fail(err); } finally { setPending(false); }
              }}>Save details</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>}
        {priceable && (
          <form className="flex items-center gap-1" onSubmit={async (e) => { e.preventDefault(); try { await patch(`/api/lifecycle/change-order-items/${l.id}`, { unitPriceCents: price === '' ? null : Math.round(Number(price) * 100) }); await refresh(); } catch (err) { fail(err); } }}>
            <span className="text-xs text-muted-foreground">$</span>
            <Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" density="compact" className="w-24" aria-label="Price each" data-testid={`input-price-${l.id}`} />
            <Button size="sm" variant="outline" type="submit" data-testid={`button-save-price-${l.id}`}>Save</Button>
          </form>
        )}
        {p.money && l.amountCents !== undefined && <span className="w-24 text-right tabular-nums">{l.amountCents == null ? <span className="text-xs text-amber-700">To price</span> : usd(l.amountCents)}</span>}
        {p.runsJobs && editable && (
          <Button size="icon" variant="ghost" aria-label="Remove line" onClick={async () => { if (!window.confirm('Remove this line?')) return; try { await del(`/api/lifecycle/change-order-items/${l.id}`); await refresh(); } catch (err) { fail(err); } }} data-testid={`button-remove-line-${l.id}`}><Trash2 /></Button>
        )}
      </LayoutRow>
    </li>
  );
}

/** Shrinks a phone photo to at most 1600 px (JPEG) so it uploads quickly on poor signal. */
async function shrinkPhoto(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/') || typeof createImageBitmap !== 'function') return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve) => canvas.toBlob((b) => resolve(b ?? file), 'image/jpeg', 0.82));
  } catch {
    return file;
  }
}

async function uploadPhoto(file: File): Promise<string> {
  const blob = await shrinkPhoto(file);
  const res = await fetch('/api/files?module=projects&entity=change_order_item', {
    method: 'POST', credentials: 'same-origin', body: blob,
    headers: { 'Content-Type': blob.type || 'image/jpeg', 'X-Filename': encodeURIComponent(file.name || 'photo.jpg') },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'The photo did not upload.');
  return data.id as string;
}

export function AddChangeDialog({ jobId, money, onClose }: { jobId: string; money: boolean; onClose: () => void }) {
  const refresh = useRefresh(jobId);
  const fail = useFail();
  const { toast } = useToast();
  const [kind, setKind] = useState('scope');
  const [review,setReview] = useState<ReviewDraft>(emptyReview);
  const [description, setDescription] = useState('');
  const [note, setNote] = useState('');
  const [qty, setQty] = useState('1');
  const [price, setPrice] = useState('');
  // My Day shares this dialog and needs the same billing basis as the job page.
  const orders = useQuery<{ changeOrders: ChangeOrder[] }>({
    queryKey: [`/api/lifecycle/jobs/${jobId}/change-orders`], enabled: kind === 'labor',
  });
  const draft = orders.data?.changeOrders.find(co => co.status === 'draft' && !co.fixedPrice);
  const unit = draft?.laborUnit ?? 'capped_technician_hour';
  const crew = unit === 'elapsed_crew_hour';
  const rate = draft?.laborRateCents ?? CHANGE_ORDER_TECH_RATE_CENTS;
  const [techs, setTechs] = useState('');
  const technicians = technicianCount(techs);
  const missingCount = !technicians && (!crew || !!techs);
  const [hours, setHours] = useState('');
  const [credit, setCredit] = useState('');
  const [promiseNote, setPromiseNote] = useState('');
  const [promisedBy, setPromisedBy] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const kinds = money ? ['scope', 'equipment', 'labor', 'credit', 'note'] : ['scope', 'labor', 'note'];
  const save = async () => {
    setBusy(true);
    try {
      const photoFileId = photo ? await uploadPhoto(photo) : undefined;
      const body: Record<string, unknown> = { kind, description, ...(reviewComplete(review) && { review }), note: note || undefined, photoFileId };
      if (kind === 'equipment' || kind === 'scope') { body.quantity = Number(qty) || 1; if (money && price) body.unitPriceCents = Math.round(Number(price) * 100); }
      if (kind === 'labor') { body.technicians = technicians; body.hours = Number(hours) || undefined; }
      if (kind === 'credit') { body.creditCents = Math.round(Number(credit) * 100); body.promiseNote = promiseNote; body.promisedBy = promisedBy; }
      const res = await post<{ seq: number; deduped: boolean }>(`/api/lifecycle/jobs/${jobId}/change-orders/items`, body);
      toast({ title: res.deduped ? 'Already on the change order' : `Added to change order ${res.seq}` });
      await refresh();
      onClose();
    } catch (err) { fail(err); } finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent viewport="small" className="gap-3 overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add-on or scope change</DialogTitle>
          <DialogDescription>
            {kind !== 'labor' ? (money ? 'Goes on this job’s change-order draft.' : 'Add a photo and a note. The office prices it.')
              : orders.isError ? 'Reopen this form to check the labor rate.'
              : !orders.data ? 'Checking draft…'
              : crew ? (money ? `${usd(rate)}/hr for the whole crew.` : 'Enter elapsed time once for the crew.')
              : !money ? 'Count everyone who worked. Enter hours per tech.'
              : unit === 'capped_technician_hour' ? `${usd(rate)}/hr per tech. Up to ${CHANGE_ORDER_TECH_CAP} billed.`
              : `This draft uses ${usd(rate)}/hr per technician.`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <FieldStack>
            <Label htmlFor="co-kind">What kind</Label>
            <ChoiceField id="co-kind" className="w-full" value={kind} onChange={(e) => setKind(e.target.value)} data-testid="select-co-kind">
              {kinds.map((k) => <option key={k} value={k}>{CO_KIND_LABELS[k]}</option>)}
            </ChoiceField>
          </FieldStack>
          <FieldStack><Label htmlFor="co-desc">What changed</Label><Input id="co-desc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. TV on the patio wall" data-testid="input-co-description" /></FieldStack>
          {(kind === 'scope' || kind === 'equipment') && (
            <div className="grid grid-cols-2 gap-3">
              <FieldStack><Label htmlFor="co-qty">Quantity</Label><Input id="co-qty" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} data-testid="input-co-qty" /></FieldStack>
              {money && <FieldStack><Label htmlFor="co-price">Price each ($)</Label><Input id="co-price" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} data-testid="input-co-price" /></FieldStack>}
            </div>
          )}
          {kind === 'labor' && (
            <div className="grid grid-cols-2 gap-3">
              <FieldStack>
                <Label htmlFor="co-techs">Technicians</Label>
                <Input id="co-techs" inputMode="numeric" required={!crew} placeholder={crew ? 'Optional' : '1–20'} value={techs} onChange={(e) => setTechs(e.target.value)} data-testid="input-co-techs" />
                {techs && missingCount && <p className="text-small text-destructive">Enter 1 to 20.</p>}
              </FieldStack>
              <FieldStack><Label htmlFor="co-hours">{crew ? 'Crew hours' : 'Hours each'}</Label><Input id="co-hours" inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} data-testid="input-co-hours" /></FieldStack>
            </div>
          )}
          {kind === 'credit' && (
            <>
              <FieldStack><Label htmlFor="co-credit">Credit ($)</Label><Input id="co-credit" inputMode="decimal" value={credit} onChange={(e) => setCredit(e.target.value)} data-testid="input-co-credit" /></FieldStack>
              <FieldStack><Label htmlFor="co-promise">What was promised</Label><Input id="co-promise" value={promiseNote} onChange={(e) => setPromiseNote(e.target.value)} data-testid="input-co-promise" /></FieldStack>
              <FieldStack><Label htmlFor="co-promised-by">Promised by</Label><Input id="co-promised-by" value={promisedBy} onChange={(e) => setPromisedBy(e.target.value)} data-testid="input-co-promised-by" /></FieldStack>
            </>
          )}
          {kind !== 'note' && <details>
            <DisclosureSummary className="text-brand-ink">Requester and cause</DisclosureSummary>
            <ReviewFields prefix="capture" value={review} set={setReview} />
            <p className="mt-1 text-[13px] text-muted-foreground">If unknown, leave these for the office to verify before approval.</p>
          </details>}
          <FieldStack><Label htmlFor="co-note">Note</Label><Textarea id="co-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} data-testid="input-co-note" /></FieldStack>
          <div>
            <Input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} data-testid="input-co-photo" />
            <Button type="button" variant="outline" onClick={() => fileRef.current?.click()} data-testid="button-co-photo"><Camera /> {photo ? 'Change photo' : 'Add a photo'}</Button>
            {photo && <span className="ml-2 text-xs text-muted-foreground">{photo.name}</span>}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={busy || !description.trim() || (kind === 'labor' && (!orders.data || orders.isError || missingCount))} data-testid="button-save-change">{busy ? 'Saving…' : 'Add'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------- Daily reports (LIF-060..065) ----------

export { DailyReportsTab, DailyReportForm } from './daily-reports';

// ---------- Logins (LIF-080..083) ----------

export function LoginsList({ jobId, logins, canEdit, canReveal }: { jobId: string; logins: Login[]; canEdit?: boolean; canReveal: boolean }) {
  const refresh = useRefresh(jobId);
  const fail = useFail();
  const { toast } = useToast();
  const [shown, setShown] = useState<Record<string, { username: string; password: string; notes: string }>>({});
  // A temporary value is cleared as soon as the user leaves the page or
  // the form expires, and after one minute of viewing.
  const clearTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = clearTimers.current;
    const conceal = () => { if (document.hidden) setShown({}); };
    document.addEventListener('visibilitychange',conceal);
    return () => {
      document.removeEventListener('visibilitychange',conceal);
      timers.forEach(timer => clearTimeout(timer));
      timers.clear();
    };
  }, [jobId]);
  const reveal = async (id: string) => {
    if (shown[id]) { setShown(({ [id]: _, ...rest }) => rest); return; }
    try {
      const s = await post<{ username: string; password: string; notes: string; expiresAt:string|null }>(`/api/lifecycle/jobs/${jobId}/logins/${id}/reveal`);
      if (s.expiresAt) {
        const remaining = Date.parse(s.expiresAt) - Date.now();
        if (remaining <= 0 || document.hidden) return;
        clearTimeout(clearTimers.current.get(id));
        clearTimers.current.set(id,setTimeout(() => {
          setShown(({ [id]: _, ...rest }) => rest);
          clearTimers.current.delete(id);
        }, Math.min(remaining,60_000)));
      }
      setShown((x) => ({ ...x, [id]: s }));
    } catch (err) { fail(err); }
  };
  const copy = async (v: string) => { try { await navigator.clipboard.writeText(v); toast({ title: 'Copied' }); } catch { /* clipboard blocked */ } };
  if (!logins.length) return <p className="text-sm text-muted-foreground">No logins saved for this job.</p>;
  return (
    <ul className="divide-y rounded-md border text-sm" data-testid="list-logins">
      {logins.map((l) => (
        <li key={l.id} className="space-y-1 px-3 py-2.5" data-testid={`login-${l.id}`}>
          <div className="flex items-center justify-between gap-2">
            <LayoutRow wrap={false}><KeyRound className="size-4 shrink-0 text-muted-foreground" /><span className="truncate font-medium">{l.label}</span><Badge variant="outline" className="shrink-0">{l.kind === 'wifi' ? 'Wi-Fi' : l.kind}</Badge></LayoutRow>
            <div className="flex shrink-0 gap-1">
              {canReveal && <Button size="sm" variant="outline" onClick={() => reveal(l.id)} data-testid={`button-reveal-${l.id}`}>{shown[l.id] ? <><EyeOff /> Hide</> : <><Eye /> Show</>}</Button>}
              {canEdit && !l.expiresAt && <Button size="icon" variant="ghost" aria-label="Remove login" onClick={async () => { if (!window.confirm(`Remove “${l.label}”?`)) return; try { await del(`/api/lifecycle/jobs/${jobId}/logins/${l.id}`); await refresh(); } catch (err) { fail(err); } }}><Trash2 /></Button>}
            </div>
          </div>
          {l.expiresAt && <p className="text-xs text-muted-foreground">Temporary · expires {new Date(l.expiresAt).toLocaleString()}</p>}
          {l.url && <div className="truncate text-xs text-muted-foreground">{l.url}</div>}
          {shown[l.id] && (
            <div className="grid gap-1 rounded bg-muted/50 p-2 font-mono text-xs" data-testid={`secret-${l.id}`}>
              {shown[l.id]!.username && <div className="flex items-center justify-between gap-2"><span className="break-all">User: {shown[l.id]!.username}</span><Button size="step" variant="ghost" aria-label="Copy user" onClick={() => copy(shown[l.id]!.username)}><Copy className="size-3.5" /></Button></div>}
              {shown[l.id]!.password && <div className="flex items-center justify-between gap-2"><span className="break-all">Password: {shown[l.id]!.password}</span><Button size="step" variant="ghost" aria-label="Copy password" onClick={() => copy(shown[l.id]!.password)}><Copy className="size-3.5" /></Button></div>}
              {shown[l.id]!.notes && <div className="whitespace-pre-wrap font-sans">{shown[l.id]!.notes}</div>}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

export function LoginsTab({ jobId }: { jobId: string }) {
  const { data } = useQuery<{ logins: Login[]; canEdit: boolean; canReveal: boolean; configured: boolean }>({ queryKey: [`/api/lifecycle/jobs/${jobId}/logins`] });
  const [adding, setAdding] = useState(false);
  if (!data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  return (
    <Card density="compact">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
        <CardTitle>Logins and Wi-Fi</CardTitle>
        {data.canEdit && <Button size="sm" onClick={() => setAdding(true)} disabled={!data.configured} data-testid="button-add-login"><Plus /> Add login</Button>}
      </CardHeader>
      <CardContent className="space-y-2">
        {!data.configured && <p className="text-sm text-amber-700">Saving logins needs DATA_ENCRYPTION_KEY to be set.</p>}
        <p className="text-[13px] text-muted-foreground">Each view is recorded. Keep access details out of messages.</p>
        <LoginsList jobId={jobId} logins={data.logins} canEdit={data.canEdit} canReveal={data.canReveal} />
        {data.canEdit && data.configured && <TemporaryAccess jobId={jobId} />}
      </CardContent>
      {adding && <AddLoginDialog jobId={jobId} onClose={() => setAdding(false)} />}
    </Card>
  );
}

function AddLoginDialog({ jobId, onClose }: { jobId: string; onClose: () => void }) {
  const refresh = useRefresh(jobId);
  const fail = useFail();
  const [f, setF] = useState({ label: '', kind: 'wifi', url: '', username: '', password: '', notes: '' });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = async () => {
    try { await post(`/api/lifecycle/jobs/${jobId}/logins`, { ...f, url: f.url || null }); await refresh(); onClose(); } catch (err) { fail(err); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent viewport="small" className="overflow-y-auto">
        <DialogHeader><DialogTitle>Add a login</DialogTitle><DialogDescription>Client Wi-Fi, app accounts and device logins for this job.</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-[1fr_8rem] gap-2">
            <FieldStack><Label htmlFor="login-label">Name</Label><Input id="login-label" value={f.label} onChange={set('label')} placeholder="Wi-Fi (main)" data-testid="input-login-label" /></FieldStack>
            <FieldStack><Label htmlFor="login-kind">Kind</Label>
              <ChoiceField id="login-kind" className="w-full" value={f.kind} onChange={set('kind')} data-testid="select-login-kind">
                <option value="wifi">Wi-Fi</option><option value="app">App account</option><option value="device">Device</option><option value="other">Other</option>
              </ChoiceField>
            </FieldStack>
          </div>
          <FieldStack><Label htmlFor="login-url">Address or app (optional)</Label><Input id="login-url" value={f.url} onChange={set('url')} /></FieldStack>
          <FieldStack><Label htmlFor="login-user">{f.kind === 'wifi' ? 'Network name' : 'Username'}</Label><Input id="login-user" value={f.username} onChange={set('username')} autoComplete="off" data-testid="input-login-username" /></FieldStack>
          <FieldStack><Label htmlFor="login-pass">Password</Label><Input id="login-pass" value={f.password} onChange={set('password')} autoComplete="new-password" data-testid="input-login-password" /></FieldStack>
          <FieldStack><Label htmlFor="login-notes">Notes</Label><Textarea id="login-notes" rows={2} value={f.notes} onChange={set('notes')} /></FieldStack>
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button onClick={save} disabled={!f.label.trim()} data-testid="button-save-login">Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
