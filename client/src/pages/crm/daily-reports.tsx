import { ReportHistoryLink } from './report-history-link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Mic, NotebookPen, UsersRound } from 'lucide-react';
import {
  reportChecks, reportDate, reportQuestions, type FiledReport, type ReportDay, type ReportSummary,
} from '@shared/daily-reports';
import { easternDate } from '@shared/today';
import { StatusBadge } from '@/components/ds';
import { LoadError } from '@/components/load-error';
import { Button } from '@/components/ui/button';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { post } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CrewNotes, IssueList, LeadPicker, dayLabel, reportUrl, useReportAction, useReportDay } from './report-controls';
import { LeadForm } from './report-form';

export function LeadStatus({ summary }: { summary: ReportSummary }) {
  const status = summary.filed ? 'Filed' : summary.lead ? 'Report due' : 'Lead needed';
  return <div className="flex flex-wrap items-center justify-between gap-2" data-testid="report-lead-status">
    <span className="min-w-0 break-words text-body-strong">
      {summary.lead ? (summary.canFile ? 'You lead this report' : 'Report lead · ' + summary.lead.name)
        : summary.filed ? 'Daily report' : summary.canManage ? 'Confirm the report lead' : 'Waiting for a report lead'}
    </span>
    <StatusBadge tone={summary.filed ? 'ok' : 'warn'}>{status}</StatusBadge>
  </div>;
}

export function CrewSummary({ summary }: { summary: ReportSummary }) {
  const details = [
    summary.attendees.map(p => p.name).join(', '),
    summary.noteCount > 0 && (summary.noteCount === 1 ? '1 crew note' : summary.noteCount + ' crew notes'),
    summary.filed && summary.unreviewedCount > 0 && summary.unreviewedCount + ' new since filing',
  ].filter(Boolean);
  return <div className="space-y-1">
    <LeadStatus summary={summary} />
    {!!details.length && <p className="break-words text-small text-ink-muted">{details.join(' · ')}</p>}
    {!summary.lead && !summary.filed && !summary.canManage && <p className="text-small text-ink-muted">
      Leave your note while the project manager confirms the lead.
    </p>}
  </div>;
}

function ReportCard({ report }: { report: FiledReport }) {
  const r = report;
  return <Card density="compact" data-testid={'card-report-' + r.id}>
    <CardHeader>
      <CardTitle>{dayLabel(r.date)} · {r.authorName}</CardTitle>
      <p className="text-small text-ink-muted">{r.review ? 'Filed by the report lead' : 'Earlier report'}</p>
    </CardHeader>
    <CardContent className="space-y-3 break-words text-body">
      {reportQuestions.filter(([key]) => r.sections[key]?.trim()).map(([key,label]) =>
        <div key={key}><div className="text-small text-ink-muted">{label}</div>
          <p className="whitespace-pre-wrap">{r.sections[key]}</p></div>)}
      {reportChecks.map(([key,label]) => {
        const check = r.review?.decisions[key];
        return <div key={key} className="space-y-1">
          <p className="text-small text-ink-muted">{label}{check && ' · ' + (check === 'none' ? 'None' : check === 'yes' ? 'Yes' : 'Unsure')}</p>
          {key === 'toOrder' && r.toOrder.map((t,i) => <p key={i}>{t.quantity} × {t.item}{t.note && ' · ' + t.note}</p>)}
          {key === 'scopeChanges' && r.scopeChanges.map((s,i) => <p key={i}>{s.description}{s.note && ' · ' + s.note}</p>)}
          {key === 'changeOrders' && <p>{r.sections.changeOrders}</p>}
        </div>;
      })}
    </CardContent>
  </Card>;
}

function DayEditor({ day, close }: { day: ReportDay; close: () => void }) {
  return <>
    <Card density="compact">
      <CardHeader>
        <CardTitle>{day.jobName} · {dayLabel(day.date)}</CardTitle>
      </CardHeader>
      <CardContent className="min-w-0 space-y-4">
        <CrewSummary summary={day} />
        <LeadPicker day={day} key={day.revision} />
        <CrewNotes day={day} />
        {day.canFile ? <LeadForm day={day} close={close} /> :
          <Button variant="outline" onClick={close}>Close</Button>}
      </CardContent>
    </Card>
    {!day.canFile && day.report && <ReportCard report={day.report} />}
    <IssueList issues={day.issues} people={day.people} />
  </>;
}

export function DailyReportForm({ jobId, date, onDone }: { jobId: string; date?: string; onDone: () => void }) {
  const query = useReportDay(jobId, date);
  if (query.error && !query.data) return <LoadError label="this report" error={query.error} retry={() => void query.refetch()} />;
  if (!query.data) return <p className="text-small text-ink-muted">Loading the report…</p>;
  return <DayEditor day={query.data} close={onDone} />;
}

type History = { reports: FiledReport[]; purchaseRequests: Array<{
  id: string; quantity: number; description: string; requestedByName: string | null; status: string;
}> | null };

export function DailyReportsTab({ jobId }: { jobId: string; view?: unknown }) {
  const [date, setDate] = useState(() => {
    const requested = reportDate.safeParse(new URLSearchParams(window.location.search).get('reportDate'));
    const today = easternDate();
    return requested.success && requested.data <= today ? requested.data : today;
  });
  const [writing, setWriting] = useState(false);
  const reports = useQuery<History>({ queryKey: [reportUrl(jobId)] });
  const query = useReportDay(jobId, date);
  const day = query.data;
  const history = reports.data;
  return <div className="grid min-w-0 gap-4 lg:grid-cols-3">
    <div className="min-w-0 space-y-4 lg:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex min-w-0 flex-wrap items-center gap-2 text-small font-medium">Work date
          <Input className="w-auto max-w-full" type="date" value={date} max={easternDate()} onChange={e => {
            if (e.target.value && e.target.value <= easternDate()) { setWriting(false); setDate(e.target.value); }
          }} />
        </label>
        <ReportHistoryLink jobId={jobId} />
      </div>
      {query.error && !day ? <LoadError label="the selected day" error={query.error} retry={() => void query.refetch()} />
        : !day ? <p className="text-small text-ink-muted">Loading report…</p>
        : writing ? <DayEditor key={date} day={day} close={() => setWriting(false)} /> : <>
          <Card density="compact"><CardContent className="space-y-3 py-4">
            <CrewSummary summary={day} />
            <Button data-testid="button-new-report" onClick={() => setWriting(true)}>
              {day.canFile ? <><NotebookPen /> {day.filed ? 'Correct report' : 'Write report'}</>
                : <><UsersRound /> {day.canManage && !day.lead && !day.filed ? 'Confirm crew and lead' : 'View and add notes'}</>}
            </Button>
          </CardContent></Card>
          <IssueList issues={day.issues} people={day.people} />
        </>}
      {reports.error && !history ? <LoadError label="earlier reports" error={reports.error} retry={() => void reports.refetch()} />
        : history?.reports.length ? <section className="space-y-3">
          <h3 className="text-small font-medium text-ink-muted">Filed reports</h3>
          {history.reports.map(r => <ReportCard key={r.id} report={r} />)}
        </section> : null}
    </div>
    {history?.purchaseRequests && <Card density="compact" className="self-start" data-testid="card-purchase-requests">
      <CardHeader><CardTitle>Parts awaiting handoff</CardTitle></CardHeader>
      <CardContent className="space-y-2 text-body">
        {!history.purchaseRequests.length && <p className="text-small text-ink-muted">No requests to forward. Check Purchasing for order status.</p>}
        {history.purchaseRequests.map(pr => <div key={pr.id} className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 break-words">{pr.quantity} × {pr.description}<p className="text-small text-ink-muted">{pr.requestedByName}</p></div>
          <StatusBadge tone="warn">{pr.status === 'needed' ? 'Flagged' : 'Requested'}</StatusBadge>
        </div>)}
      </CardContent>
    </Card>}
  </div>;
}

export function ReportOrganizer({ date, jobs, enabled, openJob }: {
  date: string; jobs: Array<{ id: string; name: string }>; enabled: boolean; openJob: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [transcript, setTranscript] = useState('');
  const [consent, setConsent] = useState(false);
  const [completed, setCompleted] = useState<string[]>([]);
  const { run, busy, error } = useReportAction();
  // Freeze job numbering once dictation begins. A refetch must never move
  // recorded words to a different stop, even when another job is filed.
  const chosen = selected.map(id => jobs.find(j => j.id === id)).filter(j => !!j);
  const changed = selected.length !== chosen.length;
  const selectJobs = () => setSelected(jobs.slice(0,6).map(j => j.id));
  if (!enabled || (!jobs.length && !transcript)) return null;
  if (!open) return <Button variant="outline" onClick={() => {
    if (!transcript.trim()) selectJobs();
    setOpen(true);
  }}><Mic /> Dictate reports</Button>;
  return <Card density="compact">
    <CardHeader><CardTitle>Dictate once</CardTitle></CardHeader>
    <CardContent className="space-y-3">
      {!completed.length ? <>
        <p className="text-small text-ink-muted">Use the microphone on your keyboard. For multiple stops, say “Job one” before the first job and “Job two” before the next.</p>
        <fieldset disabled={busy || !!transcript.trim()} className="min-w-0">
          <legend className="text-small font-medium">Jobs to include</legend>
          {jobs.map(j => <label key={j.id} className="flex min-h-11 items-center gap-2 border-b border-line text-body">
            <Checkbox checked={selected.includes(j.id)} disabled={busy || !!transcript.trim()} onCheckedChange={v => {
              setConsent(false);
              setSelected(ids => v ? [...ids,j.id] : ids.filter(id => id !== j.id));
            }} />
            {chosen.includes(j) && 'Job ' + (chosen.indexOf(j)+1) + ' · '}{j.name}
          </label>)}
        </fieldset>
        {changed && <p className="text-small text-warn" role="alert">Your assignments changed. Save your notes elsewhere, then clear the text to select jobs again.</p>}
        {!changed && !!transcript.trim() && <p className="text-small text-ink-muted">Clear the text to change jobs.</p>}
        <label className={fieldLabelClass}>Dictation
          <Textarea rows={5} maxLength={6000} value={transcript} disabled={busy} onChange={e => {
            setTranscript(e.target.value);
            setConsent(false);
            if (changed && !e.target.value.trim()) selectJobs();
          }} />
        </label>
        <p className="text-small text-ink-muted">Leave out names, addresses, account details and pricing. Only the text goes to OpenAI. Review and file each job separately.</p>
        <label className="flex min-h-11 items-center gap-2 text-body">
          <Checkbox checked={consent} disabled={busy} onCheckedChange={v => setConsent(v === true)} />
          Use one paid OpenAI request to sort these notes.
        </label>
        {error && <p className="text-small text-danger" role="alert">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => { setOpen(false); setConsent(false); }}>Close</Button>
          <Button disabled={busy || changed || !chosen.length || chosen.length > 6 || !consent || !transcript.trim()}
            onClick={() => run(() => post('/api/lifecycle/daily-reports/organize', {
              date, transcript, consent, jobIds: chosen.map(j => j.id),
            }), () => setCompleted(chosen.map(j => j.id)))}>{busy ? 'Organizing…' : 'Organize notes'}</Button>
        </div>
      </> : <>
        <p className="text-body">Review the draft for each job. Nothing has been filed.</p>
        {jobs.filter(j => completed.includes(j.id)).map(j =>
          <Button variant="secondary" key={j.id} onClick={() => openJob(j.id)}>Review {j.name}</Button>)}
        <Button variant="outline" onClick={() => {
          setCompleted([]); setConsent(false); setTranscript(''); setOpen(false);
        }}>Close</Button>
      </>}
    </CardContent>
  </Card>;
}
