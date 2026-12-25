import { fieldLabelClass } from '@/components/ui/kit-styles';
// One parking ticket (PKT-020..PKT-024, PKT-041, PKT-060): the photos, what Claude read with what to check, the
// fields to correct (before payment), where it stands (Ben's decision, Penny's claim and report), and its history.
// Right after the upload this page asks the server to read it and shows "Reading the ticket…" meanwhile.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Ban, Check, CheckCircle2, ExternalLink, Gavel, Loader2, RefreshCw, Send, X } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { patch, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { dollars, MONEY_FIELDS, TICKET_FIELD_LABELS, TICKET_FIELDS, type ParkingTicketView, type TicketField } from '@shared/parking-tickets';
import { DueBadge, errorText, ParkingTabs, StatusBadge, when } from './common';
import { Section } from '../clean-kit';

type Draft = Record<TicketField, string>;

const toDraft = (t: ParkingTicketView): Draft => Object.fromEntries(TICKET_FIELDS.map((f) => {
  const v = t[f];
  return [f, v == null ? '' : MONEY_FIELDS.includes(f) ? ((v as number) / 100).toFixed(2) : String(v)];
})) as Draft;

const INPUT: Partial<Record<TicketField, { type?: string; inputMode?: 'decimal' | 'text'; placeholder?: string; upper?: boolean; max?: number }>> = {
  plate: { upper: true, max: 12 }, plateState: { upper: true, max: 2, placeholder: 'PA' }, issueDate: { type: 'date' }, issueTime: { type: 'time' },
  dueDate: { type: 'date' }, fineCents: { inputMode: 'decimal', placeholder: '0.00' }, penaltyCents: { inputMode: 'decimal', placeholder: '0.00' },
  amountDueCents: { inputMode: 'decimal', placeholder: '0.00' }, agency: { placeholder: 'Philadelphia Parking Authority' },
};

function fromDraft(f: TicketField, s: string): unknown {
  const v = s.trim();
  if (!v) return null;
  if (MONEY_FIELDS.includes(f)) {
    const n = Number(v.replace(/[$,\s]/g, ''));
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : undefined;
  }
  return v;
}

export function TicketPage({ id }: { id: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = [`/api/parking-tickets/${id}`];
  const { data: t, error, isLoading } = useQuery<ParkingTicketView>({
    queryKey: key,
    refetchInterval: (q) => (q.state.data && (q.state.data.readStatus === 'reading' || q.state.data.status === 'sent_to_penny') ? 4000 : false),
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const photoOpener = useRef<HTMLButtonElement>(null);
  const [paidOpen, setPaidOpen] = useState(false);
  const started = useRef(false);
  const set = (v: ParkingTicketView) => { qc.setQueryData(key, v); void qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/api/parking-tickets?') || q.queryKey[0] === '/api/today' || String(q.queryKey[0]).startsWith('/api/inbox') }); };
  const act = useMutation({
    mutationFn: ({ url, body }: { url: string; body?: unknown }) => post<ParkingTicketView>(url, body ?? {}),
    onSuccess: (v) => { set(v); setDraft(null); },
    onError: (err) => toast({ title: 'Not done', description: errorText(err), variant: 'destructive' }),
  });
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => patch<ParkingTicketView>(`/api/parking-tickets/${id}`, body),
    onSuccess: (v) => { set(v); setDraft(null); toast({ title: 'Saved', description: v.statusLabel }); },
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });

  // Just uploaded: read it now (the server reads each ticket once at a time).
  useEffect(() => {
    if (t && t.readStatus === 'pending' && t.can.read && !started.current) {
      started.current = true;
      act.mutate({ url: `/api/parking-tickets/${id}/read` });
    }
  }, [t, id, act]);

  if (isLoading) return <div className="mx-auto max-w-3xl p-2 text-sm text-muted-foreground">Loading…</div>;
  if (error || !t) return <div className="mx-auto max-w-3xl"><ParkingTabs /><p className="text-sm text-destructive">{errorText(error)}</p></div>;

  const reading = t.readStatus === 'pending' || t.readStatus === 'reading' || (act.isPending && act.variables?.url.endsWith('/read'));
  const d = draft ?? toDraft(t);
  const changed = TICKET_FIELDS.filter((f) => draft && draft[f] !== toDraft(t)[f]);
  const bad = changed.filter((f) => fromDraft(f, d[f]) === undefined);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (bad.length) { toast({ title: 'Check the amounts', description: `${bad.map((f) => TICKET_FIELD_LABELS[f]).join(', ')}: use a number like 51.00.`, variant: 'destructive' }); return; }
    save.mutate(Object.fromEntries(changed.map((f) => [f, fromDraft(f, d[f])])));
  };

  return (
    <div className="mx-auto max-w-3xl">
      <ParkingTabs />
      <PageHeader
        title={t.citationNumber ? `Ticket #${t.citationNumber}` : 'Parking ticket'}
        description={[t.takenBy.name, when(t.createdAt), t.vehicle, t.job?.name].filter(Boolean).join(' · ')}
        actions={<span className="flex flex-wrap items-center gap-1.5"><DueBadge t={t} /><StatusBadge t={t} /></span>}
        className="mb-4"
      />
      <div className="space-y-5">
        {!reading && t.status === 'needs_review' && (
          <p className="flex flex-wrap justify-between gap-2 rounded-xl bg-surface p-3 text-sm">
            <strong>{dollars(t.payAmountCents) || 'Amount unknown'}</strong>
            <span>{t.dueDate ? 'Due ' + t.dueDate : 'Check the due date'}</span>
          </p>
        )}
        {reading && (
          <div className="flex items-center gap-2 rounded-xl bg-surface-sunk px-4 py-2.5 text-sm" data-testid="text-reading">
            <Loader2 className="size-4 animate-spin" /> Reading the ticket… this takes a few seconds.
          </div>
        )}
        {!reading && t.reviewReasons.length > 0 && t.status === 'needs_review' && (
          <div className="rounded-xl bg-warn-soft px-4 py-3 text-sm" data-testid="review-reasons">
            <p className="mb-1 flex items-center gap-1 font-medium"><AlertTriangle className="size-4" /> Needs a look before Ben sees it</p>
            <ul className="list-disc space-y-1 pl-5">{t.reviewReasons.map((r) => <li key={r}>{r}</li>)}</ul>
            {t.duplicateOf && <p className="mt-2"><Link href={`/parking-tickets/${t.duplicateOf.id}`} className="font-medium text-primary underline-offset-2 hover:underline">Open the other ticket</Link></p>}
          </div>
        )}
        <StandsCard t={t} />

        {t.images.length > 0 && (
          <div className="flex gap-2 overflow-x-auto pb-1" data-testid="ticket-photos">
            {t.images.map((i, n) => (
              <button key={i.id} type="button" onClick={event => { photoOpener.current = event.currentTarget; setPhoto(i.url); }}
                className="kit-photo-target relative shrink-0 overflow-hidden rounded-lg ring-1 ring-line" aria-label={`Open photo ${n + 1}`} data-testid={`button-ticket-photo-${n}`}>
                <img src={i.thumbUrl} alt="" className="h-32 w-24 object-cover" />
              </button>
            ))}
          </div>
        )}

        <Section title="What the ticket says">
          <div className="px-4 py-3">
            <form onSubmit={submit} className="space-y-3" data-testid="form-ticket-fields">
              {(['check', 'details'] as const).map(group => {
                const fields = TICKET_FIELDS.filter(f => {
                  const uncertain = t.flags[f] === 'low_confidence' || t.flags[f] === 'unreadable';
                  return group === 'check' ? uncertain : !uncertain;
                });
                if (!fields.length) return null;
                return <fieldset key={group} className="min-w-0">
                  <legend className="mb-2 text-sm font-medium">{group === 'check' ? 'Check against the photo' : 'Ticket details'}</legend>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
                    {fields.map(f => {
                      const flag = t.flags[f];
                      const o = INPUT[f] ?? {};
                      const wide = f === 'violationText' || f === 'location' || f === 'agency';
                      return (
                        <label key={f} className={cn(fieldLabelClass, 'text-sm', wide && 'col-span-2')}>
                          <span className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-ink-muted">
                            {TICKET_FIELD_LABELS[f]}
                            {flag === 'low_confidence' && <span className="rounded bg-amber-500/15 px-1.5 text-xs text-amber-800 dark:text-amber-300" data-testid={`flag-${f}`}>Check this</span>}
                            {flag === 'unreadable' && <span className="rounded bg-amber-500/15 px-1.5 text-xs text-amber-800 dark:text-amber-300" data-testid={`flag-${f}`}>Could not read</span>}
                            {flag === 'edited' && <span className="rounded bg-muted px-1.5 text-xs text-muted-foreground" data-testid={`flag-${f}`}>Typed in</span>}
                          </span>
                          <Input
                            value={d[f]} type={o.type ?? 'text'} inputMode={o.inputMode} placeholder={o.placeholder} maxLength={o.max}
                            disabled={!t.can.edit || save.isPending}
                            onChange={(e) => setDraft({ ...d, [f]: o.upper ? e.target.value.toUpperCase() : e.target.value })}
                            data-field-tone={flag === 'low_confidence' || flag === 'unreadable' ? 'attention' : undefined}
                            className={MONEY_FIELDS.includes(f) ? 'tabular-nums' : undefined}
                            data-testid={`input-ticket-${f}`}
                          />
                        </label>
                      );
                    })}
                  </div>
                </fieldset>;
              })}
              <p className="text-sm">To pay: <span className="font-mono font-medium" data-testid="text-pay-amount">{dollars(t.payAmountCents) || '—'}</span></p>
              {t.can.edit && (
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" size="sm" disabled={!changed.length || save.isPending} data-testid="button-save-fields"><Check /> Save changes</Button>
                  {changed.length > 0 && <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>Undo</Button>}
                </div>
              )}
            </form>
          </div>
        </Section>

        <div className="flex flex-wrap gap-2" data-testid="ticket-actions">
          {t.can.confirm && <Button size="sm" onClick={() => act.mutate({ url: `/api/parking-tickets/${id}/confirm` })} disabled={act.isPending || changed.length > 0} data-testid="button-confirm-ticket"><Send /> Looks right: send to Ben</Button>}
          {t.can.approve && (
            <>
              <Button size="sm" onClick={() => act.mutate({ url: `/api/parking-tickets/${id}/decide`, body: { decision: 'approve' } })} disabled={act.isPending} data-testid="button-approve-ticket"><Check /> Approve {dollars(t.ppaAmountCents ?? t.payAmountCents)}</Button>
              <Button size="sm" variant="outline" onClick={() => act.mutate({ url: `/api/parking-tickets/${id}/decide`, body: { decision: 'dispute' } })} disabled={act.isPending} data-testid="button-dispute-ticket"><Gavel /> Dispute</Button>
              <Button size="sm" variant="outline" onClick={() => act.mutate({ url: `/api/parking-tickets/${id}/decide`, body: { decision: 'void' } })} disabled={act.isPending} data-testid="button-dontpay-ticket"><Ban /> Don’t pay</Button>
            </>
          )}
          {t.can.retry && <Button size="sm" onClick={() => act.mutate({ url: `/api/parking-tickets/${id}/retry` })} disabled={act.isPending} data-testid="button-retry-ticket"><RefreshCw /> Send to Penny again</Button>}
          {t.can.read && !reading && t.readStatus !== 'pending' && <Button size="sm" variant="outline" onClick={() => act.mutate({ url: `/api/parking-tickets/${id}/read`, body: { again: true } })} disabled={act.isPending} data-testid="button-read-again"><RefreshCw /> Read again</Button>}
          {t.can.markPaid && <Button size="sm" variant="outline" onClick={() => setPaidOpen(true)} data-testid="button-mark-paid"><CheckCircle2 /> Mark paid</Button>}
          {t.can.void && !t.can.approve && <Button size="sm" variant="ghost" onClick={() => { if (window.confirm('Not paying this ticket? (A wrong photo or a duplicate.)')) act.mutate({ url: `/api/parking-tickets/${id}/void` }); }} disabled={act.isPending} data-testid="button-void-ticket"><X /> Not paying</Button>}
        </div>

        {t.events.length > 0 && (
          <Section title="History">
              <ol className="space-y-2 px-4 py-3 text-sm" data-testid="ticket-history">
                {t.events.map((e, n) => (
                  <li key={n} className="min-w-0"><span className="text-xs text-muted-foreground">{when(e.at)}{e.by ? ` · ${e.by}` : ''}</span><span className="block break-words">{e.text}</span></li>
                ))}
              </ol>
          </Section>
        )}
      </div>

      <Dialog open={!!photo} onOpenChange={(o) => { if (!o) setPhoto(null); }}>
        <DialogContent className="max-w-3xl p-2" data-testid="dialog-ticket-photo"
          onCloseAutoFocus={event => { event.preventDefault(); photoOpener.current?.focus(); }}>
          <DialogHeader className="sr-only"><DialogTitle>Ticket photo</DialogTitle><DialogDescription>The photo as it was taken.</DialogDescription></DialogHeader>
          {photo && <img src={photo} alt="Parking ticket" className="max-h-[80dvh] w-full object-contain" />}
        </DialogContent>
      </Dialog>
      {paidOpen && <MarkPaidDialog t={t} onClose={() => setPaidOpen(false)} onDone={(v) => { set(v); setPaidOpen(false); }} />}
    </div>
  );
}

function StandsCard({ t }: { t: ParkingTicketView }) {
  const lines: Array<{ label: string; value: React.ReactNode }> = [];
  if (t.approval) lines.push({ label: 'Approved', value: `${dollars(t.approval.amountCents)} by ${t.approval.auto ? 'the auto-pay limit' : t.approval.by ?? 'Ben'}${t.approval.at ? `, ${when(t.approval.at)}` : ''}` });
  if (t.status === 'awaiting_approval') lines.push({ label: 'Waiting for', value: 'Ben’s yes in the inbox' });
  if (t.status === 'ready_to_pay') lines.push({ label: 'Next', value: 'Penny pays it on the PPA site' });
  if (t.claim) lines.push({ label: 'Penny', value: `${t.claim.by} is paying it (until ${when(t.claim.until)})` });
  if (t.ppaAmountCents != null) lines.push({ label: 'PPA amount', value: dollars(t.ppaAmountCents) });
  if (t.failureReason) lines.push({ label: 'Could not pay', value: t.failureReason });
  if (t.payment) {
    lines.push({ label: 'Paid', value: `${dollars(t.payment.amountCents)}${t.payment.paidAt ? `, ${when(t.payment.paidAt)}` : ''}${t.payment.by ? ` by ${t.payment.by}` : ''}` });
    if (t.payment.confirmationNumber) lines.push({ label: 'PPA confirmation', value: <span className="font-mono">{t.payment.confirmationNumber}</span> });
    if (t.payment.receiptFileUrl) lines.push({ label: 'Receipt', value: <a href={t.payment.receiptFileUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary">Open <ExternalLink className="size-3" /></a> });
    if (t.payment.receiptUrl) lines.push({ label: 'Receipt link', value: <a href={t.payment.receiptUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 break-all text-primary">PPA receipt <ExternalLink className="size-3" /></a> });
    if (t.payment.receiptText) lines.push({ label: 'Receipt', value: <span className="whitespace-pre-line">{t.payment.receiptText}</span> });
  }
  if (!lines.length) return null;
  return (
    <Section testId="card-ticket-stands" bodyClassName="divide-y divide-line">
        {lines.map((l, i) => <p key={i} className="min-w-0 break-words px-4 py-2 text-sm"><span className="text-muted-foreground">{l.label}: </span>{l.value}</p>)}
    </Section>
  );
}

function MarkPaidDialog({ t, onClose, onDone }: { t: ParkingTicketView; onClose: () => void; onDone: (v: ParkingTicketView) => void }) {
  const { toast } = useToast();
  const [amount, setAmount] = useState(t.payAmountCents != null ? (t.payAmountCents / 100).toFixed(2) : '');
  const [conf, setConf] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const cents = Math.round(Number(amount.replace(/[$,]/g, '')) * 100);
  const go = async () => {
    setBusy(true);
    try { onDone(await post<ParkingTicketView>(`/api/parking-tickets/${t.id}/mark-paid`, { amountCents: cents, confirmationNumber: conf || undefined, note: note || undefined })); }
    catch (err) { toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md" data-testid="dialog-mark-paid">
        <DialogHeader><DialogTitle>Mark paid</DialogTitle><DialogDescription>Paid outside Penny (at the window, or a ticket from another agency).</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <label className={cn(fieldLabelClass, 'text-sm')}>Amount paid (dollars)<Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
          <label className={cn(fieldLabelClass, 'text-sm')}>Confirmation number<Input value={conf} onChange={(e) => setConf(e.target.value)} /></label>
          <label className={cn(fieldLabelClass, 'text-sm')}>Note<Input value={note} onChange={(e) => setNote(e.target.value)} /></label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={go} disabled={busy || !(cents >= 0) || !amount.trim()} data-testid="button-save-paid">Mark paid</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
