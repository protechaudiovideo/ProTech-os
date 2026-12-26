import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import { CheckCircle2, ChevronDown, Circle, CornerUpLeft, FileText, PencilLine, RefreshCw } from 'lucide-react';
import type { KickoffQuestion, KickoffQuestions, KickoffView } from '@shared/kickoff';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { StatusBadge } from '@/components/ds';
import { LoadError } from '@/components/load-error';
import { ApiError, post } from '@/lib/api';
import { useAuth } from '@/hooks/use-auth';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { KickoffDialog, type KickoffDialogState } from './kickoff-dialog';

const day = (iso: string) => new Date(iso.length === 10 ? iso + 'T12:00:00Z' : iso)
  .toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' });
const link = 'inline-flex min-h-11 items-center gap-2 text-sm font-medium text-brand hover:underline';
const tap = '!min-h-11 whitespace-normal';
const status = {
  site: 'Match property', assign: 'Assign manager', review: 'Review package', meeting: 'Record meeting', accept: 'Accept package',
};
const historyLabels: Record<string,string> = {
  site: 'Installation property matched', assign: 'Manager assigned', review: 'Review completed', meeting: 'Kickoff held', accept: 'Package accepted',
  return: 'Question returned', reply: 'Reply recorded', resolve: 'Decision recorded', instruction: 'Crew instructions updated',
};

function Replies({ question, open }: { question: Pick<KickoffQuestion, 'waitingOn' | 'replies'>; open: boolean }) {
  const { waitingOn, replies } = question;
  if (!replies?.length) return open && waitingOn ? <p className="text-small text-ink-muted">Waiting on {waitingOn}</p> : null;
  return <div className="space-y-1 py-1">
    {open && <StatusBadge tone="warn">Review reply</StatusBadge>}
    {replies.map((r, i) => <div key={i}>
      <p>{r.summary}</p>
      <p className="text-small text-ink-muted">Recorded by {r.by} · {day(r.at)}</p>
    </div>)}
  </div>;
}

function Notes({ items, warn }: { items: string[]; warn?: boolean }) {
  if (!items.length) return null;
  return <ul className={'space-y-1 pl-4 text-sm list-disc ' + (warn ? 'text-warn' : 'text-ink')}>
    {items.map((text,i) => <li key={i}>{text}</li>)}
  </ul>;
}

function TechnicalReview({ v, open }: { v: KickoffView; open: (state: KickoffDialogState) => void }) {
  const e = v.engineering;
  const bench = e.bench.filter(t => t.pending);
  const unresolved = e.findings.filter(f => f.status !== 'verified' && !f.passed);
  const {user} = useAuth();
  const allowed = (module: string) => user?.isAdmin || (user?.access[module] ?? 'none') !== 'none';
  return <>
    <Card density="compact" data-testid="kickoff-engineering">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>Engineering</CardTitle>
          <StatusBadge tone={e.status === 'completed' ? 'info' : 'warn'}>
            {e.status === 'local' ? 'Local checks' : e.status === 'stale' ? 'Review outdated' :
              e.status.slice(0,1).toUpperCase() + e.status.slice(1)}
          </StatusBadge>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-small text-ink-muted">{e.checkedAt ? 'Last saved ' + day(e.checkedAt) + '. ' : 'No saved review. '}
          Local checks can flag gaps. Confirm the design and physical tests separately.</p>
        {!!e.staleRooms.length && <p className="text-warn">Recheck changes in {e.staleRooms.join(', ')}.</p>}
        {!!bench.length && <div>
          <h3 className="mb-1 font-medium">Outstanding tests</h3>
          <Notes items={bench.map(t => [t.title,t.rooms.join(', '),t.status,t.owner ?? 'Assign a tester'].filter(Boolean).join(' · '))} warn/>
        </div>}
        {!!unresolved.length && <details className="border-t border-line">
          <summary className="min-h-11 cursor-pointer py-3 font-medium">{unresolved.length} open {unresolved.length === 1 ? 'check' : 'checks'}</summary>
          <ul className="divide-y divide-line">
            {unresolved.map((f,i) => <li key={i} className="py-2">
              <div className="font-medium">{f.room} · {f.title}</div>
              <p className={f.status === 'incompatible' ? 'text-danger' : 'text-ink-muted'}>
                {f.status === 'incompatible' && 'Incompatible. '}{f.nextStep}
              </p>
              {v.canReturn && <Button className={tap + ' px-0'} variant="link" onClick={() => open({
                kind:'return', room:v.rooms.find(r => r.room.toLowerCase() === f.room.toLowerCase())?.key,
                draft:[f.title,f.nextStep].filter(Boolean).join(' · ').slice(0,1500),
              })}>Assign this question</Button>}
            </li>)}
          </ul>
        </details>}
        <Notes items={e.warnings} warn/>
        {v.quoteId && <Link className={link} href={'/proposals/quotes/' + v.quoteId + '?tab=engineering'}>Open Engineering</Link>}
      </CardContent>
    </Card>
    <Card density="compact">
      <CardHeader><CardTitle>Drawings and racks</CardTitle></CardHeader>
      <CardContent className="space-y-2">
        {v.drawings.length === 0 && <p className="text-ink-muted">No floor plan linked.</p>}
        {v.drawings.map(d => <div key={d.href}>
          <Link className={link} href={d.href}><FileText className="shrink-0 size-4"/>{d.name} · v{d.revision}</Link>
          <p className="text-small text-ink-muted">{d.marks.join(' · ')}</p>
        </div>)}
        {v.racks.length === 0 && <p className="text-ink-muted">{v.review?.noRackReason
          ? 'No rack needed · ' + v.review.noRackReason : 'No rack linked. Confirm this during review.'}</p>}
        {v.racks.map(r => <div key={r.id}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Link className={link} href={'/rack-builder/racks/' + r.id}>{r.name} · v{r.revision}</Link>
            <StatusBadge tone={r.locked ? 'ok' : 'warn'}>{r.locked ? 'Locked' : 'Needs lock'}</StatusBadge>
          </div>
          <p className="text-small text-ink-muted">{r.summary}</p>
          <Notes items={r.warnings} warn/>
          {!!r.connections.length && <details>
            <summary className="min-h-11 cursor-pointer py-3 text-brand">Wiring schedule</summary>
            <Notes items={r.connections}/>
          </details>}
        </div>)}
        <div className="flex flex-wrap gap-x-4">
          {allowed('layout') && <Link className={link} href={'/layout/jobs/' + v.jobId}>Floor plans</Link>}
          {allowed('rackbuilder') && <Link className={link} href={'/rack-builder/jobs/' + v.jobId}>Rack Builder</Link>}
        </div>
      </CardContent>
    </Card>
    {v.checks.map(c => <Card density="compact" key={c.label}>
      <CardHeader><CardTitle>{c.label}</CardTitle></CardHeader>
      <CardContent className="space-y-2">
        <Notes items={c.details.slice(0,4)}/>
        {c.details.length > 4 && <details>
          <summary className="min-h-11 cursor-pointer py-3 text-brand">Show connections</summary>
          <Notes items={c.details.slice(4)}/>
        </details>}
        <Notes items={c.issues} warn/>
        {c.label === 'Speaker and amplifier loads' && (allowed('origin') || allowed('kgear')) &&
          <Link href={'/calculator?job=' + v.jobId} className={link}>Open calculator</Link>}
      </CardContent>
    </Card>)}
  </>;
}

function AssignedQuestions({ jobId }: { jobId: string }) {
  const path = '/api/lifecycle/jobs/' + jobId + '/pm-decisions';
  const qc = useQueryClient();
  const { data, error, refetch } = useQuery<KickoffQuestions>({ queryKey:[path], staleTime:0, retry:false });
  const [pending, setPending] = useState<{ question: KickoffQuestion; version: string; operationId: string } | null>(null);
  const [note, setNote] = useState('');
  const [busy,setBusy] = useState(false);
  const [warning, setWarning] = useState('');
  async function save() {
    if (!pending || busy) return;
    setBusy(true);
    setWarning('');
    try {
      const next = await post<KickoffQuestions>(path, {
        version: pending.version, operationId: pending.operationId,
        issueId: pending.question.issueId, evidence: note,
      });
      qc.setQueryData([path], next);
      void qc.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith('/api/today') });
      setPending(null);
      setNote('');
    } catch (err) {
      setWarning(err instanceof ApiError ? err.message : 'Could not save your response. Check your connection.');
      void refetch();
    } finally {
      setBusy(false);
    }
  }
  if (error) return <LoadError error={error} label="your kickoff questions" retry={() => void refetch()}/>;
  if (!data) return <p role="status">Loading your questions…</p>;
  return <Card density="compact" data-testid="kickoff-assigned" className="min-w-0 [overflow-wrap:anywhere]">
    <CardHeader><CardTitle>Your kickoff questions</CardTitle></CardHeader>
    <CardContent className="divide-y divide-line">
      {!data.questions.length && <p role="status">No questions left for you. The manager reviews the answers.</p>}
      {data.questions.map(q => <div key={q.issueId} className="space-y-2 py-3">
        <h3 className="font-medium">{q.issue}</h3>
        <p className="text-small text-ink-muted">{q.room || 'Entire job'} · Raised by {q.by} · Due {day(q.dueDate)}</p>
        <Replies question={q} open/>
        {pending?.question.issueId === q.issueId ? <>
          <Label htmlFor="ko-answer">What did you confirm and how?</Label>
          <Textarea id="ko-answer" maxLength={1500} rows={3} value={note} onChange={e => setNote(e.target.value)}/>
          {warning && <p role="alert" className="text-sm text-danger">{warning}</p>}
          <div className="flex flex-wrap gap-2">
            <Button className={tap} disabled={busy || note.trim().length < 3} onClick={save}>Save answer</Button>
            <Button className={tap} disabled={busy} variant="outline" onClick={() => setPending(null)}>Cancel</Button>
          </div>
        </> : <Button className={tap} variant="secondary" disabled={!!pending} onClick={() => {
          setPending({question:q, version:data.version, operationId:crypto.randomUUID()});
          setWarning('');
          setNote('');
        }}>Record answer</Button>}
      </div>)}
    </CardContent>
  </Card>;
}

export default function JobKickoff({ jobId, assignedOnly }: { jobId: string; assignedOnly: boolean }) {
  return assignedOnly ? <AssignedQuestions jobId={jobId} /> : <ManagerPackage jobId={jobId} />;
}

function ManagerPackage({ jobId }: { jobId: string }) {
  const path = '/api/lifecycle/jobs/' + jobId + '/pm-package';
  const qc = useQueryClient();
  const {user} = useAuth();
  const [dialog, open] = useState<KickoffDialogState | null>(null);
  const { data: v, error, refetch, isFetching } = useQuery<KickoffView>({
    queryKey: [path], staleTime: 0, refetchOnWindowFocus: true, retry: false,
  });
  if (error && !v) return error instanceof ApiError && [404,409].includes(error.status)
    ? <Card density="compact"><CardContent className="pt-3" role="alert">{error.message}</CardContent></Card>
    : <LoadError error={error} label="the kickoff package" retry={() => void refetch()}/>;
  if (!v) return <p role="status" className="text-sm text-ink-muted">Loading the accepted package…</p>;
  function saved(result: KickoffView) {
    open(null);
    qc.setQueryData([path], result);
    void qc.invalidateQueries({ predicate: q => {
      const k = String(q.queryKey[0]);
      return (k !== path && k.startsWith('/api/lifecycle/jobs/' + jobId))
        || k.startsWith('/api/jobs/' + jobId) || k.startsWith('/api/crm/projects/' + jobId)
        || k.startsWith('/api/today') || k.startsWith('/api/inbox');
    } });
  }
  const next = !v.pmUserId ? 'assign' : v.needsSite ? 'site' : !v.review ? 'review' : !v.meeting ? 'meeting' : 'accept';
  const canAct = next === 'assign' ? v.canAssign : next === 'site' ? (v.isPm || user?.isAdmin) && !!v.sites.length : v.isPm;
  const gaps = v.decisions.filter(d => !d.answer);
  const previous = v.visit.previous;
  const returnVisit = !!previous && !!v.lastAccepted;
  const hasChanges = !!v.lastAccepted && !v.accepted;
  const statusLabel = v.accepted ? 'Accepted' : gaps.length ? 'Returned' : hasChanges && !v.review ? 'Review changes'
    : v.meeting && v.review ? 'Awaiting acceptance' : v.review ? 'Reviewed' : 'Awaiting review';
  const roomList = [...v.rooms].sort((a,b) => Number(v.changedRooms.includes(b.key)) - Number(v.changedRooms.includes(a.key)));
  return <section data-testid="kickoff-package" aria-label="Project kickoff"
    className="min-w-0 space-y-4 text-sm [overflow-wrap:anywhere]">
    {error && <LoadError error={error} label="the latest package" retry={() => void refetch()}/>}
    <Card density="compact">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold">{returnVisit ? 'Return visit' : 'Project kickoff'}</h2>
            <StatusBadge tone={v.accepted ? 'ok' : 'warn'} testId="kickoff-status">{statusLabel}</StatusBadge>
          </div>
          <Button variant="ghost" size="row" iconOnly="always" aria-label="Refresh package" disabled={isFetching}
            onClick={() => void refetch()}><RefreshCw/></Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <p className="font-medium">{v.customer}{v.site ? ' · ' + v.site : ''}</p>
            {v.signedSite && (v.needsSite || v.siteDecision) && <p className="text-small text-ink-muted">Proposal address · {v.signedSite}</p>}
            {v.siteDecision && <p className="text-small text-ink-muted">Site verified by {v.siteDecision.by} · {v.siteDecision.evidence}</p>}
            <p className="text-small text-ink-muted">{v.number}{v.revision ? ' · Change ' + v.revision : ''} · {v.method === 'e_signature'
              ? 'Signed' : 'Approved offline'} {day(v.acceptedAt)}{v.approver ? ' by ' + v.approver : ''}</p>
            <p className="text-small text-ink-muted">{v.pmName ? 'PM · ' + v.pmName : 'No manager assigned'} · {v.visit.start
              ? day(v.visit.start) + (v.visit.end && v.visit.end !== v.visit.start ? ' – ' + day(v.visit.end) : '')
              : 'Date pending'} · {v.visit.crew.join(', ') || 'Crew pending'}</p>
          </div>
          <div className="flex w-full flex-wrap gap-2 sm:w-auto">
            {canAct && !v.accepted && <Button className={tap + ' grow'} data-testid="kickoff-next"
              disabled={!!error || (next === 'review' && !!(gaps.length || v.blockers.length)) ||
                (next === 'meeting' && !v.meetingRequirement?.attendeeIds.length)}
              onClick={() => open({kind:next})}>{next === 'review' && hasChanges ? 'Review changes' : status[next]}</Button>}
            {v.canReturn && <Button className={tap + ' grow'} variant="outline" onClick={() => open({kind:'return'})}>
              <CornerUpLeft/>Return question
            </Button>}
          </div>
        </div>
        <Notes items={v.blockers} warn/>
        {v.meetingRequirement?.issue && <p role="status" className="text-warn">{v.meetingRequirement.issue}</p>}
        {v.needsSite && v.canReturn && !v.sites.length &&
          <Link href={'/customers/' + v.customerId} className={link}>Open client addresses</Link>}
        {v.accepted && !['local','completed'].includes(v.engineering.status) &&
          <p className="text-warn">Engineering · {v.engineering.status}. Check the design before releasing work.</p>}
        <p className="text-small text-ink-muted">PM acceptance covers the plan. Check purchasing, deposit and site readiness separately.</p>
      </CardContent>
    </Card>
    <div className="grid min-w-0 gap-4 lg:grid-cols-3">
      <div className="min-w-0 space-y-4 lg:col-span-2">
        {previous && <Card density="compact">
          <CardHeader><CardTitle>Last visit · {day(previous.date)} · {previous.by}</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            <p>{previous.done || 'No completed work recorded.'}</p>
            <p><strong>Remaining work</strong> · {previous.left || 'Check the last report.'}</p>
            {previous.changes && <p><strong>Changes reported</strong> · {previous.changes}</p>}
          </CardContent>
        </Card>}
        {hasChanges && <Card density="compact" data-testid="kickoff-differences">
          <CardHeader><CardTitle>Changes since {day(v.lastAccepted!.at)}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {v.differences.map((d,i) => <div key={i}>
              <h3 className="font-medium">{d.room}</h3><Notes items={d.details}/>
            </div>)}
            {!v.differences.length && <p>The package evidence changed. Review its latest revision.</p>}
          </CardContent>
        </Card>}
        {!!v.decisions.length && <Card density="compact" data-testid="kickoff-decisions">
          <CardHeader><CardTitle>{gaps.length ? 'Decisions needed' : 'Decisions recorded'}</CardTitle></CardHeader>
          <CardContent className="divide-y divide-line">
            {v.decisions.map(d => <div key={d.id} className="space-y-1 py-2">
              <p className="font-medium">{d.roomKey && (v.rooms.find(r => r.key === d.roomKey)?.room ?? 'Previous room') + ' · '}{d.issue}</p>
              <p className="text-small text-ink-muted">{d.owner} · Due {day(d.dueDate)} · Raised by {d.by}</p>
              <Replies question={d} open={!d.answer}/>
              {d.answer ? <p>{d.answer.by} · {d.answer.evidence}</p> :
                <div className="flex flex-wrap gap-2">
                  {v.canRecordReply && <Button variant="outline" className={tap} onClick={() => open({kind:'reply', questionId:d.id})}>Record reply</Button>}
                  {(v.isPm || user?.isAdmin || user?.id === d.ownerId) &&
                    <Button variant="secondary" className={tap} onClick={() => open({kind:'resolve', questionId:d.id})}>Record decision</Button>}
                </div>}
            </div>)}
          </CardContent>
        </Card>}
        <Card density="compact">
          <details open={!returnVisit} className="group">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-4 py-3">
              <CardTitle>Accepted scope</CardTitle><ChevronDown className="size-4 text-ink-muted group-open:rotate-180"/>
            </summary>
            <CardContent className="space-y-2">
              <p className="whitespace-pre-line">{v.scope || 'Review the original proposal with the designer.'}</p>
              {v.assumptions && <p><strong>Assumptions</strong> · {v.assumptions}</p>}
              {v.exclusions && <p><strong>Exclusions</strong> · {v.exclusions}</p>}
              {v.privateTextOmitted && <p className="text-warn">Some private text is hidden. Check the accepted project for the full wording.</p>}
              <Notes items={v.changes}/>
              {v.projectId && <Link href={'/proposals/projects/' + v.projectId} className={link}>Open accepted project</Link>}
            </CardContent>
          </details>
        </Card>
        <Card density="compact">
          <CardHeader><CardTitle>Room plan · {v.rooms.length}</CardTitle></CardHeader>
          <div className="divide-y divide-line">
            {roomList.map((r,i) => {
              const changed = hasChanges && v.changedRooms.includes(r.key);
              return <details key={r.key + r.fingerprint} open={changed || (!returnVisit && !hasChanges && i === 0)}
                className="group border-t border-line" data-testid="kickoff-room">
                <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <h3 className="font-semibold">{r.room}</h3>
                    <p className="text-small text-ink-muted">{r.equipment.length} equipment {r.equipment.length === 1 ? 'line' : 'lines'} · {r.tests.length} {r.tests.length === 1 ? 'test' : 'tests'}</p>
                  </div>
                  {changed ? <StatusBadge tone="warn">Changed</StatusBadge> :
                    !!r.materials.length && <StatusBadge tone="warn">Check list</StatusBadge>}
                  <ChevronDown className="size-4 shrink-0 text-ink-muted group-open:rotate-180"/>
                </summary>
                <CardContent className="space-y-3">
                  <Notes items={[...r.promises,...r.changes]}/>
                  {!r.promises.length && !r.changes.length && <p className="text-small text-ink-muted">Check the shared scope for this room.</p>}
                  {!!r.equipment.length && <div><h4 className="mb-1 font-medium">Equipment</h4><Notes items={r.equipment}/></div>}
                  <Notes items={r.materials} warn/>
                  <div><h4 className="mb-1 font-medium">Crew instructions</h4><Notes items={r.instructions}/></div>
                  {r.drawings.map(d => <div key={d.href}>
                    <Link className={link} href={d.href}>{d.name} · v{d.revision}</Link>
                    <Notes items={d.marks}/>
                  </div>)}
                  {!!r.tests.length && <div><h4 className="mb-1 font-medium">Feature tests</h4><Notes items={r.tests}/></div>}
                  <div className="flex flex-wrap gap-2">
                    {v.isPm && <Button variant="outline" className={tap} onClick={() => open({kind:'instruction',room:r.key})}><PencilLine/>Crew notes</Button>}
                    {v.canReturn && <Button variant="ghost" className={tap} onClick={() => open({kind:'return',room:r.key})}>Flag a question</Button>}
                  </div>
                </CardContent>
              </details>;
            })}
          </div>
        </Card>
      </div>
      <div className="min-w-0 space-y-4">
        <Card density="compact">
          <CardHeader><CardTitle>Handoff record</CardTitle></CardHeader>
          <CardContent>
            <ol className="divide-y divide-line">
              {[
                ['Review', v.review ? day(v.review.at) + ' · ' + v.review.by : 'Pending'],
                ['Meeting', v.meeting ? day(v.meeting.heldOn) + ' · ' + v.meeting.by + ' and ' + v.meeting.attendee : 'Pending'],
                ['Acceptance', v.accepted ? day(v.lastAccepted!.at) + ' · ' + v.lastAccepted!.by : 'Pending'],
              ].map(([label,text]) => <li key={label} className="flex min-h-11 items-center gap-2 py-2">
                {text === 'Pending' ? <Circle className="size-4 shrink-0 text-ink-muted"/> : <CheckCircle2 className="size-4 shrink-0 text-ok"/>}
                <span className="font-medium">{label}</span>
                <span className="ml-auto text-right text-small text-ink-muted">{text}</span>
              </li>)}
            </ol>
            {v.meeting && <p className="my-2">{v.meeting.summary}</p>}
            {v.pmUserId && v.canAssign && <Button variant="link" className={tap + ' px-0'} onClick={() => open({kind:'assign'})}>Transfer job</Button>}
            {!!v.history.length && <details>
              <summary className="min-h-11 cursor-pointer py-3 text-small font-semibold">Review history</summary>
              <ol className="divide-y divide-line">{v.history.map((h,i) => <li key={i} className="py-2 text-small">{historyLabels[h.action]} · {day(h.at)} · {h.by}</li>)}</ol>
            </details>}
          </CardContent>
        </Card>
        <TechnicalReview v={v} open={open}/>
      </div>
    </div>
    {dialog && <KickoffDialog value={v} dialog={dialog} close={() => {open(null); void refetch();}} saved={saved}/>}
  </section>;
}
