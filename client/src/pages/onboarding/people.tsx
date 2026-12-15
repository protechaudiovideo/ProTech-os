// People, a person's training record, practical sign-off and Reviews (ONB-070..ONB-085). Managers see everyone and
// assign paths here (Admin → Users only creates the login); mentors see the people they mentor and sign off their
// practicals. Readiness approval sits on the person's page, with what still blocks it.
import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, ClipboardCheck, Clock, ExternalLink, FileCheck, Package, ShieldAlert, ShieldCheck, UserPlus, Users, Wrench } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { BottomSheet, EmptyState, Segmented, StatusBadge } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { ACCESS_LABEL, EQUIPMENT_TYPES, ONB_PHASES, READINESS_LABEL, TRACKS, type OnbAccessState, type OnbEligibility, type OnbReadiness, type OnbSummary, type OnbTaskView } from '@shared/onboarding';
import type { OnbRubricItem } from '@shared/schema';
import { errorText, Group, Loading, OnbPage, Problem, Progress, READINESS_TONE, Row, shortDate, StepBadge, stepTone, useOnbAccess, when } from './common';
import { stepMeta } from './home';
import { ACCESS_TONE } from './learner';

const field = 'h-10 w-full rounded-lg border border-control-border bg-surface px-3 text-base text-ink md:text-sm';
const todayISO = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

function Field({ label, htmlFor, children, hint }: { label: string; htmlFor: string; children: ReactNode; hint?: string }) {
  return <div><label htmlFor={htmlFor} className="mb-1 block text-small font-medium text-ink">{label}</label>{children}{hint && <p className="mt-1 text-small text-ink-muted">{hint}</p>}</div>;
}

function useMut<T>(fn: (v: T) => Promise<unknown>, keys: string[], ok?: string) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => { await Promise.all(keys.map((k) => qc.invalidateQueries({ queryKey: [k] }))); await qc.invalidateQueries({ queryKey: ['/api/onboarding/me'] }); if (ok) toast({ title: ok }); },
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
}

// ---------------------------------------------------------------- people list

type PersonRow = {
  userId: string; name: string; roleName: string; level: string; paths: string[]; employmentType: string | null; startDate: string | null; track: string | null;
  managerName: string | null; mentorName: string | null; progress: null | { percent: number; requiredDone: number; requiredTotal: number; overdue: number; readiness: OnbReadiness };
};

export function PeoplePage() {
  const a = useOnbAccess();
  const { data, isLoading, error } = useQuery<PersonRow[]>({ queryKey: ['/api/onboarding/people'] });
  const [assigning, setAssigning] = useState<PersonRow | null>(null);
  const onPath = (data ?? []).filter((p) => p.paths.length);
  const waiting = (data ?? []).filter((p) => !p.paths.length && p.level === 'view');
  return (
    <OnbPage>
      <PageHeader title="People" description={a.manage ? 'Everyone in training, and anyone waiting for a path. Logins are made in Admin → Users.' : 'The people you mentor.'} />
      {isLoading && <Loading />}
      {error && <Problem error={error} />}
      {data && !onPath.length && !waiting.length && <EmptyState icon={Users} title="Nobody in training" description={a.manage ? 'Invite someone in Admin → Users with the Technician role, then assign a path here.' : 'People you mentor show here.'} />}
      {a.manage && waiting.length > 0 && (
        <Group title="Needs a path" testId="group-needs-path">
          {waiting.map((p) => (
            <Row key={p.userId} icon={UserPlus} tone="info" title={p.name} meta={p.roleName}
              end={<Button size="sm" onClick={() => setAssigning(p)} data-testid={`button-assign-${p.userId}`}>Assign path</Button>} />
          ))}
        </Group>
      )}
      {onPath.length > 0 && (
        <Group title="In training" testId="group-in-training">
          {onPath.map((p) => (
            <Row key={p.userId} icon={Users} tone={p.progress ? READINESS_TONE[p.progress.readiness] : 'neutral'} title={p.name}
              meta={<>{[p.paths.join(', '), p.progress?.overdue ? p.progress.overdue + ' overdue' : null].filter(Boolean).join(' · ')}
                {p.mentorName && <span className="block">Mentor · {p.mentorName}</span>}</>}
              end={p.progress && <StatusBadge tone={READINESS_TONE[p.progress.readiness]}>{p.progress.readiness === 'not_ready' ? `${p.progress.percent}%` : shortReadiness(p.progress.readiness)}</StatusBadge>}
              href={`/onboarding/people/${p.userId}`} testId={`row-person-${p.userId}`} />
          ))}
        </Group>
      )}
      {assigning && <AssignSheet person={assigning} onClose={() => setAssigning(null)} />}
    </OnbPage>
  );
}

const shortReadiness = (r: OnbReadiness) => ({ not_ready: 'In training', content_complete: 'Learning done', supervised_field_work: 'Supervised', independent_tasks: 'Independent', approval_lapsed: 'Lapsed' })[r];

type Path = { id: string; key: string; name: string; description: string | null; kind: string };

function AssignSheet({ person, onClose }: { person: { userId: string; name: string }; onClose: () => void }) {
  const paths = useQuery<Path[]>({ queryKey: ['/api/onboarding/paths'] });
  const team = useQuery<{ id: string; name: string }[]>({ queryKey: ['/api/onboarding/teammates'] });
  const [employmentType, setType] = useState<'employee' | 'contractor'>('employee');
  const [templateId, setTemplate] = useState('');
  const [startDate, setStart] = useState(todayISO());
  const [managerId, setManager] = useState('');
  const [mentorId, setMentor] = useState('');
  const [, go] = useLocation();
  const shown = (paths.data ?? []).filter((p) => (employmentType === 'contractor' ? p.key === 'contractor' || p.kind === 'refresher' : p.key !== 'contractor'));
  const chosen = shown.find((p) => p.id === templateId);
  const track = chosen?.key === 'experienced-technician' ? 'experienced' : chosen?.key === 'lead-technician' ? 'lead' : employmentType === 'contractor' ? 'contractor' : 'junior';
  const save = useMut(() => post('/api/onboarding/people/assign', {
    userId: person.userId, templateId, employmentType, learningTrack: track, jobRole: employmentType === 'contractor' ? 'Contractor' : TRACKS[track as keyof typeof TRACKS],
    startDate: startDate || null, managerId: managerId || null, mentorId: mentorId || null,
  }), ['/api/onboarding/people'], 'Path assigned');
  const others = (team.data ?? []).filter((t) => t.id !== person.userId);
  return (
    <BottomSheet open onOpenChange={(o) => !o && onClose()} title={`Assign a path to ${person.name}`} description="Their steps are set from the path as it is published today." testId="sheet-assign"
      footer={<Button className="w-full sm:w-auto" disabled={!templateId || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => { onClose(); go(`/onboarding/people/${person.userId}`); } })} data-testid="button-assign-save">Assign path</Button>}>
      <div className="space-y-3">
        <Segmented aria-label="Employee or contractor" fill value={employmentType} onChange={(v) => { setType(v); setTemplate(''); }} options={[{ value: 'employee', label: 'Employee' }, { value: 'contractor', label: 'Contractor' }]} />
        <Field label="Path" htmlFor="assign-path" hint={chosen?.description ?? undefined}>
          <select id="assign-path" className={field} value={templateId} onChange={(e) => setTemplate(e.target.value)} data-testid="select-assign-path">
            <option value="">Choose a path</option>
            {shown.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        <Field label="Start date" htmlFor="assign-start" hint="Due dates count from here.">
          <Input id="assign-start" type="date" value={startDate} onChange={(e) => setStart(e.target.value)} className="h-10 text-base md:text-sm" data-testid="input-assign-start" />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Manager" htmlFor="assign-manager">
            <select id="assign-manager" className={field} value={managerId} onChange={(e) => setManager(e.target.value)} data-testid="select-assign-manager">
              <option value="">None</option>{others.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
          <Field label="Mentor" htmlFor="assign-mentor" hint="Signs off practicals. Give them Onboarding “edit”.">
            <select id="assign-mentor" className={field} value={mentorId} onChange={(e) => setMentor(e.target.value)} data-testid="select-assign-mentor">
              <option value="">None</option>{others.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
        </div>
      </div>
    </BottomSheet>
  );
}

// ---------------------------------------------------------------- a person

type AppRow = { accessId: string; state: OnbAccessState; version: number; grantedRole: string | null; verifiedByName: string | null; name: string; adminSetupUrl: string | null; permissionLevel: string | null; verificationMethod: string | null; blocksFirstDay: boolean; moves: OnbAccessState[] };
type PersonDetail = {
  user: { id: string; name: string; email: string | null; roleName: string };
  profile: null | { employmentType: string; jobRole: string; learningTrack: string; startDate: string | null; managerName: string | null; mentorName: string | null };
  paths: Array<{ id: string; name: string; assignedByName: string | null; createdAt: string }>;
  tasks: OnbTaskView[]; summary: OnbSummary; readiness: OnbEligibility; apps: AppRow[];
  equipment: Array<{ id: string; itemType: keyof typeof EQUIPMENT_TYPES; description: string; assignedOn: string; acknowledgedAt: string | null; returnStatus: string }>;
  history: Array<{ id: string; action: string; actorName: string; reason: string | null; createdAt: string }>;
  canManage: boolean; canOverride: boolean;
};

export function PersonPage({ id }: { id: string }) {
  const url = `/api/onboarding/people/${id}`;
  const a = useOnbAccess();
  const { data, isLoading, error } = useQuery<PersonDetail>({ queryKey: [url] });
  const [view, setView] = useState<'steps' | 'tools' | 'more'>('steps');
  const [sheet, setSheet] = useState<null | { kind: 'readiness' } | { kind: 'step'; v: OnbTaskView } | { kind: 'tool'; app: AppRow } | { kind: 'equipment' }>(null);
  if (isLoading) return <OnbPage><Loading /></OnbPage>;
  if (error || !data) return <OnbPage><Problem error={error} /></OnbPage>;
  const r = data.readiness;
  const s = data.summary;
  const forManager = data.canManage;
  return (
    <OnbPage>
      <Link href="/onboarding/people" className="mb-2 inline-flex min-h-9 items-center gap-1 text-small text-brand"><ArrowLeft className="size-4" /> People</Link>
      <PageHeader
        title={data.user.name}
        description={[data.paths.map((p) => p.name).join(', ') || 'No path', data.profile?.employmentType === 'contractor' ? 'Contractor' : null, data.profile?.startDate ? `Started ${shortDate(data.profile.startDate)}` : null, data.profile?.mentorName ? `Mentor ${data.profile.mentorName}` : null, data.profile?.managerName ? `Manager ${data.profile.managerName}` : null].filter(Boolean).join(' · ')}
        stats={[{ value: s.overdue, label: 'Overdue', tone: s.overdue ? 'danger' : undefined }, { value: s.pendingVerification, label: 'To sign off', tone: s.pendingVerification ? 'warn' : undefined }]}
      />

      <section className="rounded-xl bg-surface p-4 shadow-card" data-testid="card-readiness">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <StatusBadge tone={READINESS_TONE[r.current]} testId="badge-person-readiness">{READINESS_LABEL[r.current]}</StatusBadge>
          {forManager && r.current !== 'independent_tasks' && <Button size="sm" variant={r.supervisedEligible || r.independentEligible ? 'default' : 'secondary'} onClick={() => setSheet({ kind: 'readiness' })} data-testid="button-open-readiness"><ShieldCheck /> Approve readiness</Button>}
        </div>
        <div className="mt-3"><p className="mb-1 text-small">{s.requiredDone} of {s.requiredTotal} done · {s.requiredTotal - s.requiredDone} remaining</p><Progress value={s.percent} label="Required steps done" /></div>
        <details key={view} open={view === 'steps'} className="mt-2"><summary className="min-h-10 cursor-pointer py-2 text-sm font-medium">Readiness details</summary>
        <p className="mt-2 text-small text-ink-muted">
          {r.supervisedEligible ? 'Ready to approve for supervised field work.' : `${r.supervisedBlockers.length} ${r.supervisedBlockers.length === 1 ? 'step' : 'steps'} before supervised field work.`}
          {r.supervisedEligible && !r.independentEligible ? ` ${r.independentBlockers.length} before independent work.` : ''}
        </p>
        {r.decisions.map((d) => (
          <p key={d.id} className="mt-2 rounded-lg bg-ok-soft px-3 py-2 text-small text-ink">
            <span className="font-semibold">{READINESS_LABEL[d.level as OnbReadiness]}</span>: {d.scope}{d.restrictions ? ` · Not: ${d.restrictions}` : ''} · {d.decidedByName}, {shortDate(d.decidedAt)}{d.isOverride ? ` · Override: ${d.overrideReason}` : ''}
          </p>
        ))}
        </details>
      </section>

      <Segmented className="mt-4" aria-label="Show" value={view} onChange={setView} options={[{ value: 'steps', label: 'Steps' }, ...(forManager ? [{ value: 'tools' as const, label: 'Tools', testId: 'seg-person-tools' }, { value: 'more' as const, label: 'Records', testId: 'seg-person-more' }] : [])]} />

      {view === 'steps' && Object.entries(ONB_PHASES).map(([ph, meta]) => {
        const steps = data.tasks.filter((t) => t.phase === ph);
        if (!steps.length) return null;
        return (
          <Group key={ph} title={`${meta.title} · ${steps.filter((x) => x.done && x.required).length} of ${steps.filter((x) => x.required).length}`}>
            {steps.map((v) => {
              const signoff = v.kind === 'practical' && !v.done && (a.mentor);
              const clickable = forManager || signoff;
              return (
                <Row key={v.id} title={v.title} meta={v.done ? `${stepMeta(v)}${v.completedAt ? ` · ${shortDate(v.completedAt)}` : ''}` : (v.waitingReason ?? stepMeta(v))}
                  icon={v.done ? CheckCircle2 : v.kind === 'practical' ? ClipboardCheck : v.kind === 'checkin' ? Clock : FileCheck} tone={stepTone(v)} badge={<StepBadge v={v} />}
                  href={v.kind === 'practical' && a.mentor ? `/onboarding/practicals/${v.id}` : undefined}
                  onClick={clickable && v.kind !== 'practical' && forManager ? () => setSheet({ kind: 'step', v }) : undefined}
                  testId={`person-step-${v.itemKey}`} />
              );
            })}
          </Group>
        );
      })}

      {view === 'tools' && (
        <Group testId="group-person-tools">
          {data.apps.map((app) => (
            <Row key={app.accessId} icon={Wrench} tone={ACCESS_TONE[app.state]} title={app.name} meta={[app.grantedRole ? `Given: ${app.grantedRole}` : app.permissionLevel, app.verifiedByName ? `Checked by ${app.verifiedByName}` : null].filter(Boolean).join(' · ')}
              end={<StatusBadge tone={ACCESS_TONE[app.state]}>{ACCESS_LABEL[app.state]}</StatusBadge>} onClick={() => setSheet({ kind: 'tool', app })} testId={`person-tool-${app.name.split(' ')[0]}`} />
          ))}
        </Group>
      )}

      {view === 'more' && (
        <>
          <Group title="Equipment" action={<Button variant="outline" size="sm" className="min-h-10 px-3" onClick={() => setSheet({ kind: 'equipment' })} data-testid="button-issue-equipment">Issue item</Button>}>
            {data.equipment.length ? data.equipment.map((e) => (
              <Row key={e.id} icon={Package} tone={e.acknowledgedAt ? 'ok' : 'warn'} title={e.description} meta={`${EQUIPMENT_TYPES[e.itemType]} · ${shortDate(e.assignedOn)}${e.returnStatus !== 'issued' ? ` · ${e.returnStatus}` : ''}`}
                end={<StatusBadge tone={e.acknowledgedAt ? 'ok' : 'warn'}>{e.acknowledgedAt ? 'Received' : 'Not confirmed'}</StatusBadge>} />
            )) : <li className="px-4 py-3 text-small text-ink-muted">Nothing issued.</li>}
          </Group>
          <Group title="History">
            {data.history.length ? data.history.map((h) => <Row key={h.id} title={h.action.replace(/[._]/g, ' ')} meta={`${h.actorName} · ${when(h.createdAt)}${h.reason ? ` · ${h.reason}` : ''}`} />) : <li className="px-4 py-3 text-small text-ink-muted">No history yet.</li>}
          </Group>
        </>
      )}

      {sheet?.kind === 'readiness' && <ReadinessSheet person={data} url={url} canOverride={data.canOverride} onClose={() => setSheet(null)} />}
      {sheet?.kind === 'step' && <StepSheet v={sheet.v} url={url} onClose={() => setSheet(null)} />}
      {sheet?.kind === 'tool' && <ToolSheet app={sheet.app} url={url} onClose={() => setSheet(null)} />}
      {sheet?.kind === 'equipment' && <EquipmentSheet userId={data.user.id} url={url} onClose={() => setSheet(null)} />}
    </OnbPage>
  );
}

function ReadinessSheet({ person, url, canOverride, onClose }: { person: PersonDetail; url: string; canOverride: boolean; onClose: () => void }) {
  const r = person.readiness;
  const [level, setLevel] = useState<'supervised_field_work' | 'independent_tasks'>(r.current === 'supervised_field_work' ? 'independent_tasks' : 'supervised_field_work');
  const [scope, setScope] = useState('');
  const [restrictions, setRestrictions] = useState('');
  const [reason, setReason] = useState('');
  const eligible = level === 'supervised_field_work' ? r.supervisedEligible : r.independentEligible;
  const blockers = level === 'supervised_field_work' ? r.supervisedBlockers : r.independentBlockers;
  const save = useMut(() => post(`/api/onboarding/people/${person.user.id}/readiness`, { level, scope, restrictions: restrictions || null, override: !eligible, overrideReason: eligible ? null : reason }), [url, '/api/onboarding/people'], 'Readiness approved');
  return (
    <BottomSheet open onOpenChange={(o) => !o && onClose()} title={!eligible && canOverride ? "Override readiness requirements" : "Approve readiness"} description={person.user.name} testId="sheet-readiness"
      footer={<Button className="w-full sm:w-auto" disabled={scope.trim().length < 10 || (!eligible && (!canOverride || reason.trim().length < 15)) || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })} data-testid="button-approve-readiness">{eligible ? 'Approve' : 'Approve with override'}</Button>}>
      <div className="space-y-3">
        <Segmented aria-label="Level" fill value={level} onChange={setLevel} options={[{ value: 'supervised_field_work', label: 'Supervised' }, { value: 'independent_tasks', label: 'Independent' }]} />
        {eligible ? <p className="rounded-lg bg-ok-soft px-3 py-2 text-small">Every requirement is met.</p> : (
          <div id="ready-blockers" className="rounded-lg bg-warn-soft px-3 py-2 text-small">
            <p className="font-semibold">Still to do ({blockers.length})</p>
            <ul className="mt-1 list-disc pl-5">{blockers.slice(0, 8).map((b) => <li key={b.label}>{b.label}</li>)}{blockers.length > 8 && <li>and {blockers.length - 8} more</li>}</ul>
          </div>
        )}
        <Field label="What they may do (scope)" hint="At least 10 characters." htmlFor="ready-scope"><Textarea id="ready-scope" rows={2} value={scope} onChange={(e) => setScope(e.target.value)} placeholder="Prewire and TV mounting with a lead on site" className="text-base md:text-sm" data-testid="input-readiness-scope" /></Field>
        <Field label="Restrictions (optional)" htmlFor="ready-restr"><Input id="ready-restr" value={restrictions} onChange={(e) => setRestrictions(e.target.value)} placeholder="No ladder work above 8 ft" className="h-10 text-base md:text-sm" /></Field>
        {!eligible && (canOverride
          ? <Field label="Why approve before every requirement is met?" htmlFor="ready-reason" hint="At least 15 characters. Recorded in the audit trail."><Textarea aria-describedby="ready-blockers" id="ready-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className="text-base md:text-sm" data-testid="input-override-reason" /></Field>
          : <p className="text-small text-ink-muted">Only an admin can approve before every requirement is met.</p>)}
      </div>
    </BottomSheet>
  );
}

function StepSheet({ v, url, onClose }: { v: OnbTaskView; url: string; onClose: () => void }) {
  const [note, setNote] = useState('');
  const keys = [url, '/api/onboarding/reviews'];
  const confirm = useMut(() => post(`/api/onboarding/tasks/${v.id}/confirm`, { note: note || null }), keys, 'Done');
  const na = useMut(() => post(`/api/onboarding/tasks/${v.id}/not-applicable`, { reason: note }), keys, 'Marked not needed');
  const reopen = useMut(() => post(`/api/onboarding/tasks/${v.id}/reopen`, { reason: note }), keys, 'Reopened');
  const canConfirm = !v.done && (v.kind === 'checkin' || (v.kind === 'external_doc' && v.status === 'pending_verification'));
  return (
    <BottomSheet open onOpenChange={(o) => !o && onClose()} title={v.title} description={stepMeta(v)} testId="sheet-step">
      <div className="space-y-3">
        {v.waitingReason && !v.done && <p className="text-small text-ink-muted">{v.waitingReason}</p>}
        <Field label={v.done ? 'Why reopen it?' : 'Note'} htmlFor="step-note"><Input id="step-note" value={note} onChange={(e) => setNote(e.target.value)} className="h-10 text-base md:text-sm" data-testid="input-step-note" /></Field>
        <div className="flex flex-wrap gap-2">
          {canConfirm && <Button size="sm" onClick={() => confirm.mutate(undefined, { onSuccess: onClose })} data-testid="button-step-confirm">{v.kind === 'checkin' ? 'Check-in held' : 'Confirm it’s done'}</Button>}
          {!v.done && v.kind !== 'app_access' && <Button size="sm" variant="outline" disabled={note.trim().length < 5} onClick={() => na.mutate(undefined, { onSuccess: onClose })} data-testid="button-step-na">Not needed</Button>}
          {v.done && v.kind !== 'app_access' && <Button size="sm" variant="destructive" disabled={note.trim().length < 5} onClick={() => reopen.mutate(undefined, { onSuccess: onClose })} data-testid="button-step-reopen">Reopen</Button>}
        </div>
        {v.kind === 'app_access' && <p className="text-small text-ink-muted">Change this on the Tools tab.</p>}
      </div>
    </BottomSheet>
  );
}

const MOVE_LABEL: Partial<Record<OnbAccessState, string>> = { invitation_sent: 'Invitation sent', verified: 'Verify access', blocked: 'Blocked', not_required: 'Not needed', revoked: 'Removed', requested: 'Requested', not_requested: 'Reset' };

function ToolSheet({ app, url, onClose }: { app: AppRow; url: string; onClose: () => void }) {
  const [to, setTo] = useState<OnbAccessState | null>(null);
  const [method, setMethod] = useState('manager_confirmation');
  const [role, setRole] = useState(app.permissionLevel ?? '');
  const [note, setNote] = useState('');
  const save = useMut(() => post(`/api/onboarding/access/${app.accessId}`, { to, method: to === 'verified' ? method : undefined, grantedRole: to === 'verified' ? role : undefined, note: note || undefined, expectedVersion: app.version }), [url, '/api/onboarding/reviews'], 'Saved');
  return (
    <BottomSheet open onOpenChange={(o) => !o && onClose()} title={app.name} description={`Now: ${ACCESS_LABEL[app.state]}`} testId="sheet-tool"
      footer={to && <Button className="w-full sm:w-auto" disabled={save.isPending || (to === 'verified' && !role.trim()) || (['blocked', 'not_required', 'revoked'].includes(to) && !note.trim())} onClick={() => save.mutate(undefined, { onSuccess: onClose })} data-testid="button-tool-save">Save</Button>}>
      <div className="space-y-3">
        {app.adminSetupUrl && <a href={app.adminSetupUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-small text-brand"><ExternalLink className="size-4" /> Open the admin console</a>}
        {app.verificationMethod && <p className="text-small text-ink-muted">How to check: {app.verificationMethod}</p>}
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Change to">
          {app.moves.map((m) => (
            <button key={m} type="button" role="radio" aria-checked={to === m} onClick={() => setTo(m)} className={cn('min-h-9 rounded-full px-3 text-[14px]', to === m ? 'bg-brand text-white dark:text-ink' : 'bg-surface-sunk text-ink')} data-testid={`move-${m}`}>{MOVE_LABEL[m] ?? ACCESS_LABEL[m]}</button>
          ))}
        </div>
        {to === 'verified' && (
          <>
            <Field label="How you checked" htmlFor="tool-method">
              <select id="tool-method" className={field} value={method} onChange={(e) => setMethod(e.target.value)} data-testid="select-verify-method">
                <option value="manager_confirmation">I saw them signed in</option>
                <option value="provider_lookup">Checked the admin console</option>
                <option value="access_check">They opened what they need</option>
              </select>
            </Field>
            <Field label="Permission level given" htmlFor="tool-role"><Input id="tool-role" value={role} onChange={(e) => setRole(e.target.value)} className="h-10 text-base md:text-sm" data-testid="input-granted-role" /></Field>
          </>
        )}
        {to && to !== 'verified' && <Field label={['blocked', 'not_required', 'revoked'].includes(to) ? 'Reason' : 'Note (optional)'} htmlFor="tool-note"><Input id="tool-note" value={note} onChange={(e) => setNote(e.target.value)} className="h-10 text-base md:text-sm" data-testid="input-tool-note" /></Field>}
      </div>
    </BottomSheet>
  );
}

function EquipmentSheet({ userId, url, onClose }: { userId: string; url: string; onClose: () => void }) {
  const [itemType, setType] = useState<keyof typeof EQUIPMENT_TYPES>('tool');
  const [description, setDesc] = useState('');
  const [reference, setRef] = useState('');
  const save = useMut(() => post('/api/onboarding/equipment', { userId, itemType, description, reference: reference || null, condition: 'good' }), [url], 'Issued');
  return (
    <BottomSheet open onOpenChange={(o) => !o && onClose()} title="Issue an item" description="They confirm it on their phone. Never record access codes." testId="sheet-equipment"
      footer={<Button className="w-full sm:w-auto" disabled={description.trim().length < 2 || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })} data-testid="button-equipment-save">Issue</Button>}>
      <div className="space-y-3">
        <Field label="Type" htmlFor="eq-type"><select id="eq-type" className={field} value={itemType} onChange={(e) => setType(e.target.value as keyof typeof EQUIPMENT_TYPES)}>{Object.entries(EQUIPMENT_TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Item" htmlFor="eq-desc"><Input id="eq-desc" value={description} onChange={(e) => setDesc(e.target.value)} placeholder="DeWalt drill kit" className="h-10 text-base md:text-sm" data-testid="input-equipment-desc" /></Field>
        <Field label="Serial or tag (optional)" htmlFor="eq-ref"><Input id="eq-ref" value={reference} onChange={(e) => setRef(e.target.value)} className="h-10 text-base md:text-sm" /></Field>
      </div>
    </BottomSheet>
  );
}

// ---------------------------------------------------------------- practical sign-off

type PracticalData = {
  task: { id: string; title: string; status: string; userId: string; trainee: string };
  content: null | { title: string; summary: string | null; rubric: OnbRubricItem[] };
  submissions: Array<{ id: string; body: string; evidenceUrl: string | null; status: string; createdAt: string; reviewNote: string | null }>;
  history: Array<{ id: string; assessorName: string; method: string; result: string; comments: string | null; assessedOn: string }>;
};

export function PracticalPage({ id }: { id: string }) {
  const url = `/api/onboarding/practicals/${id}`;
  const { data, isLoading, error } = useQuery<PracticalData>({ queryKey: [url] });
  const [rubric, setRubric] = useState<Record<string, 'met' | 'not_met' | 'na'>>({});
  const [method, setMethod] = useState<'observed' | 'self_attestation'>('observed');
  const [comments, setComments] = useState('');
  const [assessedOn, setOn] = useState(todayISO());
  const [, go] = useLocation();
  const save = useMut((result: 'pass' | 'needs_work') => post(url, { method, result, rubric, comments, assessedOn }), [url, '/api/onboarding/reviews'], 'Recorded');
  if (isLoading) return <OnbPage><Loading /></OnbPage>;
  if (error || !data) return <OnbPage><Problem error={error} /></OnbPage>;
  const items = data.content?.rubric ?? [];
  const rated = items.every((r) => rubric[r.id]);
  const criticalOk = items.every((r) => !r.critical || rubric[r.id] === 'met');
  const done = data.task.status === 'completed';
  return (
    <OnbPage>
      <Link href={`/onboarding/people/${data.task.userId}`} className="mb-2 inline-flex min-h-9 items-center gap-1 text-small text-brand"><ArrowLeft className="size-4" /> {data.task.trainee}</Link>
      <PageHeader title={data.task.title} description={`Practical · ${data.task.trainee}`} actions={done ? <StatusBadge tone="ok">Signed off</StatusBadge> : undefined} />
      {data.submissions.length > 0 && (
        <Group title="What they sent">
          {data.submissions.map((s) => (
            <li key={s.id} className="px-4 py-3">
              <p className="text-small text-ink-muted">{when(s.createdAt)} · {s.status}</p>
              <p className="whitespace-pre-wrap break-words text-body">{s.body}</p>
              {s.evidenceUrl && <a href={s.evidenceUrl} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-small text-brand"><ExternalLink className="size-3.5" /> Evidence</a>}
            </li>
          ))}
        </Group>
      )}
      {!done && (
        <>
          <Group title="Rubric" testId="group-rubric">
            {items.map((r) => (
              <li key={r.id} className="px-4 py-2.5">
                <p className="flex items-start gap-2 text-body">{r.critical && <ShieldAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-label="Critical" />}<span>{r.text}{r.critical && <strong className="ml-1 text-sm text-danger">Required</strong>}</span></p>
                <Segmented className="mt-1.5 [&_button[aria-pressed=true]]:text-brand-ink [&_button[aria-pressed=true]]:ring-1 [&_button[aria-pressed=true]]:ring-brand" aria-label={r.text} value={rubric[r.id] ?? ('' as 'met')} onChange={(v) => setRubric((x) => ({ ...x, [r.id]: v }))}
                  options={[{ value: 'met', label: 'Met', testId: `rubric-${r.id}-met` }, { value: 'not_met', label: 'Not yet', testId: `rubric-${r.id}-not_met` }, ...(r.critical ? [] : [{ value: 'na' as const, label: 'N/A' }])]} />
              </li>
            ))}
          </Group>
          <div className="mt-4 space-y-3 rounded-xl bg-surface p-4 shadow-card">
            <Segmented aria-label="How" fill value={method} onChange={setMethod} options={[{ value: 'observed', label: 'I watched them' }, { value: 'self_attestation', label: 'They told me' }]} />
            {method === 'self_attestation' && <p className="text-small text-ink-muted">Kept as evidence only: it doesn’t sign the practical off.</p>}
            <Field label="Date" htmlFor="pr-date"><Input id="pr-date" type="date" style={{ colorScheme: "light dark" }} value={assessedOn} onChange={(e) => setOn(e.target.value)} className="h-10 text-base md:text-sm" /></Field>
            <Field label="Feedback" htmlFor="pr-comments"><Textarea id="pr-comments" rows={3} value={comments} onChange={(e) => setComments(e.target.value)} className="text-base md:text-sm" data-testid="input-practical-comments" /></Field>
            <div className="flex flex-wrap gap-2">
              <Button disabled={!rated || !criticalOk || save.isPending} onClick={() => save.mutate('pass', { onSuccess: () => go(`/onboarding/people/${data.task.userId}`) })} data-testid="button-practical-pass">Pass</Button>
              <Button variant="outline" disabled={!rated || comments.trim().length < 10 || save.isPending} onClick={() => save.mutate('needs_work')} data-testid="button-practical-needs-work">Needs more practice</Button>
            </div>
            {rated && !criticalOk && <p className="text-small text-danger">A pass needs every critical item met.</p>}
          </div>
        </>
      )}
      {data.history.length > 0 && (
        <Group title="Earlier sign-offs">
          {data.history.map((h) => <Row key={h.id} title={`${h.result === 'pass' ? 'Pass' : h.result === 'fail' ? 'Fail' : 'Needs more practice'} · ${h.method === 'observed' ? 'observed' : 'self-reported'}`} meta={`${h.assessorName} · ${shortDate(h.assessedOn)}${h.comments ? ` · ${h.comments}` : ''}`} />)}
        </Group>
      )}
    </OnbPage>
  );
}

// ---------------------------------------------------------------- reviews

type Q = { id: string; kind: string; title: string; status: string; dueDate: string | null; userId: string; person: string; updatedAt: string };
type Reviews = { practicals: Q[]; paperwork: Q[]; checkins: Q[]; access: Array<{ accessId: string; state: string; userId: string; person: string; app: string; updatedAt: string }> };

export function ReviewsPage() {
  const { data, isLoading, error } = useQuery<Reviews>({ queryKey: ['/api/onboarding/reviews'] });
  const empty = data && !data.practicals.length && !data.paperwork.length && !data.checkins.length && !data.access.length;
  return (
    <OnbPage>
      <PageHeader title="Reviews" description={data ? (data.practicals.length + data.paperwork.length + data.checkins.length + data.access.length) + ' waiting · Practicals, paperwork, tool access and check-ins' : 'Checking outstanding reviews…'} />
      {isLoading && <Loading />}
      {error && <Problem error={error} />}
      {empty && <EmptyState icon={ClipboardCheck} title="Nothing to review" description="When someone sends a practical or says they can log in, it shows here." />}
      {data && !empty && (
        <details className="mb-3 rounded-xl border border-line px-3 text-sm">
          <summary className="min-h-11 cursor-pointer py-3 font-medium">What needs review?</summary>
          <dl className="space-y-2 pb-3 text-ink-muted [&_dt]:font-medium [&_dt]:text-ink">
            {data.practicals.length > 0 && <div><dt>Practicals · {data.practicals.length}</dt><dd>Score the observed task against its required criteria.</dd></div>}
            {data.access.length > 0 && <div><dt>Tool access · {data.access.length}</dt><dd>Review requests and verify access after the person reports a successful sign-in.</dd></div>}
            {data.paperwork.length > 0 && <div><dt>Paperwork · {data.paperwork.length}</dt><dd>Check the person’s record before confirming the step.</dd></div>}
            {data.checkins.length > 0 && <div><dt>Check-ins · {data.checkins.length}</dt><dd>Open the training record to see the check-in and its due date.</dd></div>}
          </dl>
        </details>
      )}
      {data && data.practicals.length > 0 && <Group title="Practicals to sign off" testId="group-review-practicals">{data.practicals.map((q) => <Row key={q.id} icon={ClipboardCheck} tone="warn" title={q.title} meta={`${q.person} · sent ${when(q.updatedAt)}`} href={`/onboarding/practicals/${q.id}`} testId={`review-practical-${q.id}`} />)}</Group>}
      {data && data.access.length > 0 && <Group title="Tool access">{data.access.map((x) => <Row key={x.accessId} icon={Wrench} tone="warn" title={`${x.app}`} meta={`${x.person} · ${x.state === 'requested' ? 'asked for access' : 'says they can log in'}`} href={`/onboarding/people/${x.userId}`} testId={`review-access-${x.accessId}`} />)}</Group>}
      {data && data.paperwork.length > 0 && <Group title="Paperwork to confirm">{data.paperwork.map((q) => <Row key={q.id} icon={FileCheck} tone="warn" title={q.title} meta={q.person} href={`/onboarding/people/${q.userId}`} />)}</Group>}
      {data && data.checkins.length > 0 && <Group title="Check-ins due">{data.checkins.map((q) => <Row key={q.id} icon={Clock} tone="info" title={q.title} meta={`${q.person}${q.dueDate ? ` · ${shortDate(q.dueDate)}` : ''}`} href={`/onboarding/people/${q.userId}`} />)}</Group>}
    </OnbPage>
  );
}

