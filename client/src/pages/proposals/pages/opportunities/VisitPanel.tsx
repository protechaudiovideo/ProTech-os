import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { ApiError, get, post } from '@/lib/api';
import { queryClient as osQueries } from '@/lib/queryClient';
import { formatDateOnly } from '@shared/proposals/dates';
import type { Opportunity } from '@shared/proposals/schemas';
import { VISIT_LABELS, type Visit, type VisitChange } from '@shared/visits';
import { Banner, Button, Field, Input, Select, useToast } from '../../components/ui';
import { WORKSPACE_KEY } from '../../lib/workspace';
import { CONSULTATIONS_KEY, useCanConsult } from '../consultations/api';

export function visitTitle(visit: Pick<Visit, 'result' | 'visitOn'>) {
  const result = visit.result === 'booked' ? (visit.visitOn ? 'Consultation' : 'Consultation booked') : VISIT_LABELS[visit.result];
  return [result, visit.visitOn && formatDateOnly(visit.visitOn)].filter(Boolean).join(' · ');
}

const actions: Record<VisitChange, string> = {
  site: 'Confirm site', date: 'Record a booked date', calendar: 'Link an appointment', recording: 'Link a consultation',
  completed: 'Visit completed', missed: 'Missed appointment', cancelled: 'Canceled appointment', replied: 'Client replied',
  reviewed: 'Mark draft reviewed', continue: 'Continue follow-up', stop: 'Stop follow-up',
};
const hints: Partial<Record<VisitChange, string>> = {
  date: 'Records a date agreed with the client. The calendar stays unchanged.',
  calendar: 'Choose the exact event for this project. This only links the existing appointment.',
  recording: 'Check this is the right project. Linking keeps the original recording and does not start a draft.',
  missed: 'Keep the opportunity open. The owner can review a private draft in two days.',
  cancelled: 'Keep the opportunity open. This records a cancellation without changing the calendar.',
  reviewed: 'Record a review only. Nothing will be sent.',
  continue: 'Resume private drafts in two days if the client is still silent.',
  stop: 'Stop appointment reminders. The opportunity stays open.',
  replied: 'Stop appointment reminders for this visit.',
};

const appointmentTime = (time: string) => new Date(time).toLocaleString('en-US', {
  timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

function Appointment({ visit }: { visit: Visit }) {
  const event = visit.appointments.find(a => a.id === visit.calendarId);
  if (event) return <p className="small muted">
    {event.status === 'synced' ? 'On Google Calendar' : 'Held in OS only'} · {appointmentTime(event.startsAt)}
  </p>;
  if (visit.calendarStatus === 'cancelled') return <p className="small">Calendar event canceled. Check the visit outcome.</p>;
  if (visit.calendarStatus === 'unavailable') return <p className="small">The linked calendar event needs review.</p>;
  if (visit.result !== 'booked') return null;
  return <p className="small muted">{visit.appointments.length
    ? 'Check the available appointments before linking one.'
    : 'Recorded in CRM. No calendar appointment linked.'}</p>;
}

function Recovery({ visit }: { visit: Visit }) {
  const recovery = visit.recovery;
  if (!recovery) return null;
  if (recovery.status === 'waiting') return <p className="small">
    Next review {formatDateOnly(recovery.dueOn)} if there’s no reply. Nothing has been sent.
  </p>;
  if (recovery.status === 'draft') return recovery.draft
    ? <Banner kind="info" title="Draft for review · Unsent">{recovery.draft}</Banner>
    : <p className="small">A private draft is ready for owner review.</p>;
  return <Banner kind="warn" title={recovery.status === 'check' ? 'Check a possible booking' : 'Continue follow-up?'}>
    {recovery.status === 'check'
      ? 'Link the appointment if it covers this work. If it belongs to another project, the owner can continue follow-up.'
      : 'Drafts are paused after a week without a reply. The owner can continue or stop follow-up.'}
  </Banner>;
}

export function VisitPanel({ opportunity: o, dirty, onSaved }: {
  opportunity: Opportunity; dirty: boolean; onSaved: (revision: number) => void;
}) {
  const allowed = useCanConsult();
  const url = '/api/crm/visits/' + encodeURIComponent(o.id);
  const query = useQuery({
    queryKey: [url, o.rev], enabled: allowed, queryFn: () => get<Visit>(url), retry: false, gcTime: 0,
    refetchOnWindowFocus: true, refetchInterval: 60_000,
  });
  const v = query.data;
  if (!v) return <div className="small">
    <strong>{visitTitle({ result: o.visitResult ?? 'booked', visitOn: o.visitOn ?? null })}</strong>
    {query.isError && !(query.error instanceof ApiError && [403, 404].includes(query.error.status)) &&
      <Button onClick={() => void query.refetch()}>Retry visit details</Button>}
  </div>;
  return <section className="stack opp-visit" aria-label="Consultation">
    <div>
      <strong>{visitTitle(v)}</strong>
      <Appointment visit={v} />
    </div>
    <Recovery visit={v} />
    {!v.propertyId && !v.sites.length && <a className="small" href={`/customers/${v.customerId}`}>Add a property in CRM</a>}
    {v.recordings.filter(r => r.linked).map(r => (
      <Link className="small" key={r.id} to={`/consultations/${r.id}`}>Open consultation · {r.title}</Link>
    ))}
    {!!v.actions.length && (dirty
      ? <span className="small muted">Save the opportunity changes before updating this visit.</span>
      : <VisitForm key={v.version} visit={v} url={url} onSaved={onSaved} />)}
  </section>;
}

function VisitForm({ visit, url, onSaved }: { visit: Visit; url: string; onSaved: (revision: number) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [choice, setChoice] = useState<VisitChange | ''>('');
  const [value, setValue] = useState('');
  const field = choice === 'site' ? 'propertyId' : choice === 'date' ? 'visitOn'
    : choice === 'calendar' ? 'calendarBookingId' : choice === 'recording' ? 'consultationId' : null;
  const save = useMutation({
    mutationFn: () => post<{ revision: number }>(url, {
      action: choice, requestId: crypto.randomUUID(), expectedVersion: visit.version, ...(field && { [field]: value }),
    }),
    onSuccess: async result => {
      await qc.invalidateQueries({ queryKey: WORKSPACE_KEY });
      onSaved(result.revision);
      void qc.invalidateQueries({ queryKey: CONSULTATIONS_KEY });
      void osQueries.invalidateQueries({ predicate: q => /^\/api\/(today|crm\/)/.test(String(q.queryKey[0])) });
      toast.show({ kind: 'success', message: VISIT_LABELS[choice as VisitChange] });
    },
    onError: error => {
      if (error instanceof ApiError && error.status === 409) {
        toast.show({ kind: 'error', message: error.message });
        void qc.invalidateQueries({ queryKey: [url] });
        void qc.invalidateQueries({ queryKey: WORKSPACE_KEY });
      }
    },
  });
  return <>
    <Field label="Update consultation" hint={choice && hints[choice]}>{p =>
      <Select {...p} disabled={save.isPending} value={choice} onChange={e => {
        setChoice(e.target.value as VisitChange | ''); setValue(''); save.reset();
      }}>
        <option value="">Choose an update</option>
        {visit.actions.map(a => <option key={a} value={a}>{actions[a]}</option>)}
      </Select>}
    </Field>
    {choice === 'site' && <Field label="Project site">{p =>
      <Select {...p} value={value} onChange={e => setValue(e.target.value)}>
        <option value="">Choose the installation address</option>
        {visit.sites.filter(s => s.id !== visit.propertyId).map(s => <option key={s.id} value={s.id}>{s.address}</option>)}
      </Select>}
    </Field>}
    {choice === 'date' && <Field label="Visit date">{p =>
      <Input {...p} type="date" value={value} onChange={e => setValue(e.target.value)} />}
    </Field>}
    {choice === 'calendar' && <Field label="Appointment">{p =>
      <Select {...p} value={value} onChange={e => setValue(e.target.value)}>
        <option value="">Choose an appointment</option>
        {visit.appointments.map(a => <option key={a.id} value={a.id}>
          {appointmentTime(a.startsAt)} · {a.status === 'synced' ? 'Google Calendar' : 'OS hold'}
        </option>)}
      </Select>}
    </Field>}
    {choice === 'recording' && <Field label="Consultation record">{p =>
      <Select {...p} value={value} onChange={e => setValue(e.target.value)}>
        <option value="">Choose a consultation</option>
        {visit.recordings.filter(r => !r.linked).map(r => <option key={r.id} value={r.id}>
          {r.recordedAt ? appointmentTime(r.recordedAt) + ' · ' : ''}{r.title}
        </option>)}
      </Select>}
    </Field>}
    {save.isError && <Banner kind="danger">{save.error.message}</Banner>}
    {choice && <Button variant="primary" disabled={!!field && !value} pending={save.isPending} onClick={() => save.mutate()}>
      Save visit update
    </Button>}
  </>;
}
