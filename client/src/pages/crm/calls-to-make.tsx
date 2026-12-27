import { peerLabel, peerRow } from '@/components/ui/peer-row';
import { cn } from '@/lib/utils';
import { justCallHref } from '@/lib/justcall';
import { useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronRight, ExternalLink, Phone } from 'lucide-react';
import { CALL_LABELS, type CallDetails, type CallOutcome, type CallPage, type CallReceipt } from '@shared/calls';
import { formatPhone } from '@shared/phone';
import { easternDate, type TodayCard, type TodayCardItem } from '@shared/today';
import { StatusBadge } from '@/components/ds';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { FieldStack } from '@/components/ui/field-stack';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { IntakeStatus } from './intake-status';
import { ApiError, post } from '@/lib/api';

const shortDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const dateTime = (value: string) => new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
function elapsed(iso: string, today: string) {
  const received = new Date(iso);
  const days = Math.round((Date.parse(today) - Date.parse(easternDate(received))) / 864e5);
  if (days > 1) return `${days} days ago`;
  if (days === 1) return 'Yesterday';
  const minutes = Math.floor((Date.now() - received.getTime()) / 60_000);
  if (minutes < 1) return 'Just now';
  return minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
}

function SourceLink({ source }: { source: CallDetails['sources'][number] }) {
  const cls = 'inline-flex min-h-11 min-w-0 items-center gap-1 text-small font-medium text-brand [overflow-wrap:anywhere]';
  if (/^\/(?![\\/])/.test(source.href)) return <Link href={source.href} className={cls}>{source.label}<ChevronRight className="size-4 shrink-0" /></Link>;
  if (/^https:\/\//i.test(source.href)) return <a href={source.href} target="_blank" rel="noreferrer" className={cls}>{source.label}<ExternalLink className="size-4 shrink-0" /></a>;
  return null;
}

type Entry = TodayCardItem & { call: CallDetails };
type Open = { item: Entry; mode: 'request' | 'outcome' };
const asEntry = (item: TodayCardItem): item is Entry => !!item.call;

function CallRow({ item, today, open }: { item: Entry; today: string; open: (value: Open) => void }) {
  const c = item.call;
  const latest = c.lastOutcome;
  const late = c.dueOn && c.dueOn < today;
  const due = late ? `Overdue · ${shortDate(c.dueOn!)}` : item.badge;
  const reason = c.bookingReview || c.reminders[0]?.note || c.notes || c.reasons.join(' · ');
  const history = [elapsed(c.receivedAt, today), !latest && 'Check last contact',
    latest && !reason.startsWith(CALL_LABELS[latest.outcome]) && CALL_LABELS[latest.outcome],
    !c.owner && 'Unassigned'].filter(Boolean).join(' · ');
  return (
    <li data-testid={`today-item-calls-to-make-${item.id}`} className="grid min-w-0 gap-x-3 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
      <div className="min-w-0 [overflow-wrap:anywhere] xl:grid xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] xl:items-center xl:gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="text-[15px] font-semibold leading-[22px]">{item.title}</h3>
            <StatusBadge tone={late ? 'danger' : c.dueOn || c.bookingReview ? 'warn' : 'neutral'} dot={false}>{due}</StatusBadge>
          </div>
          {item.title !== c.title && <p className="text-sm leading-5">{c.title}</p>}
          {c.fit && c.fit.kind !== 'unknown' && <p className="text-small font-medium text-ink-muted">{c.fit.label}</p>}
        </div>
        <div className="min-w-0">
          {(reason || c.source) && <p className="line-clamp-2 text-small text-ink-muted">{[c.source, reason].filter(Boolean).join(' · ')}</p>}
          <p className="mt-0.5 text-small text-ink-muted">{history}</p>
        </div>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1 sm:gap-2 sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:mt-0">
        {c.bookingReview ? null : c.phone ? <Button asChild variant="secondary" size="row">
          <a href={justCallHref(c.phone)} aria-label={`Call ${item.title} at ${formatPhone(c.phone)}`}><Phone />Call</a>
        </Button> : <span className="text-small text-ink-muted">No phone</span>}
        {!c.bookingReview && c.allowedOutcomes.length > 0 && <Button variant="outline" size="row"
          onClick={() => open({ item, mode: 'outcome' })} aria-label={`Record outcome for ${item.title}`}>Outcome</Button>}
        <Button size="row" variant="ghost" tone="brand" inset="tight" className="max-w-full gap-0.5"
          aria-label={`Open request for ${item.title}`} onClick={() => open({ item, mode: 'request' })}>
          {c.bookingReview ? 'Review booking' : c.sources.length ? 'Details' : 'Request'} <ChevronRight />
        </Button>
      </div>
      {!!c.sources.length && <div className="flex min-w-0 flex-wrap gap-x-3">
        {c.sources.slice(0, 3).map(s => <SourceLink source={s} key={s.href} />)}
        {c.sources.length > 3 && <Button size="row" variant="ghost" tone="brand" onClick={() => open({ item, mode: 'request' })}>All {c.sources.length} messages</Button>}
      </div>}
    </li>
  );
}

function RequestDetails({ item, checked, setChecked }: { item: Entry; checked: boolean; setChecked: (v: boolean) => void }) {
  const c = item.call;
  return (
    <div className="min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]">
      {c.bookingReview && <div className="space-y-1 border-b border-line pb-2">
        <p className="font-medium">Check booking</p>
        <p>{c.bookingReview}</p>
        {c.opportunities.map(o => <a className="flex min-h-11 items-center text-brand" key={o.id} href={`/proposals/opportunities?focus=${encodeURIComponent(o.id)}`}>
          {o.name} <ChevronRight className="size-4 shrink-0" />
        </a>)}
        <label className="flex min-h-11 items-center gap-2">
          <Checkbox checked={checked} onCheckedChange={v => setChecked(v === true)} />I checked the booking details.
        </label>
      </div>}
      <div>
        <p className="font-medium">{c.title}</p>
        <p className="text-small text-ink-muted">{c.source || 'CRM lead'} · {dateTime(c.receivedAt)}</p>
        {c.property && <p>{c.property}</p>}
        <p className="mt-2 whitespace-pre-wrap">{c.notes || 'No request notes on file.'}</p>
        {!!c.sources.length && <div className="flex flex-wrap gap-x-3">{c.sources.map(s => <SourceLink source={s} key={s.href} />)}</div>}
      </div>
      <div className="border-t border-line pt-3">
        {c.fit && <div className="mb-3">
          <p className="font-medium">Suggested fit · {c.fit.label}</p>
          <p className="text-small text-ink-muted">{c.fit.detail}</p>
        </div>}
        <p>{c.owner ? `Assigned to ${c.owner}` : 'Unassigned'}</p>
        {c.email && <p>{c.email}</p>}
        {c.bookingReview && !checked ? null : c.phone ? <a className="inline-flex h-11 items-center gap-2 text-brand" href={justCallHref(c.phone)}><Phone className="size-4" />{formatPhone(c.phone)}</a> : <p>No phone on file</p>}
        {c.lastOutcome ? <p>{CALL_LABELS[c.lastOutcome.outcome]} · {dateTime(c.lastOutcome.at)}{c.lastOutcome.note && ` · ${c.lastOutcome.note}`}</p> : <p>Check last contact</p>}
        {c.lastContact && <p className="text-small text-ink-muted">Latest {c.lastContact.kind} on this contact’s timeline · {dateTime(c.lastContact.at)}</p>}
        {c.reminders.map(r => <p key={r.id}>Follow up {shortDate(r.dueOn)}{r.note && ` · ${r.note}`}</p>)}
        {c.customerId && <Link className="inline-flex h-11 items-center text-brand" href={`/customers/${c.customerId}`}>Open contact <ChevronRight className="size-4" /></Link>}
      </div>
    </div>
  );
}

function CallDialog({ selection, today, close, saved }: {
  selection: Open;
  today: string;
  close: () => void;
  saved: (result: CallReceipt, name: string) => void;
}) {
  const { item } = selection;
  const c = item.call;
  const [editing, setEditing] = useState(selection.mode === 'outcome');
  const [outcome, setOutcome] = useState<CallOutcome | null>(null);
  const [retryOn, setRetryOn] = useState('');
  const [visitOn, setVisitOn] = useState('');
  const [site, setSite] = useState(c.propertyId ?? 'unknown');
  const [work, setWork] = useState('');
  const [checked, setChecked] = useState(false);
  const [note, setNote] = useState('');
  const [requestId] = useState(() => crypto.randomUUID());
  const retry = outcome && outcome !== 'pass' && outcome !== 'booked';
  const due = c.reminders.filter(r => r.dueOn <= today || outcome === 'pass');
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => post<CallReceipt>(`/api/crm/leads/${item.id}/call`, {
      requestId, expectedVersion: c.version, outcome,
      retryOn: retry && retryOn ? retryOn : undefined,
      visitOn: outcome === 'booked' && visitOn ? visitOn : undefined,
      propertyId: outcome === 'booked' && site !== 'unknown' ? site : undefined,
      newOpportunity: outcome === 'booked' && work === 'new' ? true : undefined,
      opportunityId: outcome === 'booked' && work && work !== 'new' ? work : undefined,
      bookingReviewed: c.bookingReview && checked ? true : undefined,
      note: note.trim() || undefined,
    }),
    onSuccess: result => saved(result, item.title),
    onError: () => void queryClient.invalidateQueries({ queryKey: ['/api/today'] }),
  });
  const busy = mutation.isPending;
  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
      <DialogContent className="grid-cols-[minmax(0,1fr)]">
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">{editing ? 'Record call outcome' : 'Original request'}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">{item.title}{editing && ` · ${c.title}`}</DialogDescription>
        </DialogHeader>
        {editing ? (
          <form className="@container min-w-0 space-y-4" onSubmit={e => { e.preventDefault(); if (outcome && !busy) mutation.mutate(); }}>
            <fieldset disabled={busy} className={cn(peerRow('columns'), 'min-w-0 grid-cols-2 gap-1 @3xs:grid-cols-3 @md:grid-flow-col @md:auto-cols-fr @md:grid-cols-none')}>
              <legend className="sr-only">Call outcome</legend>
              {c.allowedOutcomes.map(choice => <Button type="button" key={choice} size="sm"
                variant={outcome === choice ? 'secondary' : 'outline'} aria-pressed={outcome === choice}
                onClick={() => { setOutcome(choice); mutation.reset(); }}
                inset="tight" className={cn(peerLabel, 'min-w-0')}>
                {outcome === choice && <Check />}{CALL_LABELS[choice]}
              </Button>)}
            </fieldset>
            {retry && <FieldStack>
              <Label htmlFor="call-return">Return date</Label>
              <Input className="min-w-0" type="date" id="call-return" min={today} required value={outcome === 'no_answer' ? retryOn || today : retryOn} onChange={e => setRetryOn(e.target.value)} />
              <p className="text-small text-ink-muted">{outcome === 'no_answer' ? 'The call stays open. Choose a later date to move it out of Today.' : 'The reminder will come back on this date.'}</p>
            </FieldStack>}
            {outcome === 'booked' && c.opportunities.length > 0 && <FieldStack>
              <Label htmlFor="call-project">Opportunity</Label>
              <Select value={work} onValueChange={setWork} required>
                <SelectTrigger id="call-project" className="min-w-0"><SelectValue placeholder="Choose work" /></SelectTrigger>
                <SelectContent className="max-w-[calc(100vw-2rem)]">
                  {c.opportunities.map(o => <SelectItem key={o.id} value={o.id} className="whitespace-normal [overflow-wrap:anywhere]">{o.name}</SelectItem>)}
                  <SelectItem value="new">Separate project</SelectItem>
                </SelectContent>
              </Select>
            </FieldStack>}
            {outcome === 'booked' && c.sites.length > 0 && <FieldStack>
              <Label htmlFor="call-site">Project site</Label>
              <Select value={site} onValueChange={setSite}>
                <SelectTrigger id="call-site" className="min-w-0"><SelectValue /></SelectTrigger>
                <SelectContent className="max-w-[calc(100vw-2rem)]">
                  {!c.propertyId && <SelectItem value="unknown">Site to confirm</SelectItem>}
                  {c.sites.map(s => <SelectItem key={s.id} value={s.id} className="whitespace-normal [overflow-wrap:anywhere]">{s.address}</SelectItem>)}
                </SelectContent>
              </Select>
              {site === 'unknown' && <p className="text-small text-ink-muted">The site will need review in Opportunities.</p>}
            </FieldStack>}
            {outcome === 'booked' && <FieldStack>
              <Label htmlFor="call-visit">Consultation date (optional)</Label>
              <Input className="min-w-0" type="date" id="call-visit" value={visitOn} onChange={e => setVisitOn(e.target.value)} />
              <p className="text-small text-ink-muted">Records a booking in Opportunities. This does not schedule a visit or send a message.</p>
            </FieldStack>}
            {outcome === 'pass' && <p className="text-sm text-danger">This closes the lead and its reminders. The contact and history stay on file.</p>}
            {due.length > 1 && <details className="text-small text-ink-muted">
              <DisclosureSummary>Saving resolves {due.length} reminders</DisclosureSummary>
              {due.map(r => <p className="[overflow-wrap:anywhere]" key={r.id}>{shortDate(r.dueOn)} · {r.note || 'Follow-up'}</p>)}
            </details>}
            <FieldStack>
              <Label htmlFor="call-note">Note (optional)</Label>
              <Textarea id="call-note" rows={2} maxLength={500} value={note} onChange={e => setNote(e.target.value)} />
            </FieldStack>
            {mutation.error && <p role="alert" className="text-sm text-danger [overflow-wrap:anywhere]">{mutation.error instanceof ApiError ? mutation.error.message : 'Could not confirm the save. Check Today or retry this outcome.'}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button>
              <Button type="submit" variant={outcome === 'pass' ? 'destructive' : 'default'} disabled={!outcome || busy || (outcome === 'booked' && c.opportunities.length > 0 && !work)}>
                {busy ? 'Saving…' : outcome === 'pass' ? 'Pass on lead' : 'Save outcome'}
              </Button>
            </DialogFooter>
          </form>
        ) : <>
          <RequestDetails item={item} checked={checked} setChecked={setChecked} />
          <DialogFooter>
            <Button variant="outline" onClick={close}>Done</Button>
            {c.allowedOutcomes.length > 0 && <Button disabled={!!c.bookingReview && !checked} onClick={() => setEditing(true)}>Record outcome</Button>}
          </DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
  );
}

export function CallsToMake({ card, date }: { card: TodayCard; date: string }) {
  const [selection, setSelection] = useState<Open | null>(null);
  const [last, setLast] = useState<{ result: CallReceipt; name: string } | null>(null);
  const [offset, setOffset] = useState(0);
  const queryClient = useQueryClient();
  const page = useQuery<CallPage>({ queryKey: [`/api/crm/calls?offset=${offset}&limit=4`], enabled: offset > 0, refetchInterval: 120_000 });
  const data = offset === 0 ? card : page.data;
  const count = data?.count ?? card.count;
  const items = data?.items.filter(asEntry) ?? [];
  const failed = card.error || (offset > 0 && page.isError);
  const saved = (result: CallReceipt, name: string) => {
    setSelection(null);
    setLast({ result, name });
    setOffset(0);
    void queryClient.invalidateQueries({ predicate: q => /^\/api\/(today|crm\/)/.test(String(q.queryKey[0])) });
  };
  return (
    <section className="min-w-0 md:col-span-2 xl:col-span-3" data-testid="card-today-calls-to-make">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 className="text-[15px] font-semibold">
          Calls to make {!failed && <span className="ml-1 text-small tabular-nums text-ink-muted" data-testid="text-today-count-calls-to-make">{count}</span>}
        </h2>
        <Button asChild size="row" variant="ghost" tone="brand" inset="tight"><Link href="/pipeline">Pipeline <ChevronRight /></Link></Button>
      </div>
      <IntakeStatus />
      {items.some(i => i.call.sourcesUnavailable) && <p className="pb-2 text-small text-danger" role="alert">
        Original messages could not load. Refresh before recording an outcome.
      </p>}
      {last && <div role="status" className="mb-2 text-small text-ok [overflow-wrap:anywhere]">
        {last.name} · {CALL_LABELS[last.result.outcome]}{last.result.retryOn && ` · Follow up ${shortDate(last.result.retryOn)}`}
        {last.result.opportunityId && <Link className="ml-1 inline-flex h-11 items-center text-brand" href={`/proposals/opportunities?focus=${last.result.opportunityId}`}>Open opportunity <ChevronRight className="size-4" /></Link>}
      </div>}
      {failed ? <p role="alert" className="text-sm text-danger">Calls could not load.
        <Button variant="ghost" size="row" tone="brand" onClick={() => offset ? void page.refetch() : void queryClient.invalidateQueries({ queryKey: ['/api/today'] })}>Retry</Button>
      </p> : !data ? <p role="status" className="text-small text-ink-muted">Loading calls…</p> : items.length ? (
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
          {items.map(item => <CallRow key={item.id} item={item} today={date} open={setSelection} />)}
        </ul>
      ) : <p className="text-small text-ink-muted" data-testid="text-today-empty-calls-to-make">{offset ? 'No more calls on this page.' : card.empty}</p>}
      {(offset > 0 || (count ?? 0) > items.length) && <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2">
        <Button variant="ghost" size="row" tone="brand" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 4))}>Previous</Button>
        {!!items.length && <span className="text-small text-ink-muted">{offset + 1}–{offset + items.length} of {count}</span>}
        <Button variant="ghost" size="row" tone="brand" disabled={!items.length || offset + items.length >= (count ?? 0)} onClick={() => setOffset(offset + 4)}>Next</Button>
      </div>}
      {selection && <CallDialog selection={selection} today={date} close={() => setSelection(null)} saved={saved} />}
    </section>
  );
}
