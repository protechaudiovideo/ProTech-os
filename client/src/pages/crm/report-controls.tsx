import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, Plus, UsersRound } from 'lucide-react';
import { taskLabels, type ReportDay, type ReportIssue, type ReportPerson, type ReportSource } from '@shared/daily-reports';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { StatusBadge } from '@/components/ds';
import { ApiError, get, patch, post, put } from '@/lib/api';
import { Group } from '../grouped';
import { useAuth } from '@/hooks/use-auth';

export const reportUrl = (jobId: string) => '/api/lifecycle/jobs/' + jobId + '/daily-reports';
export const dayLabel = (date: string) => new Date(date + 'T12:00:00').toLocaleDateString('en-US', {
  weekday: 'short', month: 'short', day: 'numeric',
});
export const saveError = (err: unknown) => err instanceof ApiError ? err.message : 'Check the connection and try again. Your changes are still here.';

export function useReportDay(jobId: string, date?: string) {
  const { user } = useAuth();
  const url = reportUrl(jobId) + '/day' + (date ? '?date=' + date : '');
  return useQuery<ReportDay>({
    queryKey: [url, user?.id], queryFn: () => get(url), enabled: !!user, staleTime: 0, gcTime: 0,
  });
}

export function useReportRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ predicate: q => {
    const key = String(q.queryKey[0]);
    return key.startsWith('/api/lifecycle/') || key.startsWith('/api/jobs/') || key.startsWith('/api/today');
  } });
}

export function useReportAction() {
  const refresh = useReportRefresh();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(work: () => Promise<unknown>, done?: () => void) {
    setBusy(true);
    setError('');
    try {
      await work();
      await refresh();
      done?.();
    } catch (err) {
      setError(saveError(err));
      if (err instanceof ApiError && err.status === 409) await refresh();
    } finally { setBusy(false); }
  }
  return { busy, error, run };
}

export function LeadPicker({ day }: { day: ReportDay }) {
  const [editing, setEditing] = useState(!day.lead);
  const [checked, setChecked] = useState(day.attendees.length ? day.attendees.map(p => p.id)
    : day.people.filter(p => day.scheduled.includes(p.id)).map(p => p.id));
  const [selected, setSelected] = useState(day.lead?.id ?? '');
  const { busy, error, run } = useReportAction();
  const attendees = day.people.filter(p => checked.includes(p.id));
  const managers = attendees.filter(p => p.manager);
  const candidates = managers.length ? managers : attendees;
  const leadId = candidates.length === 1 ? candidates[0]!.id : candidates.some(p => p.id === selected) ? selected : '';
  if (!day.canManage || day.filed) return null;
  if (!editing) return <Button className="min-h-11" variant="outline" onClick={() => setEditing(true)}>
    <UsersRound /> Change crew or lead
  </Button>;
  return <div className="space-y-3">
    <fieldset className="min-w-0">
      <legend className="text-body-strong">Who was on site?</legend>
      <p className="mb-1 text-small text-ink-muted">Check actual attendance for this job only. An on-site project manager leads.</p>
      {day.people.map(p => <label key={p.id} className="flex min-h-11 items-center gap-2.5 border-b border-line">
        <Checkbox checked={checked.includes(p.id)} disabled={busy}
          onCheckedChange={value => setChecked(old => value ? [...old, p.id] : old.filter(id => id !== p.id))} />
        <span className="min-w-0 break-words text-body">{p.name}</span>
        {p.manager && <StatusBadge dot={false}>PM</StatusBadge>}
      </label>)}
    </fieldset>
    <label className="block space-y-1 text-small font-medium">Report lead
      <select className="block min-h-11 w-full rounded-xl border border-input bg-background px-3" data-testid="report-lead"
        value={leadId} disabled={busy} onChange={e => setSelected(e.target.value)}>
        <option value="">Choose someone on site</option>
        {candidates.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>
    {error && <p role="alert" className="text-small text-danger">{error}</p>}
    <div className="flex flex-wrap gap-2">
      {day.lead && <Button className="min-h-11" variant="outline" onClick={() => setEditing(false)}>Cancel</Button>}
      <Button disabled={busy || !leadId} className="min-h-11" data-testid="confirm-lead" onClick={() => run(
        () => put(reportUrl(day.jobId) + '/lead', { revision: day.revision, date: day.date, attendeeIds: checked, leadId }),
        () => setEditing(false),
      )}>{busy ? 'Saving…' : 'Confirm crew and lead'}</Button>
    </div>
  </div>;
}

export function CrewNotes({ day }: { day: ReportDay }) {
  const [adding, setAdding] = useState(!day.canFile);
  const [text, setText] = useState('');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const { busy, error, run } = useReportAction();
  return <section className="space-y-2" aria-label="Crew notes">
    {!!day.notes.length && <h3 className="text-body-strong">Crew notes</h3>}
    {day.notes.map(note => <div className="rounded-lg bg-surface-sunk px-3 py-2" key={note.id}>
      <p className="text-small font-medium">{note.authorName} · {new Date(note.createdAt).toLocaleTimeString('en-US', {
        hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York',
      })}{day.filed && !day.report?.review?.noteIds.includes(note.id) ? ' · Added after filing' : ''}</p>
      <p className="whitespace-pre-wrap break-words text-body">{note.text}</p>
    </div>)}
    {!adding ? <Button variant="ghost" className="min-h-11" onClick={() => setAdding(true)}><Plus /> Add a crew note</Button>
      : <div className="space-y-2">
        <label className="block space-y-1 text-small font-medium">Your crew note
          <Textarea value={text} maxLength={5000} rows={3} data-testid="crew-note" disabled={busy}
            placeholder="What should the lead know?" onChange={e => setText(e.target.value)} />
        </label>
        <p className="text-small text-ink-muted">Your name stays with your note. The lead files the report.</p>
        {error && <p role="alert" className="text-small text-danger">{error}</p>}
        <Button variant={day.canFile || (day.canManage && !day.lead) ? 'secondary' : 'default'} className="min-h-11"
          disabled={busy || !text.trim()} data-testid="save-crew-note" onClick={() => run(
            () => post(reportUrl(day.jobId) + '/notes', { date: day.date, text, requestId }),
            () => { setText(''); setAdding(false); setRequestId(crypto.randomUUID()); },
          )}>{busy ? 'Saving…' : 'Save note'}</Button>
      </div>}
  </section>;
}

export type Assigned = { ownerId: string; dueDate: string };
export function Assignment({ value, people, change, label = 'Follow-up' }: {
  value: Assigned; people: ReportPerson[]; change: (a: Assigned) => void; label?: string;
}) {
  const owner = people.find(p => p.id === value.ownerId)?.name;
  return <details className="min-w-0 text-small">
    <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-brand">
      <span className="min-w-0 break-words">{label} · {owner ?? 'Choose owner'} · {value.dueDate ? dayLabel(value.dueDate) : 'Choose date'}</span>
      <ChevronDown className="size-4 shrink-0" />
    </summary>
    <div className="grid min-w-0 gap-2 pb-2 sm:grid-cols-2">
      <label className="block min-w-0 space-y-1">Owner
        <select className="block min-h-11 w-full rounded-xl border border-input bg-background px-3" value={value.ownerId}
          onChange={e => change({ ...value, ownerId: e.target.value })}>
          {!owner && <option value="">Choose owner</option>}
          {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label className="block min-w-0 space-y-1">Due date
        <Input type="date" className="min-h-11 min-w-0" required value={value.dueDate} onChange={e => change({ ...value, dueDate: e.target.value })} />
      </label>
    </div>
  </details>;
}

const sourceName = { photo:'Photo', test:'Test', drawing:'Drawing' };

export type DecisionFields = { reviewReason?: string; sourceIds?: string[] };
export function ItemDecision({ day, row, edit }: {
  day: ReportDay; row: DecisionFields & { separate?: boolean }; edit: (patch: DecisionFields) => void;
}) {
  const [open, setOpen] = useState(false);
  const { user } = useAuth();
  const url = reportUrl(day.jobId) + '/sources?date=' + day.date;
  const { data, error, isLoading } = useQuery<ReportSource[]>({
    queryKey:[url,user?.id], enabled:open, queryFn:()=>get(url), retry:false, staleTime:0, gcTime:0,
  });
  const selected = row.sourceIds ?? [];
  return <div className="space-y-2">
    <label className="block space-y-1 text-small">
      <span className="font-medium">{row.separate ? 'Why is this separate?' : 'Why is this the same item?'}</span>
      <Textarea rows={2} value={row.reviewReason ?? ''} required maxLength={240}
        placeholder={row.separate ? 'A second screen needs its own mount.' : 'Both notes refer to the living room screen.'}
        onChange={e => edit({ reviewReason:e.target.value })} />
    </label>
    <p className="text-small text-ink-muted">Only the lead and job managers see this reason.</p>
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" className="min-h-11" aria-expanded={open} onClick={()=>setOpen(!open)}>
        {open ? 'Hide evidence' : 'Link job evidence'}{selected.length ? ' · ' + selected.length : ''}
      </Button>
      {selected.length > 0 && <Button type="button" variant="ghost" className="min-h-11"
        onClick={() => edit({sourceIds:[]})}>Remove links</Button>}
    </div>
    {open && <div className="space-y-1 text-small">
      <p className="text-ink-muted">Optional · Choose up to eight sources for this day.</p>
      {error ? <p role="alert">Evidence is unavailable. You can file without links.</p>
        : isLoading ? <p role="status">Checking available evidence…</p>
        : !data?.length ? <p>No eligible sources for this day.</p>
        : data.map(source => {
          const checked = selected.includes(source.id);
          const name = sourceName[source.kind] + ' · ' + source.label;
          return <div key={source.id} className="flex items-center gap-2">
            <label className="flex min-h-11 min-w-0 flex-1 items-center gap-2">
              <Checkbox checked={checked} disabled={!checked && selected.length >= 8}
                onCheckedChange={v => edit({sourceIds:v === true ? [...selected,source.id] : selected.filter(id=>id!==source.id)})} />
              <span className="min-w-0 break-words">{name}</span>
            </label>
            <a href={source.href} target="_blank" rel="noopener noreferrer" aria-label={'Open ' + name}
              className="flex min-h-11 min-w-11 items-center justify-center text-brand underline">Open</a>
          </div>;
        })}
      {data && selected.some(id => !data.some(s => s.id === id)) &&
        <p role="alert">A linked source changed. Remove the links and choose again.</p>}
    </div>}
  </div>;
}

function IssueRow({ issue, people, showJob }: { issue: ReportIssue; people?: ReportPerson[]; showJob?: boolean }) {
  const { error, busy, run } = useReportAction();
  const [next, setNext] = useState<Assigned>({ ownerId: issue.ownerId, dueDate: issue.dueDate });
  const save = (patchData: Partial<Assigned> & { resolved?: boolean }) => run(() =>
    patch('/api/lifecycle/daily-reports/issue', { issueId: issue.id, revision: issue.revision, ...patchData }));
  return <div className="space-y-1 px-4 py-3" data-testid={'report-issue-' + issue.id}>
    <div className="flex flex-wrap items-center justify-between gap-1 text-small text-ink-muted">
      <span>{showJob && issue.jobName + ' · '}{taskLabels[issue.kind]}</span>
      {issue.resolvedAt && <StatusBadge tone="ok">Done</StatusBadge>}
    </div>
    <p className="whitespace-pre-wrap break-words text-body-strong">{issue.kind === 'part' && issue.quantity + ' × '}{issue.description}</p>
    {issue.choice && <div className="space-y-1 break-words text-small">
      <p><strong>{issue.choice.action === 'match' ? 'Matched' : 'Separate item'}</strong> · {issue.choice.reason}</p>
      {issue.choice.sources.map(s => <a className="flex min-h-11 items-center text-brand underline" key={s.id}
        href={s.href} target="_blank" rel="noopener noreferrer">{sourceName[s.kind]} · {s.label}</a>)}
    </div>}
    {issue.resolutionHold && <p className="text-small text-ink-muted">{issue.resolutionHold}</p>}
    {issue.note && <p className="break-words text-small">{issue.note}</p>}
    {people?.length && issue.canAssign && !issue.resolvedAt
      ? <Assignment label="Assigned" people={people} value={next} change={setNext} />
      : <p className="text-small text-ink-muted">{issue.ownerName} · Due {dayLabel(issue.dueDate)}</p>}
    {error && <p className="text-small text-danger" role="alert">{error}</p>}
    <div className="flex flex-wrap gap-2">
      {(next.ownerId !== issue.ownerId || next.dueDate !== issue.dueDate) &&
        <Button variant="secondary" className="min-h-11" disabled={busy || !next.dueDate} onClick={() => save(next)}>Save assignment</Button>}
      {issue.canResolve && <Button variant="outline" className="min-h-11" disabled={busy} onClick={() => save({ resolved: !issue.resolvedAt })}>
        {!issue.resolvedAt && <Check />} {issue.resolvedAt ? 'Reopen follow-up' : 'Mark follow-up done'}
      </Button>}
    </div>
  </div>;
}

export function IssueList({ issues, people, showJob }: { issues: ReportIssue[]; people?: ReportPerson[]; showJob?: boolean }) {
  if (!issues.length) return null;
  return <Group title={showJob ? 'Follow-ups' : 'Report follow-ups'} testId="report-followups">
    {issues.map(i => <IssueRow key={i.id + i.revision} issue={i} people={people} showJob={showJob} />)}
  </Group>;
}
