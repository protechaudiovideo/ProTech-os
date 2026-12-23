import { useEffect, useState } from 'react';
import { privateReportCopy, type ReportCopy } from './private-report';
import { Plus, Trash2 } from 'lucide-react';
import {
  needsFollowUp, reportItemName, reportChecks, reportQuestions, taskLabels, type DailyReportInput, type ReportAnswer,
  type ReportCheck, type ReportDay, type ReportDecisions, type ReportText,
} from '@shared/daily-reports';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { post } from '@/lib/api';
import { Assignment, ItemDecision, type Assigned, type DecisionFields, reportUrl, useReportAction } from './report-controls';

type FollowKind = keyof NonNullable<DailyReportInput['followUp']>;
type Line = Assigned & DecisionFields & {
  text: string; quantity: string; note: string; separate?: boolean; issueId?: string;
  match?: { id: string; version: string };
};
type LineField = 'toOrder' | 'scopeChanges';
type Draft = {
  revision: number; priorUpdate?: string; draftId?: string; sections: ReportText; decisions: Partial<ReportDecisions>;
  followUp: Partial<Record<FollowKind, Assigned>>; toOrder: Line[]; scopeChanges: Line[]; withdrawn: string[];
};

function defaults(day: ReportDay): Assigned {
  const d = new Date(day.date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate()+1);
  return { ownerId: day.lead!.id, dueDate: d.toISOString().slice(0,10) };
}

function initial(day: ReportDay, manual = false): Draft {
  const source = day.report ?? (manual ? null : day.draft);
  const followUp: Draft['followUp'] = {};
  const assignment = (issueId?: string): Assigned => {
    const existing = day.issues.find(i => i.id === issueId);
    return existing ? { ownerId: existing.ownerId, dueDate: existing.dueDate } : defaults(day);
  };
  for (const issue of day.issues) {
    if (day.report?.review?.issueIds.includes(issue.id) && issue.kind !== 'part' && issue.kind !== 'scope')
      followUp[issue.kind] = assignment(issue.id);
  }
  const toLine = (row: { note?: string; issueId?: string; quantity?: number; description?: string }, text: string): Line => ({
    text, quantity: String(row.quantity ?? 1), note: row.note ?? '', issueId: row.issueId, ...assignment(row.issueId),
  });
  return {
    revision: day.revision, priorUpdate: day.report?.updatedAt, draftId: manual ? undefined : day.draft?.id,
    sections: source ? source.sections : { done: '', left: '', wentWell: '', didntGoWell: '', notes: '', changeOrders: '' },
    decisions: day.report?.review?.decisions ?? {}, followUp,
    toOrder: source ? source.toOrder.map(t => toLine(t, t.item)) : [],
    scopeChanges: source ? source.scopeChanges.map(s => toLine(s, s.description)) : [], withdrawn: [],
  };
}

function CheckAnswer({ name, title, value, change }: {
  name: ReportCheck; title: string; value?: ReportAnswer; change: (v: ReportAnswer) => void;
}) {
  return <fieldset className="space-y-2">
    <legend className="text-body-strong">{title}</legend>
    <div className="grid grid-cols-3 gap-1.5">
      {(['yes','none','unsure'] as const).map(v =>
        <Button key={v} type="button" aria-pressed={value === v} variant={value === v ? 'secondary' : 'outline'}
          className="min-h-11 px-2 aria-pressed:ring-1 aria-pressed:ring-brand" onClick={() => change(v)}
          data-testid={'report-' + name + '-' + v}>{v === 'yes' ? 'Yes' : v === 'none' ? 'None' : 'Unsure'}</Button>)}
    </div>
  </fieldset>;
}

function matches(day: ReportDay, field: LineField, row: Line) {
  const key = reportItemName(row.text);
  const kind = field === 'toOrder' ? 'part' : 'scope';
  const same = (item: { kind: string; description: string }) => item.kind === kind && reportItemName(item.description) === key;
  const issue = key ? day.issues.find(i => !i.resolvedAt && same(i)) : null;
  const options = issue || !key || row.issueId ? [] : day.openItems.filter(same);
  const confirmed = options.some(i => i.id === row.match?.id && i.version === row.match?.version && i.canLink && i.quantity === Number(row.quantity));
  return { issue, options, waiting: !!(row.match || options.length) && !row.separate && !confirmed };
}

function MatchChoice({ day, field, row, edit }: {
  day: ReportDay; field: LineField; row: Line; edit: (patch: Partial<Line>) => void;
}) {
  if (row.issueId) return null;
  const part = field === 'toOrder';
  const { issue, options, waiting } = matches(day, field, row);
  return <>
    {!row.separate && (issue || options.length > 0 || row.match) && <div className="space-y-1 rounded-lg bg-surface-sunk p-3 text-small">
      <strong>{part ? 'Already in Purchasing' : 'Already in the office draft'}</strong>
      {issue && <p>Same report issue · {issue.quantity} × {issue.description}. It stays with {issue.ownerName}.</p>}
      {options.map(item => <div key={item.id} className="space-y-1 break-words">
        <p>{item.quantity} × {item.description} · {new Date(item.createdAt).toLocaleString('en-US', {
          month:'short', day:'numeric', hour:'numeric', minute:'2-digit', timeZone:'America/New_York',
        })}</p>
        {item.canLink && item.quantity === Number(row.quantity) ?
          <Button variant="outline" className="min-h-11 max-w-full whitespace-normal" aria-pressed={row.match?.id === item.id && !waiting}
            onClick={() => edit({ match: row.match?.id === item.id && !waiting ? undefined : { id:item.id,version:item.version } })}>
            {row.match?.id === item.id && !waiting ? 'Matched · Undo' : 'Use this existing item'}
          </Button> : <p>{item.canLink ? 'The quantities differ. Check the count.' : 'Ask the office to reconcile this item.'}</p>}
      </div>)}
      {row.match && waiting && <Button variant="outline" className="min-h-11" onClick={() => edit({ match:undefined })}>Clear outdated match</Button>}
      {!waiting && !issue && <p>The original request stays unchanged. Your note stays in this report.</p>}
    </div>}
    <label className="flex min-h-11 items-center gap-2 text-small">
      <Checkbox checked={row.separate ?? false} onCheckedChange={v => edit({ separate: v === true, match:undefined })} />
      This is a separate {part ? 'request' : 'change'}, even if the name matches.
    </label>
    {(row.separate || row.match) && <ItemDecision day={day} row={row} edit={edit} />}
  </>;
}

function LineItems({ day, field, draft, change }: {
  day: ReportDay; field: LineField; draft: Draft; change: (d: Partial<Draft>) => void;
}) {
  const part = field === 'toOrder';
  const rows = draft[field];
  const yes = draft.decisions[field] === 'yes';
  const add = () => change({
    [field]: [...rows, { ...defaults(day), text: '', quantity: '1', note: '' }],
    decisions: { ...draft.decisions, [field]: 'yes' },
  });
  const edit = (index: number, patch: Partial<Line>) => change({ [field]: rows.map((r,i) => i === index ?
    { ...r, ...patch,
      ...('match' in patch || 'separate' in patch ? {reviewReason:undefined,sourceIds:undefined} : {}),
      ...(patch.text !== undefined || patch.quantity !== undefined ? {
        match:undefined, ...(!r.separate && {reviewReason:undefined,sourceIds:undefined}),
      } : {}) } : r) });
  const remove = (index: number, id?: string) => change({
    [field]: rows.filter((_,i) => index !== i), withdrawn: id ? [...draft.withdrawn,id] : draft.withdrawn,
  });
  return <>
    {rows.map((row,i) => <div key={row.issueId ?? i} className="space-y-2 rounded-xl border border-line p-3">
      <div className="flex items-end gap-2">
        <label className="block min-w-0 flex-1 space-y-1 text-small font-medium">
          {part ? 'Part' : 'What changed?'}
          <Input value={row.text} className="min-h-11" maxLength={part ? 300 : 500} onChange={e => edit(i, { text: e.target.value })}
            data-testid={(part ? 'input-to-order-' : 'input-scope-') + i} />
        </label>
        {part && <label className="block w-16 shrink-0 space-y-1 text-small font-medium">Quantity
          <Input className="min-h-11" inputMode="numeric" value={row.quantity} onChange={e => edit(i, { quantity: e.target.value })} />
        </label>}
        <Button variant="ghost" className="min-h-11 min-w-11 px-1" aria-label={'Remove ' + (part ? 'part ' : 'change ') + (i+1)}
          onClick={() => remove(i, row.issueId)}><Trash2 /></Button>
      </div>
      <label className="block space-y-1 text-small">Details (optional)
        <Input value={row.note} className="min-h-11" maxLength={part ? 500 : 1000} onChange={e => edit(i, { note: e.target.value })} />
      </label>
      <MatchChoice day={day} field={field} row={row} edit={patch => edit(i,patch)} />
      <Assignment people={day.people} value={{ ownerId: row.ownerId, dueDate: row.dueDate }} change={patch => edit(i, patch)} />
    </div>)}
    {(yes || !draft.decisions[field]) && <Button variant="ghost" className="min-h-11 text-brand" onClick={add} disabled={rows.length >= 50}
      data-testid={part ? 'button-add-to-order' : 'button-add-scope'}><Plus /> {part ? 'Add part' : 'Add scope change'}</Button>}
    {rows.length > 0 && !yes && <p className="text-small text-warn">Check these lines. Choose Yes or remove the lines first.</p>}
  </>;
}

function problem(day: ReportDay, draft: Draft) {
  const { decisions, sections } = draft;
  if (reportChecks.some(([key]) => !decisions[key])) return 'Answer all three questions before filing.';
  if (['toOrder','scopeChanges'].some(key => (decisions[key as LineField] === 'yes') !== !!draft[key as LineField].length))
    return 'Check the parts and scope lines against your answers.';
  if ((decisions.changeOrders === 'yes') !== !!sections.changeOrders.trim()) return 'Check the change order answer and details.';
  if ([...draft.toOrder, ...draft.scopeChanges].some(r => !r.text.trim() || !r.dueDate || !r.ownerId ||
    !Number.isInteger(Number(r.quantity)) || Number(r.quantity) < 1 || Number(r.quantity) > 10000))
    return 'Name each item, check the quantity, and choose an owner and date.';
  if (draft.toOrder.some(row => matches(day,'toOrder',row).waiting) || draft.scopeChanges.some(row => matches(day,'scopeChanges',row).waiting))
    return 'Check each matching item or mark it as a separate need.';
  if ([...draft.toOrder, ...draft.scopeChanges].some(row =>
    (row.match || row.separate) && (row.reviewReason?.trim().length ?? 0) < 3))
    return 'Explain each match or separate item before filing.';
  if (Object.values(draft.followUp).some(f => f && (!f.ownerId || !f.dueDate))) return 'Set a date and owner for each follow-up.';
  return '';
}

function payload(day: ReportDay, draft: Draft): DailyReportInput {
  const line = ({ ownerId, dueDate, note, issueId, separate, match, reviewReason, sourceIds }: Line) =>
    ({ ownerId, dueDate, note, issueId, separate, match, reviewReason, sourceIds });
  return {
    ...draft.sections, date: day.date, revision: draft.revision, confirmed: true, draftId: draft.draftId,
    decisions: draft.decisions as ReportDecisions, followUp: draft.followUp,
    toOrder: draft.toOrder.map(r => ({ ...line(r), item: r.text, quantity: Number(r.quantity) })),
    scopeChanges: draft.scopeChanges.map(r => ({ ...line(r), description: r.text })),
    withdrawIssueIds: draft.withdrawn,
  };
}

export function LeadForm({ day, close }: { day: ReportDay; close: () => void }) {
  const { user } = useAuth();
  const slot = ['report-v2', user?.id, day.jobId, day.date].join(':');
  const [vault, setVault] = useState<{ slot: string; key?: string; copy: ReportCopy<Draft> }>();
  useEffect(() => {
    let active = true;
    void privateReportCopy<Draft>(slot, day.pendingKey).then(copy => {
      if (active) setVault({ slot, key: day.pendingKey, copy });
    });
    return () => { active = false; };
  }, [slot, day.pendingKey]);
  if (day.lead?.id !== user?.id || vault?.slot !== slot || vault.key !== day.pendingKey)
    return <p className="text-small text-ink-muted">Opening your report…</p>;
  return <Editor key={slot} day={day} close={close} copy={vault.copy} />;
}

function Editor({ day, close, copy }: { day: ReportDay; close: () => void; copy: ReportCopy<Draft> }) {
  const { toast } = useToast();
  const [draft, setDraft] = useState(() => copy.value ?? initial(day));
  const [local, setLocal] = useState<'saved' | 'blocked' | 'unreadable' | null>(
    !copy.available ? 'blocked' : copy.unreadable ? 'unreadable' : copy.value ? 'saved' : null);
  const { run, busy, error } = useReportAction();
  function change(patch: Partial<Draft>) {
    const next = { ...draft, ...patch };
    setDraft(next);
    void copy.save(next).then(saved => setLocal(saved ? 'saved' : 'blocked'));
  }
  const sections = draft.sections;
  const decisions = draft.decisions;
  const pending = problem(day, draft);
  const stale = day.revision !== draft.revision;
  const followUp = (kind: FollowKind) => <Assignment label={taskLabels[kind]} people={day.people}
    value={draft.followUp[kind] ?? defaults(day)}
    change={v => change({ followUp: { ...draft.followUp, [kind]: v } })} />;
  const submit = () => run(() => post(reportUrl(day.jobId), payload(day, draft)), () => {
    copy.clear();
    toast({ title: day.filed ? 'Report corrected' : 'Daily report filed', description: day.jobName });
    close();
  });
  return <fieldset className="min-w-0 space-y-4" disabled={busy} data-testid="form-daily-report">
    <legend className="text-heading">{day.filed ? 'Correct report' : 'Daily report'} · {day.jobName}</legend>
    {!draft.draftId && !day.report && <p className="text-small text-ink-muted">Type or use the microphone on your keyboard. Keep prices and private account details out of the report.</p>}
    {draft.draftId && !day.report && <div className="space-y-1 rounded-lg bg-surface-sunk p-3 text-small">
      <strong>OpenAI draft</strong>
      <p>Review this job only. Check every detail and quantity before you confirm it.</p>
      <Button variant="outline" className="min-h-11" onClick={() => change(initial(day, true))}>Start with a blank form</Button>
    </div>}
    {!day.filed && !draft.draftId && day.draft && <Button variant="outline" className="min-h-11"
      onClick={() => change(initial(day))}>Load saved dictation</Button>}
    {!!day.engineering.length && <div className="rounded-lg bg-surface-sunk p-3 text-small">
      <strong>Included with your notes</strong>
      {day.engineering.map((line,i) => <p key={i}>{line}</p>)}
    </div>}
    {reportQuestions.map(([key,label]) => <div className="min-w-0" key={key}>
      <label className="block space-y-1 text-body-strong">{label}
        <Textarea rows={2} maxLength={5000} className="font-normal" data-testid={'input-report-' + key} value={sections[key]}
          onChange={e => change({ sections: { ...sections, [key]: e.target.value } })} />
      </label>
      {key === 'left' && needsFollowUp(sections.left) && followUp('work')}
      {key === 'didntGoWell' && needsFollowUp(sections.didntGoWell) && followUp('trouble')}
    </div>)}
    {reportChecks.map(([key,title]) => <section className="space-y-2 border-t border-line pt-3" key={key}>
      <CheckAnswer name={key} title={title} value={decisions[key]} change={answer => change({ decisions: { ...decisions, [key]: answer } })} />
      {key === 'changeOrders' ? <>
        {(decisions.changeOrders === 'yes' || sections.changeOrders) && <label className="block space-y-1 text-small">
          What was discussed or signed?
          <Textarea rows={2} maxLength={5000} value={sections.changeOrders} data-testid="input-report-changeOrders"
            onChange={e => change({ sections: { ...sections, changeOrders: e.target.value } })} />
        </label>}
        {(decisions.changeOrders === 'yes' || decisions.changeOrders === 'unsure') && followUp('change')}
      </> : <>
        <LineItems day={day} field={key} draft={draft} change={change} />
        {decisions[key] === 'unsure' && followUp(key === 'toOrder' ? 'parts_review' : 'scope_review')}
      </>}
    </section>)}
    <div className="space-y-2 border-t border-line pt-3 text-small text-ink-muted">
      <p>Filing sends parts to Purchasing for review and adds scope changes to an office draft. Nothing is bought, approved or sent to the client.</p>
      {!!draft.withdrawn.length && <p className="text-warn">{draft.withdrawn.length} existing item(s) will be withdrawn if still open.</p>}
      {local === 'unreadable' && <p role="alert" className="text-warn">A previous copy cannot open in this session. Start a new report or review the filed version.</p>}
      {local === 'blocked' && <p role="alert" className="text-warn">This browser cannot keep a pending copy. Keep this tab open until you file.</p>}
      {local === 'saved' && <p role="status">Pending copy saved for this sign-in and tab. Stay signed in to resume. It will not file automatically.</p>}
      {stale && <div className="space-y-2 text-warn">
        <p>The day changed. Check the current notes and report before continuing.</p>
        {draft.priorUpdate === day.report?.updatedAt && <Button className="min-h-11" variant="outline" onClick={() => change({ revision: day.revision })}>
          I checked the latest notes
        </Button>}
        <Button className="min-h-11" variant="outline" onClick={() => change(initial(day))}>Reload saved version</Button>
      </div>}
      {pending && <p>{pending}</p>}
      {error && <p className="text-danger" role="alert">{error}</p>}
    </div>
    <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
      <Button variant="outline" className="min-h-11" onClick={close}>{local === 'saved' ? 'Finish later' : 'Close'}</Button>
      <Button className="min-h-11" data-testid="button-submit-report" onClick={submit} disabled={!!pending || stale}>
        {busy ? 'Filing…' : day.filed ? 'Confirm corrections' : 'Confirm and file report'}
      </Button>
    </div>
  </fieldset>;
}
