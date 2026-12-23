import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import { CheckCircle2, Circle, ListChecks, LockKeyhole, Plus } from 'lucide-react';
import type { HandoverEvent, HandoverView, PunchItem } from '@shared/job-handover';
import { StatusBadge } from '@/components/ds/status-badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { ApiError, post } from '@/lib/api';
import { errorText, longDay, nativeSelect } from '../money/common';
import { Card, CardContent, CardHeader, CardTitle } from './light-card';
import { JobProfitReview } from './job-profit';

type Kind = HandoverEvent['kind'];
type Edit = { kind: Kind; item?: PunchItem; recovery?: true };
const labels: Record<Kind, string> = {
  programming: 'Programming check', training: 'Client training', handover: 'Client handover',
  support: 'Support handoff', debrief: 'Team debrief', punch: 'Punch item',
  resolve: 'Resolve punch item', punch_complete: 'Finish punch work', reopen: 'Correct handover',
};
const question: Record<Kind, string> = {
  programming: 'What was programmed and tested?', training: 'What did you show the client?',
  handover: 'Which tasks did the client demonstrate?', support: 'Who accepted support responsibility?',
  debrief: 'What should the next crew know?', punch: 'What needs a return visit?',
  resolve: 'What did you fix and retest?', punch_complete: '', reopen: 'What was wrong and what needs to be fixed?',
};
type EditorProps = { view: HandoverView; edit: Edit; close: () => void };

function EvidenceDialog({ view, edit: { kind, item, recovery }, close }: EditorProps) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [operationId] = useState(() => crypto.randomUUID());
  const [revision] = useState(view.revision);
  const [value, setValue] = useState((kind === 'programming' ? view.programmingSummary
    : kind === 'training' ? view.trainingSummary : kind === 'support' ? view.supportOwner
    : kind === 'punch' ? item?.action : kind === 'debrief' ? view.debrief : '') ?? '');
  const assignment = kind === 'punch' || kind === 'reopen';
  const [date, setDate] = useState((kind === 'programming' ? view.programmedOn
    : kind === 'training' ? view.trainedOn : kind === 'support' ? view.supportOn
    : assignment ? item?.dueDate ?? '' : view.today) ?? view.today);
  const [person, setPerson] = useState(item?.ownerId ?? (view.access.manager ? '' : view.access.userId));
  const [blocking, setBlocking] = useState(item?.blocking ?? (!!recovery || kind === 'reopen'));
  const [usable, setUsable] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const url = '/api/money/jobs/' + view.jobId + '/handover';
  const save = async () => {
    if (saving) return;
    const event = (): HandoverEvent => {
      switch (kind) {
        case 'programming':
        case 'training': return { kind, on: date, summary: value };
        case 'handover': return { kind, on: date, demonstration: value, usable: true };
        case 'debrief': return { kind, summary: value };
        case 'support': return { kind, on: date, owner: value };
        case 'punch': return { kind, itemId: item?.id, action: value, dueDate: date, ownerId: person, blocking };
        case 'resolve': return { kind, itemId: item!.id, on: date, summary: value };
        case 'punch_complete': return { kind, on: date };
        case 'reopen': return { kind, reason: value, ownerId: person, dueDate: date };
      }
    };
    if (kind === 'handover' && !usable) return;
    setSaving(true);
    setError('');
    try {
      const result = await post<HandoverView>(url, { revision, operationId, event: event() });
      toast({ title: labels[kind] + ' saved', description: result.siteHold ?? undefined });
      await Promise.all([
        qc.invalidateQueries({ predicate: query => /^\/api\/(money|service|lifecycle|jobs|today)/.test(String(query.queryKey[0])) }),
        qc.invalidateQueries({ queryKey: ['billing-evidence', view.jobId] }),
      ]);
      close();
    } catch (err) {
      setError(errorText(err));
      if (err instanceof ApiError && err.status === 409) void qc.invalidateQueries({ queryKey: [url] });
    } finally { setSaving(false); }
  };
  const stale = revision !== view.revision && !saving;
  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) close(); }}>
      <DialogContent data-testid="handover-dialog" data-glass-off="">
        <DialogHeader>
          <DialogTitle>{recovery ? 'Assign recovery' : labels[kind]}</DialogTitle>
          <DialogDescription>{kind === 'handover' ? 'Use the actual date the client began using the system. This becomes evidence for the signed billing terms.'
            : recovery ? 'The client cannot use the system. Assign the repair and return date. Handover waits for a successful retest.'
            : kind === 'reopen' ? 'Reopen an incorrect sign-off and assign the recovery. Existing invoices stay unchanged. Report later faults to Service.'
            : kind === 'punch_complete' ? 'Confirm that the last adjustment is complete and no work remains.'
            : kind === 'support' ? 'Record the person or team that took over. Coverage and enrollment stay separate.'
            : 'Visible to the field team. Leave out costs, prices, passwords and private links.'}</DialogDescription>
        </DialogHeader>
        <form className="grid min-w-0 gap-4" onSubmit={e => { e.preventDefault(); void save(); }}>
          {kind === 'resolve' && <p className="text-sm">{item?.action}</p>}
          {question[kind] && <div className="grid gap-1.5">
            <Label htmlFor="handover-note">{question[kind]}</Label>
            <Textarea id="handover-note" rows={3} minLength={3} required maxLength={1000} value={value} onChange={e => setValue(e.target.value)} />
          </div>}
          {kind === 'punch' && !recovery && !view.handoverOn && <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="punch-severity">Effect on the client</Label>
            <select id="punch-severity" className={nativeSelect + ' min-w-0 max-w-full'} disabled={item?.blocking}
              value={blocking ? 'blocking' : 'minor'} onChange={e => setBlocking(e.target.value === 'blocking')}>
              <option value="minor">Minor adjustment</option>
              <option value="blocking">Prevents normal use</option>
            </select>
            <p className="text-small text-ink-muted">{blocking ? 'Handover waits for a successful repair and retest.' : 'The client can use the system while this stays open.'}</p>
          </div>}
          {assignment && <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="punch-owner">Return owner</Label>
            <select className={nativeSelect + ' min-w-0 max-w-full'} id="punch-owner" required value={person} onChange={e => setPerson(e.target.value)}>
              <option value="">Choose a team member</option>
              {view.people.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
            </select>
          </div>}
          {kind !== 'debrief' && <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="handover-on">{assignment ? 'Return date' : 'Date completed'}</Label>
            <Input type="date" className="min-w-0 max-w-full" id="handover-on" required max={assignment ? undefined : view.today}
              value={date} onChange={e => setDate(e.target.value)} />
          </div>}
          {kind === 'handover' && <div className="flex items-start gap-2">
            <Checkbox id="handover-usable" checked={usable} onCheckedChange={v => setUsable(v === true)} />
            <Label htmlFor="handover-usable" className="cursor-pointer leading-5">The client was trained and can use the system independently.</Label>
          </div>}
          {(stale || error) && <p className="text-sm text-danger" role="alert">{stale ? 'Someone changed closeout. Review the latest entry before reopening this form.' : error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={close}>Cancel</Button>
            <Button type="submit" data-testid="save-handover-event" variant={kind === 'reopen' ? 'destructive' : 'default'}
              disabled={saving || stale || (kind === 'handover' && !usable)}>
              {saving ? 'Saving…' : kind === 'reopen' ? 'Reopen and assign' : kind === 'handover' ? 'Confirm handover' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Proof({ label, detail, done, children }: { label: string; detail: ReactNode; done: boolean; children?: ReactNode }) {
  const State = done ? CheckCircle2 : Circle;
  return <div className="flex min-w-0 items-center gap-2 py-2.5">
    <State className={'size-4 shrink-0 ' + (done ? 'text-ok' : 'text-ink-muted')} />
    <div className="min-w-0 flex-1">
      <p className="font-medium">{label}</p>
      <div className="text-small text-ink-muted">{detail}</div>
    </div>
    {children}
  </div>;
}

export function JobHandover({ jobId }: { jobId: string }) {
  const query = useQuery<HandoverView>({ queryKey: ['/api/money/jobs/' + jobId + '/handover'], staleTime: 0, gcTime: 0 });
  const [edit, setEdit] = useState<Edit | null>(null);
  const [profit, setProfit] = useState(false);
  if (query.isError) return <Card className="p-4 text-sm"><p role="alert">{errorText(query.error)}</p>
    <Button variant="outline" onClick={() => void query.refetch()}>Try again</Button></Card>;
  const view = query.data;
  if (!view) return <p className="text-sm text-ink-muted">Loading handover…</p>;
  const open = view.punch.filter(item => !item.resolvedOn);
  const done = view.punch.filter(item => item.resolvedOn);
  const held = open.some(item => item.blocking);
  const needsReview = !!view.handoverOn && !!view.blockers.length;
  const editProof = (kind: Kind, saved: boolean) => <Button variant="outline" size="sm" className="min-h-11"
    aria-label={(saved ? 'Edit ' : 'Record ') + labels[kind].toLowerCase()} onClick={() => setEdit({ kind })}>
    {saved ? 'Edit' : 'Record'}
  </Button>;
  const note = (date: string | null, text: string | null) => date ? longDay(date) + ' · ' + text : 'Awaiting confirmation';
  return (
    <>
      <Card data-testid="job-handover" className="text-sm [overflow-wrap:anywhere]">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>Client handover</CardTitle>
            <StatusBadge tone={held ? 'danger' : view.blockers.length ? 'warn' : view.handoverOn ? 'ok' : 'info'}>
              {held ? 'Blocked' : needsReview ? 'Review needed' : view.handoverOn ? 'Handed over' : view.blockers.length ? 'In progress' : 'Ready to record'}
            </StatusBadge>
          </div>
          <p className="text-small text-ink-muted" data-testid="handover-status">
            {view.handoverOn ? 'Recorded by ' + view.acceptedBy + ' · ' + longDay(view.handoverOn)
              : view.blockers[0] ?? 'Confirm the client can use the system on their own.'}
          </p>
        </CardHeader>
        <CardContent>
          {view.handoverOn && <p className="pb-2">{view.demonstration}</p>}
          <div className="divide-y divide-line border-y border-line">
            <Proof label="Programming" detail={note(view.programmedOn, view.programmingSummary)} done={!!view.programmedOn}>
              {!view.handoverOn && view.access.submit && editProof('programming', !!view.programmedOn)}
            </Proof>
            <Proof label="Client training" detail={note(view.trainedOn, view.trainingSummary)} done={!!view.trainedOn}>
              {!view.handoverOn && view.access.submit && editProof('training', !!view.trainedOn)}
            </Proof>
            <Proof label="Technical acceptance" detail={view.commissioned == null ? 'No room checks linked' : view.commissioned ? 'Quality approved' : 'Review the room checks'} done={view.commissioned === true}>
              <Button asChild size="sm" variant="ghost" className="min-h-11"><Link href={'/projects/' + jobId + '?tab=readiness'}>Review</Link></Button>
            </Proof>
            {view.access.service && <Proof label="Support contact" detail={note(view.supportOn, view.supportOwner)} done={!!view.supportOn}>
              {view.access.transfer && editProof('support', !!view.supportOn)}
            </Proof>}
          </div>
          {!view.handoverOn && view.blockers.length > 1 && <details className="text-small">
            <summary className="min-h-11 cursor-pointer py-3 text-brand">What’s left for handover ({view.blockers.length})</summary>
            <ul className="list-disc space-y-1 pb-2 pl-5">{view.blockers.map(b => <li key={b}>{b}</li>)}</ul>
          </details>}
          {view.access.submit && !view.handoverOn && <div className="mt-2 flex flex-wrap gap-2">
            {view.access.transfer && <Button className="min-h-11 max-sm:w-full" variant="secondary"
              disabled={!!view.blockers.length} onClick={() => setEdit({ kind: 'handover' })}>Record handover</Button>}
            {!held && <Button className="min-h-11 max-sm:w-full" variant="outline"
              onClick={() => setEdit({ kind: 'punch', recovery: true })}>Report unusable system</Button>}
          </div>}
          {needsReview && <p className="mt-2 text-warn">Review the current evidence. {view.blockers.join(' ')}</p>}
          {needsReview && view.access.transfer && <Button className="mt-2 min-h-11" size="sm" variant="outline"
            onClick={() => setEdit({ kind: 'reopen' })}>Correct handover</Button>}
        </CardContent>
      </Card>

      <Card data-testid="handover-punch" className="text-sm [overflow-wrap:anywhere]">
        <CardHeader><div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2"><ListChecks className="size-4" />Punch list{open.length ? ' · ' + open.length + ' open' : ''}</CardTitle>
          {view.access.submit && <Button variant="outline" size="sm" className="min-h-11" onClick={() => setEdit({ kind: 'punch' })}><Plus />Add item</Button>}
        </div></CardHeader>
        <CardContent>
          {!open.length && <p className="text-small text-ink-muted">{view.punchCompleteOn ? 'Completed ' + longDay(view.punchCompleteOn)
            : 'No open items. Add any adjustments that still need a visit.'}</p>}
          <div className="divide-y divide-line">
            {open.map(item => <div className="flex flex-wrap items-center justify-between gap-2 py-2" key={item.id}>
              <div className="min-w-0 flex-1 basis-52">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{item.action}</span>
                  <StatusBadge tone={item.blocking ? 'danger' : 'warn'}>{item.blocking ? 'Blocks use' : 'Minor'}</StatusBadge>
                </div>
                <p className="mt-1 text-small text-ink-muted">{item.owner} · {item.dueDate < view.today ? 'Overdue since ' : 'Return '}{longDay(item.dueDate)}</p>
              </div>
              <div className="flex gap-2">
                {view.access.manager && <Button variant="ghost" className="min-h-11" size="sm" onClick={() => setEdit({ kind: 'punch', item })}>Edit</Button>}
                {(view.access.manager || view.access.userId === item.ownerId) && <Button variant="outline" className="min-h-11" size="sm"
                  onClick={() => setEdit({ kind: 'resolve', item })}>Resolve</Button>}
              </div>
            </div>)}
          </div>
          {!!done.length && <details>
            <summary className="min-h-11 cursor-pointer py-3 text-small text-brand">Resolved ({done.length})</summary>
            {done.map(item => <p key={item.id} className="pb-2 text-small">{item.action} · {item.resolution} · {item.resolvedBy} · {longDay(item.resolvedOn)}</p>)}
          </details>}
          {view.handoverOn && !view.punchCompleteOn && !open.length && view.access.manager && <Button className="mt-2 min-h-11"
            disabled={needsReview} variant="outline" size="sm" onClick={() => setEdit({ kind: 'punch_complete' })}>Finish punch work</Button>}
        </CardContent>
      </Card>

      <Card className="text-sm [overflow-wrap:anywhere]">
        <CardContent className="divide-y divide-line pb-0">
          <div className="flex items-center gap-2 py-3">
            <div className="min-w-0 flex-1">
              <CardTitle>Team debrief</CardTitle>
              <p className="mt-1 text-small text-ink-muted">{view.debrief || 'Leave a lesson for the next crew.'}</p>
            </div>
            {view.access.submit && editProof('debrief', !!view.debrief)}
          </div>
          {!!view.history.length && <details>
            <summary className="min-h-11 cursor-pointer py-3 text-small text-brand">Recent activity</summary>
            {view.history.map(row => <p key={row.revision} className="pb-2 text-small">{labels[row.event]} · {row.who}{row.bot ? ' (agent)' : ''} · {longDay(row.at)}</p>)}
            {view.handoverOn && !needsReview && view.access.transfer && <Button className="mb-2 min-h-11" size="sm" variant="outline" onClick={() => setEdit({ kind: 'reopen' })}>Correct handover</Button>}
          </details>}
          {view.access.owner && <div className="py-2">
            <Button variant="outline" className="min-h-11 whitespace-normal" onClick={() => setProfit(true)}><LockKeyhole />Review job profit</Button>
          </div>}
        </CardContent>
      </Card>
      {edit && <EvidenceDialog view={view} edit={edit} close={() => setEdit(null)} />}
      {view.access.owner && profit && <JobProfitReview jobId={jobId} close={() => setProfit(false)} />}
    </>
  );
}
