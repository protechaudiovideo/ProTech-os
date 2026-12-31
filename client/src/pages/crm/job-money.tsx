import { LayoutRow } from '@/components/ui/layout-stack';
import { ChoiceField } from '@/components/ui/choice-field';
import { TextActionDialog } from '@/components/ui/text-action-dialog';
import { OwnerGuide } from '../service/OwnerGuide';
// Money and closeout on the job hub (docs/features/money-service.md): the Invoices tab (milestone tracker, pre-send
// check, Ben's approval, invoice number, payment; office only), the Labor tab (budgeted vs clocked hours) and the
// Closeout tab (installed per line, change orders, service register, client guide, service plan, final invoice).
// The server decides who may see and do what; the page only shows what it is given.
import { useState } from 'react';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Circle, Copy, ExternalLink, FileText, ListChecks, Plus, Receipt, ShieldCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { del, patch, post, put } from '@/lib/api';
import { cn } from '@/lib/utils';
import { MILESTONE_STATUS_LABELS, type MilestoneStatus } from '@shared/money';
import { PLAN_TIERS } from '@shared/service';
import { Chip, longDay, MILESTONE_TONE, shortDay, todayYmd, useAct, usd } from '../money/common';
import { InstallationEvidence } from './installation-evidence';
import { CollectionPanel } from '../money/collection-review';
import { FollowUpControl } from '../money/follow-up';
import type { FollowUpHold } from '@shared/money';
import type { JobHistoryReview } from '@shared/job-invoice-history';
import { JobHistory, ReviewCharge } from '../money/job-history';
import { BillingCard, CopyPayLink } from '../money/billing';
import { JobHandover } from './job-handover';

// ---------- Invoices (MNY-010..025) ----------

interface Check { key: string; label: string; ok: boolean; detail: string }
interface Milestone {
  id: string; seq: number; label: string; percent: number; trigger: string; triggerLabel: string; dueDate: string | null; dueSource: string; status: MilestoneStatus; daysOverdue: number;
  scheduledCents: number; amountCents: number; amountChanged: boolean; approvalStatus: string; approvalNote: string | null;
  invoiceNumber: string | null; invoiceUrl: string | null; invoicedAt: string | null; paidAt: string | null; paidCents: number | null; paidSource: string | null; paymentRef: string | null;
  followUpHold: FollowUpHold | null; requiresReview: boolean;
  reminders: Array<{ level: number; status: string; textStatus: string | null; detail: string | null }>;
}
interface IssuedInvoice { id: string; number: string; status: string; balanceCents: number; pendingCents: number; sendState: string; sendDetail: string | null; payUrl: string }
interface InvoicesView {
  history: JobHistoryReview | null;
  schedule: { terms: string; termsName: string; totalCents: number; totalSource: string; acceptedOn: string | null } | null;
  milestones: Milestone[]; checks: Record<string, Check[]>; protechInvoices?: Record<string, IssuedInvoice>;
  sources: { proposalCents: number | null; proposalNames: string[]; proposalHasSchedule: boolean; dtoolsCents: number | null };
  permissions: { finances: boolean; approve: boolean };
}

const TOTAL_SOURCE: Record<string, string> = { proposal: 'accepted proposal', dtools: 'job price', manual: 'typed in' };

export function InvoicesTab({ jobId }: { jobId: string }) {
  const { data, isLoading } = useQuery<InvoicesView>({ queryKey: [`/api/money/jobs/${jobId}/invoices`] });
  const [setup, setSetup] = useState(false);
  if (isLoading || !data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const paid = data.milestones.filter((m) => m.paidAt).reduce((t, m) => t + (m.paidCents ?? m.amountCents), 0);
  const invoiced = data.milestones.filter((m) => m.invoicedAt).reduce((t, m) => t + m.amountCents, 0);
  return (
    <div className="space-y-4" data-testid="tab-invoices">
      {data.permissions.finances && <Link href={`/accounting?jobId=${jobId}`} className="text-sm text-primary hover:underline" data-testid="job-accounting">View this job in Accounting</Link>}
      {data.history && <JobHistory history={data.history} />}
      <BillingCard jobId={jobId} history={data.history} title={data.history ? 'ProTech OS invoices and payments' : undefined} />
      {!data.schedule || setup ? (
        <ScheduleSetup jobId={jobId} view={data} onDone={() => setSetup(false)} />
      ) : (
        <Card density="compact">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4 text-sm">
            <div>
              <div className="font-medium" data-testid="text-invoice-terms">{data.schedule.termsName}</div>
              <div className="text-muted-foreground">{usd(data.schedule.totalCents)} from the {TOTAL_SOURCE[data.schedule.totalSource] ?? data.schedule.totalSource} · invoiced {usd(invoiced)} · paid {usd(paid)}</div>
            </div>
            {!data.sources.proposalHasSchedule && !data.milestones.some((m) => m.invoiceNumber || m.invoicedAt || m.paidAt) && <Button size="sm" variant="outline" onClick={() => setSetup(true)} data-testid="button-change-terms">Change terms or total</Button>}
          </CardContent>
        </Card>
      )}
      {data.schedule && !setup && data.milestones.map((m) => <MilestoneCard key={m.id} jobId={jobId} history={data.history} m={m} signed={data.sources.proposalHasSchedule || data.schedule?.terms === 'proposal'} checks={data.checks[m.id]} approve={data.permissions.approve} issued={data.protechInvoices?.[m.id] ?? null} />)}
      <p className="text-xs text-muted-foreground">ProTech OS issues each milestone’s invoice (INV-…) with a pay link for the client, card or bank. An invoice already sent from QuickBooks can still be recorded by its number.</p>
    </div>
  );
}

function ScheduleSetup({ jobId, view, onDone }: { jobId: string; view: InvoicesView; onDone: () => void }) {
  const act = useAct();
  const [terms, setTerms] = useState(view.sources.proposalHasSchedule ? 'proposal' : 'standard');
  const auto = view.sources.proposalCents ?? view.sources.dtoolsCents;
  const [total, setTotal] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const body: Record<string, unknown> = { terms };
    if (total.trim()) body.totalCents = Math.round(Number(total) * 100);
    const ok = await act(() => put(`/api/money/jobs/${jobId}/invoices/schedule`, body), 'Invoice schedule saved');
    setBusy(false);
    if (ok) onDone();
  };
  return (
    <Card density="compact" data-testid="card-invoice-setup">
      <CardHeader className="pb-3">
        <CardTitle>Set up invoicing</CardTitle>
        {view.history && !view.sources.proposalHasSchedule && <p className="text-small text-ink-muted">
          Use the signed agreement. If neither split matches, leave the schedule unset and review any new charge manually.
        </p>}
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
        <FieldStack>
          <Label htmlFor="inv-terms">Payment terms</Label>
          <ChoiceField id="inv-terms" className="w-full" disabled={view.sources.proposalHasSchedule} value={terms} onChange={(e) => setTerms(e.target.value)} data-testid="select-invoice-terms">
            {view.sources.proposalHasSchedule && <option value="proposal">From the accepted proposal</option>}
            <option value="standard">Existing home or other 50/40/10</option>
            <option value="newConstruction">New construction 30/30/30/10</option>
          </ChoiceField>
        </FieldStack>
        <FieldStack>
          <Label htmlFor="inv-total">Contract total</Label>
          <Input disabled={view.sources.proposalHasSchedule} id="inv-total" type="number" min={0} step="0.01" inputMode="decimal" placeholder={auto ? `${(auto / 100).toFixed(2)} (${view.sources.proposalCents ? 'proposal' : 'job price'})` : 'Type the total'}
            value={total} onChange={(e) => setTotal(e.target.value)} data-testid="input-invoice-total" />
        </FieldStack>
        <div className="flex items-end gap-2">
          <Button onClick={save} disabled={busy || (!auto && !total.trim())} data-testid="button-save-schedule">Save schedule</Button>
          {view.schedule && <Button variant="ghost" onClick={onDone}>Cancel</Button>}
        </div>
      </CardContent>
    </Card>
  );
}

function MilestoneCard({ jobId, m, checks, approve, issued, signed, history }: { history: JobHistoryReview | null; jobId: string; m: Milestone; signed: boolean; checks?: Check[]; approve: boolean; issued: IssuedInvoice | null }) {
  const act = useAct();
  const [dialog, setDialog] = useState<null | 'invoiced' | 'paid' | 'edit' | 'review'>(null);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const issue = async () => {
    const archiveReview = history?.needsReconciliation ? { revision: history.revision, distinctCharge: true } : undefined;
    if (await act(() => post('/api/money/milestones/' + m.id + '/issue', { archiveReview }), 'Invoice issued')) setDialog(null);
  };
  const failed = (checks ?? []).filter((c) => !c.ok);
  const earned = !!checks?.some(c => c.key === 'evidence' && c.ok);
  const editableDate = ['date', 'mid_project'].includes(m.trigger);
  const sameNumber = !!(m.invoicedAt && m.invoiceNumber && m.invoiceNumber === issued?.number);
  const external = m.invoiceUrl && <a href={m.invoiceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-primary hover:underline">open <ExternalLink className="size-3" /></a>;
  const paid = m.paidAt ? `paid ${longDay(m.paidAt)}${m.paidSource === 'qbo' ? ' (QuickBooks)' : ''}${m.paymentRef ? ` · ${m.paymentRef}` : ''}` : null;
  const issuedDetails = issued && [
    sameNumber && paid,
    issued.status === 'paid' && !(sameNumber && paid) && 'paid',
    issued.status !== 'paid' && `${usd(issued.balanceCents)} open`,
    issued.pendingCents > 0 && `${usd(issued.pendingCents)} clearing`,
    issued.sendState === 'held' && `not emailed${issued.sendDetail ? `: ${issued.sendDetail}` : ''}`,
    issued.sendState === 'awaiting_approval' && 'waiting for Ben to send',
    issued.sendState === 'sent' && 'sent',
  ].filter(Boolean).join(' · ');
  return (
    <Card density="compact" data-testid={`card-milestone-${m.seq}`}>
      <CardContent className="space-y-3 py-4 text-sm">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="font-medium">{m.label} <span className="text-muted-foreground">· {m.percent}%</span></div>
            <div className="text-xs text-muted-foreground">{m.dueDate ? `Due ${shortDay(m.dueDate)}` : 'No due date yet'} · {m.dueSource}</div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold tabular-nums" data-testid={`text-milestone-amount-${m.seq}`}>{usd(m.amountCents)}</span>
            {m.amountChanged && <Chip tone="warn">Changed from {usd(m.scheduledCents)}</Chip>}
            <Chip tone={MILESTONE_TONE[m.status]} testId={`status-milestone-${m.seq}`}>{MILESTONE_STATUS_LABELS[m.status]}{m.status === 'overdue' ? ` ${m.daysOverdue} days` : ''}</Chip>
          </div>
        </div>
        {!earned && !m.invoicedAt && m.requiresReview && <Chip tone="warn">Needs review</Chip>}
        {!earned && !m.invoicedAt && approve && ['prewire_complete', 'first_install_day', 'substantial_completion'].includes(m.trigger) &&
          <Link className="block text-sm text-primary hover:underline" href={'/projects/' + jobId + '?tab=closeout'}>Review work dates in Closeout</Link>}
        {!m.invoicedAt && checks && (
          <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2" data-testid={`list-checks-${m.seq}`}>
            {checks.map((c) => (
              <li key={c.key} className="flex items-start gap-1.5 text-xs">
                {c.ok ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-green-600" /> : <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />}
                <span><span className="font-medium">{c.label}:</span> <span className="text-muted-foreground">{c.detail}</span></span>
              </li>
            ))}
          </ul>
        )}
        {m.approvalStatus === 'pending' && <div className="text-xs text-amber-700 dark:text-amber-400" data-testid={`text-approval-${m.seq}`}>Waiting for Ben’s approval.</div>}
        {m.approvalStatus === 'approved' && !m.invoicedAt && <div className="text-xs text-green-700 dark:text-green-400" data-testid={`text-approval-${m.seq}`}>{issued ? 'Approved by Ben.' : 'Approved by Ben: issue the invoice here, or record the number of one sent from QuickBooks.'}</div>}
        {m.approvalStatus === 'declined' && <div className="text-xs text-red-700 dark:text-red-400">Sent back{m.approvalNote ? `: ${m.approvalNote}` : ''}.</div>}
        {m.invoicedAt && !sameNumber && (
          <div className="text-xs text-muted-foreground">
            Invoice <span className="font-medium text-foreground" data-testid={`text-invoice-number-${m.seq}`}>{m.invoiceNumber}</span>{' '}
            {external}
            {paid && ` · ${paid}`}
          </div>
        )}
        {issued && (
          <div className="flex items-center gap-2 text-xs" data-testid={`text-protech-invoice-${m.seq}`}>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 [overflow-wrap:anywhere]">
              <Link href={`/invoices/${issued.id}`} className="inline-flex items-center font-medium text-primary hover:underline">
                <span>Invoice <span data-testid={sameNumber ? `text-invoice-number-${m.seq}` : undefined}>{issued.number}</span></span>
              </Link>
              {sameNumber && external}
              <span className="text-muted-foreground">{issuedDetails}</span>
            </div>
            {issued.status !== 'paid' && issued.status !== 'void' && (
              <CopyPayLink link={issued.payUrl} size="sm" variant="ghost" aria-label="Copy pay link"
                className="shrink-0 max-[360px]:px-1">
                <Copy />
                <span className="max-[360px]:hidden">Copy pay link</span>
                <span className="hidden max-[360px]:inline">Pay link</span>
              </CopyPayLink>
            )}
          </div>
        )}
        {!issued && m.invoicedAt && !m.paidAt && <FollowUpControl subject="milestones" id={m.id} hold={m.followUpHold} />}
        {!issued && m.invoicedAt && !m.paidAt && <CollectionPanel subject="milestones" id={m.id} />}
        {m.reminders.length > 0 && (
          <div className="text-xs text-muted-foreground">{m.reminders.map(r => 'Day ' + r.level + ' · ' + r.status +
            (r.textStatus === 'draft' ? ' · text draft' : '') + (r.detail ? ' · ' + r.detail : '')).join(' / ')}</div>
        )}
        <div className="flex flex-wrap gap-2">
          {!m.invoicedAt && m.approvalStatus !== 'pending' && m.approvalStatus !== 'approved' && (
            <Button size="sm" disabled={failed.length > 0} onClick={() => act(() => post(`/api/money/milestones/${m.id}/request-approval`), 'Sent to Ben for approval')} data-testid={`button-request-approval-${m.seq}`}>
              <ShieldCheck /> Send for approval
            </Button>
          )}
          {approve && m.approvalStatus === 'pending' && (
            <>
              <Button size="sm" disabled={!earned} onClick={() => act(() => post(`/api/money/milestones/${m.id}/decide`, { decision: 'approve' }), 'Approved')} data-testid={`button-approve-invoice-${m.seq}`}>Approve</Button>
              <TextActionDialog
                title="Send milestone back?" label="Why send it back? (optional)" description={m.label}
                submitLabel="Send back"
                onConfirm={note => void act(() => post(`/api/money/milestones/${m.id}/decide`, { decision: 'decline', note }), 'Sent back')}
              >
                <Button size="sm" variant="outline">Send back</Button>
              </TextActionDialog>
            </>
          )}
          {!issued && !m.invoicedAt && !m.paidAt && <Button size="sm" disabled={!earned} variant="outline" onClick={() => {
            if (!history?.needsReconciliation) void issue();
            else { setConfirmed(null); setDialog('review'); }
          }} data-testid={`button-issue-invoice-${m.seq}`}><FileText /> {history?.needsReconciliation ? 'Review before issuing' : 'Issue invoice now'}</Button>}
          {!issued && !m.invoicedAt && (m.approvalStatus === 'approved' || approve) && <Button size="sm" variant="outline" disabled={!earned} onClick={() => setDialog('invoiced')} data-testid={`button-record-invoice-${m.seq}`}><Receipt /> Record an invoice</Button>}
          {!m.paidAt && <Button size="sm" variant="outline" onClick={() => setDialog('paid')} data-testid={`button-mark-paid-${m.seq}`}>Mark paid</Button>}
          {!issued && !m.invoicedAt && (!signed || editableDate) && <Button size="sm" variant="ghost" onClick={() => setDialog('edit')} data-testid={`button-edit-milestone-${m.seq}`}>{signed ? 'Set agreed date' : 'Change date or amount'}</Button>}
          {m.paidAt && approve && <Button size="sm" variant="ghost" onClick={() => act(() => del(`/api/money/milestones/${m.id}/paid`), 'Payment undone')}>Undo payment</Button>}
        </div>
      </CardContent>
      {dialog === 'review' && history?.needsReconciliation && <Dialog open onOpenChange={open => { if (!open) setDialog(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Review prior billing</DialogTitle>
            <DialogDescription>{m.label} · {usd(m.amountCents)}. If an earlier invoice covers this milestone, record that invoice instead.</DialogDescription>
          </DialogHeader>
          <ReviewCharge history={history} cents={m.amountCents} checked={confirmed === history.revision}
            onChange={v => setConfirmed(v ? history.revision : null)} />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDialog(null)}>Cancel</Button>
            <Button disabled={!earned || confirmed !== history.revision} onClick={() => void issue()}>Issue invoice</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
      {dialog === 'invoiced' && <RecordInvoiceDialog m={m} admin={approve} onClose={() => setDialog(null)} />}
      {dialog === 'paid' && <MarkPaidDialog m={m} onClose={() => setDialog(null)} />}
      {dialog === 'edit' && <EditMilestoneDialog signed={signed} m={m} onClose={() => setDialog(null)} />}
    </Card>
  );
}

function RecordInvoiceDialog({ m, admin, onClose }: { m: Milestone; admin: boolean; onClose: () => void }) {
  const act = useAct();
  const [number, setNumber] = useState('');
  const [url, setUrl] = useState('');
  const [override, setOverride] = useState('');
  const needsOverride = admin && m.approvalStatus !== 'approved';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Record the invoice</DialogTitle><DialogDescription>{m.label}, {usd(m.amountCents)}. The number from QuickBooks.</DialogDescription></DialogHeader>
        <div className="grid gap-3">
          <FieldStack><Label htmlFor="inv-number">Invoice number</Label><Input id="inv-number" value={number} onChange={(e) => setNumber(e.target.value)} data-testid="input-invoice-number" /></FieldStack>
          <FieldStack><Label htmlFor="inv-url">Link (optional)</Label><Input id="inv-url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} /></FieldStack>
          {needsOverride && <FieldStack><Label htmlFor="inv-why">Why record it without the approval step</Label><Input id="inv-why" value={override} onChange={(e) => setOverride(e.target.value)} placeholder="e.g. Sent from QuickBooks last week" data-testid="input-invoice-override" /></FieldStack>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!number.trim() || (needsOverride && !override.trim())} data-testid="button-save-invoice"
            onClick={async () => { if (await act(() => post(`/api/money/milestones/${m.id}/invoiced`, { invoiceNumber: number.trim(), invoiceUrl: url.trim() || undefined, override: override.trim() || undefined }), 'Invoice recorded')) onClose(); }}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MarkPaidDialog({ m, onClose }: { m: Milestone; onClose: () => void }) {
  const act = useAct();
  const [on, setOn] = useState(todayYmd());
  const [ref, setRef] = useState('');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Mark paid</DialogTitle><DialogDescription>{m.label}, {usd(m.amountCents)}. Nothing is charged; this records a payment that came in.</DialogDescription></DialogHeader>
        <div className="grid gap-3">
          <FieldStack><Label htmlFor="paid-on">Paid on</Label><Input id="paid-on" type="date" value={on} onChange={(e) => setOn(e.target.value)} /></FieldStack>
          <FieldStack><Label htmlFor="paid-ref">Reference (check number, ACH…)</Label><Input id="paid-ref" value={ref} onChange={(e) => setRef(e.target.value)} data-testid="input-payment-ref" /></FieldStack>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button data-testid="button-save-payment" onClick={async () => { if (await act(() => post(`/api/money/milestones/${m.id}/paid`, { paidOn: on, ref: ref.trim() || undefined }), 'Payment recorded')) onClose(); }}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditMilestoneDialog({ m, signed, onClose }: { m: Milestone; signed: boolean; onClose: () => void }) {
  const act = useAct();
  const [due, setDue] = useState(m.dueDate ?? '');
  const [amount, setAmount] = useState((m.amountCents / 100).toFixed(2));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{m.label}</DialogTitle><DialogDescription>The schedule says {usd(m.scheduledCents)}. {signed ? 'Use the date in the signed agreement.' : 'Entering a date cannot confirm work on site.'}</DialogDescription></DialogHeader>
        <div className="grid gap-3">
          <FieldStack><Label htmlFor="ms-due">Due date</Label><Input id="ms-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} data-testid="input-milestone-due" /></FieldStack>
          {!signed && <FieldStack><Label htmlFor="ms-amount">Amount</Label><Input id="ms-amount" type="number" step="0.01" min={0} value={amount} onChange={(e) => setAmount(e.target.value)} /></FieldStack>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button data-testid="button-save-milestone" onClick={async () => {
            if (await act(() => patch(`/api/money/milestones/${m.id}`, { dueDate: due || null, ...(signed ? {} : { amountCents: Math.round(Number(amount) * 100) }) }), 'Saved')) onClose();
          }}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------- Labor (MNY-050) ----------

interface Labor {
  budgetHours: number | null; actualHours: number; varianceHours: number | null; usedPercent: number | null; budgetSource: string | null; proposalHours: number | null; proposalHoursFrom?: 'protech' | 'dtools' | null; note: string | null;
  byWorker: Array<{ name: string; hours: number }>; byType: Array<{ type: string; hours: number }>; openEntries: number; linkedProjects: number;
}
const TYPE_LABELS: Record<string, string> = { 'on-site': 'On site', 'service-call': 'Service call', consultation: 'Consultation', warehouse: 'Warehouse', remote: 'Remote', drive: 'Drive' };

export function LaborTab({ jobId }: { jobId: string }) {
  const act = useAct();
  const { data, isLoading } = useQuery<Labor>({ queryKey: [`/api/money/jobs/${jobId}/labor`] });
  const [budget, setBudget] = useState('');
  if (isLoading || !data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const pct = data.usedPercent ?? 0;
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3" data-testid="tab-labor">
      <Card density="compact" className="lg:col-span-2">
        <CardHeader className="pb-3"><CardTitle>Budget vs clocked hours</CardTitle></CardHeader>
        <CardContent className="space-y-4 text-sm">
          <div className="grid grid-cols-3 gap-3">
            <div><div className="text-xs text-muted-foreground">Budget</div><div className="text-lg font-semibold tabular-nums" data-testid="text-labor-budget">{data.budgetHours != null ? `${data.budgetHours} h` : '—'}</div>
              <div className="text-xs text-muted-foreground">{data.budgetSource === 'manual' ? 'Set by hand' : data.budgetSource === 'proposal' ? (data.proposalHoursFrom === 'dtools' ? 'From the imported quote' : 'From the proposal') : 'Not set'}</div></div>
            <div><div className="text-xs text-muted-foreground">Clocked</div><div className="text-lg font-semibold tabular-nums" data-testid="text-labor-actual">{data.actualHours} h</div></div>
            <div><div className="text-xs text-muted-foreground">Variance</div><div className={cn('text-lg font-semibold tabular-nums', (data.varianceHours ?? 0) > 0 ? 'text-red-700 dark:text-red-400' : 'text-green-700 dark:text-green-400')} data-testid="text-labor-variance">{data.varianceHours != null ? `${data.varianceHours > 0 ? '+' : ''}${data.varianceHours} h` : '—'}</div></div>
          </div>
          {data.usedPercent != null && (
            <div>
              <div className="h-2 overflow-hidden rounded-full bg-muted"><div className={cn('h-full', pct > 100 ? 'bg-red-500' : pct > 85 ? 'bg-amber-500' : 'bg-green-600')} style={{ width: `${Math.min(100, pct)}%` }} /></div>
              <div className="mt-1 text-xs text-muted-foreground">{pct}% of the budget used</div>
            </div>
          )}
          {data.linkedProjects === 0 && <p className="text-xs text-amber-700 dark:text-amber-400">No Timeclock project is linked to this job yet, so no hours count here. Link one from Timeclock → Projects.</p>}
          {data.openEntries > 0 && <p className="text-xs text-muted-foreground">{data.openEntries} clock-in{data.openEntries === 1 ? ' is' : 's are'} still open and not counted yet.</p>}
          {data.budgetHours != null && <p className="text-xs text-muted-foreground" data-testid="text-labor-warnings">Ben and the project managers are told at 80% and at 100% of the budget (Automations).</p>}
          <div className="flex flex-wrap items-end gap-2">
            <FieldStack><Label htmlFor="labor-budget">Budgeted hours</Label><Input id="labor-budget" className="w-36" type="number" min={0} step="0.5" placeholder={data.budgetHours != null ? String(data.budgetHours) : 'e.g. 40'} value={budget} onChange={(e) => setBudget(e.target.value)} data-testid="input-labor-budget" /></FieldStack>
            <Button size="sm" disabled={!budget.trim()} onClick={async () => { if (await act(() => put(`/api/money/jobs/${jobId}/labor/budget`, { budgetHours: Number(budget) }), 'Budget saved')) setBudget(''); }} data-testid="button-save-budget">Save</Button>
            {data.budgetSource === 'manual' && data.proposalHours != null && <Button size="sm" variant="ghost" onClick={() => act(() => put(`/api/money/jobs/${jobId}/labor/budget`, { budgetHours: null }), 'Using the proposal hours')}>Use the proposal ({data.proposalHours} h)</Button>}
          </div>
        </CardContent>
      </Card>
      <Card density="compact">
        <CardHeader className="pb-3"><CardTitle>Who and where</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          {data.byWorker.length === 0 && <p className="text-muted-foreground">No hours yet.</p>}
          {data.byWorker.map((w) => <div key={w.name} className="flex justify-between"><span>{w.name}</span><span className="tabular-nums">{w.hours} h</span></div>)}
          {data.byType.length > 0 && <div className="border-t pt-2">{data.byType.map((t) => <div key={t.type} className="flex justify-between text-muted-foreground"><span>{TYPE_LABELS[t.type] ?? t.type}</span><span className="tabular-nums">{t.hours} h</span></div>)}</div>}
        </CardContent>
      </Card>
    </div>
  );
}

// ---------- Closeout (MNY-070..077) ----------

interface Closeout {
  steps: Array<{ key: string; label: string; done: boolean; detail: string | null }>;
  lines: Array<{ id: string; name: string; location: string | null; required: number; installed: number; tracked: boolean; hold: boolean; done: boolean; productCheckOpen?: boolean; checkProjectId?: string }>;
  openChangeOrders: Array<{ id: string; seq: number; status: string; lines: number }>;
  site: { id: string; name: string } | null;
  plan: { tierName: string; billingPeriod: string; renewalDate: string } | null;
  planDecision: { decision: string } | null;
  finalEligible: boolean;
  finalMilestone: { state: string; label: string; invoiced: boolean; triggeredAt: string | null } | null;
  racks: Array<{ id: string; name: string }>;
  ready: boolean; sealing: boolean;
  permissions: { runsJobs: boolean; field: boolean; finances: boolean; approve: boolean };
}

export function CloseoutTab({ jobId }: { jobId: string }) {
  const act = useAct();
  const { data, isLoading } = useQuery<Closeout>({ queryKey: [`/api/money/jobs/${jobId}/closeout`] });
  const [planOpen, setPlanOpen] = useState(false);
  const [ack, setAck] = useState('');
  if (isLoading || !data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const runs = data.permissions.runsJobs;
  const step = (k: string) => data.steps.find((s) => s.key === k)!;
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3" data-testid="tab-closeout">
      <Link className="text-sm text-brand lg:col-span-3" href={`/service/contracts?jobId=${jobId}`}>Service contracts</Link>
      <div className="min-w-0 space-y-4 lg:col-span-2">
        {data.permissions.field && <InstallationEvidence key={'install-' + jobId} jobId={jobId} />}
        <JobHandover key={jobId} jobId={jobId} />
        <Card density="compact">
          <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2"><ListChecks className="size-4" /> Installed, line by line</CardTitle></CardHeader>
          <CardContent className="divide-y p-0 text-sm" data-testid="list-closeout-lines">
            {data.lines.length === 0 && <p className="px-6 pb-4 text-muted-foreground">No materials list is linked to this job.</p>}
            {data.lines.map((l) => (
              <div key={l.id} className={cn('flex items-center justify-between gap-3 px-4 py-2.5 sm:px-6', l.productCheckOpen && 'flex-wrap gap-y-2')}>
                <div className={cn('min-w-0', l.productCheckOpen && 'flex-auto [overflow-wrap:anywhere]')}>
                  <div className={cn('font-medium', !l.productCheckOpen && 'truncate')}>{l.name}</div>
                  <div className="text-xs text-muted-foreground">{[l.location, `${l.installed} of ${l.required} installed`].filter(Boolean).join(' · ')}</div>
                </div>
                {l.productCheckOpen || (l.hold && !l.tracked) ? (
                  <div className="flex max-w-full flex-wrap items-center gap-2">
                    <Chip tone="warn">Equipment on hold</Chip>
                    {l.checkProjectId ? (
                      <Button asChild size="sm" variant="outline">
                        <Link href={'/inventory/staging?projectId=' + encodeURIComponent(l.checkProjectId) + '&itemId=' + encodeURIComponent(l.id)}>
                          Check equipment
                        </Link>
                      </Button>
                    ) : <span className="text-xs text-ink-muted">Ask the project manager</span>}
                    {!l.tracked && l.installed > 0 && data.permissions.field && (
                      <Button size="sm" variant="ghost" aria-label={'Undo installation of ' + l.name}
                        onClick={() => act(() => post(`/api/money/jobs/${jobId}/closeout/lines/${l.id}/installed`, { installed: false }), 'Marked not installed')}>
                        Undo
                      </Button>
                    )}
                  </div>
                ) : l.tracked ? (
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <Chip tone={l.hold ? 'warn' : l.done ? 'good' : 'muted'}>{l.hold ? 'Review needed' : l.done ? 'Installed' : 'In progress'}</Chip>
                    <span className="text-xs text-ink-muted">Inventory staging</span>
                  </div>
                ) : l.done ? (
                  <div className="flex shrink-0 items-center gap-2">
                    <Chip tone="good" testId={`installed-${l.id}`}>Installed</Chip>
                    {data.permissions.field && <Button size="sm" variant="ghost" onClick={() => act(() => post(`/api/money/jobs/${jobId}/closeout/lines/${l.id}/installed`, { installed: false }), 'Marked not installed')}>Undo</Button>}
                  </div>
                ) : data.permissions.field ? (
                  <Button size="sm" variant="outline" className="shrink-0" onClick={() => act(() => post(`/api/money/jobs/${jobId}/closeout/lines/${l.id}/installed`, { installed: true }), 'Confirmed installed')} data-testid={`button-confirm-installed-${l.id}`}>Confirm installed</Button>
                ) : <Chip>Not yet</Chip>}
              </div>
            ))}
          </CardContent>
        </Card>
        {runs && (
          <Card density="compact">
            <CardHeader className="pb-3"><CardTitle>Service and billing</CardTitle></CardHeader>
            <CardContent className="space-y-4 text-sm">
              {data.openChangeOrders.length > 0 && !step('change_orders').done && (
                <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/40">
                  <div className="font-medium">{data.openChangeOrders.length} change order{data.openChangeOrders.length === 1 ? '' : 's'} not sent to the client</div>
                  <a href={`/projects/${jobId}?tab=change-orders`} className="text-xs text-primary hover:underline">Open change orders</a>
                  <div className="flex flex-wrap gap-2"><Input density="compact" className="max-w-xs" aria-label="Reason for leaving change orders unsent" placeholder="Or say why that is fine" value={ack} onChange={(e) => setAck(e.target.value)} />
                    <Button size="sm" variant="outline" disabled={ack.trim().length < 3} onClick={() => act(() => post(`/api/money/jobs/${jobId}/closeout/change-orders/ack`, { note: ack.trim() }), 'Noted')}>Acknowledge</Button></div>
                </div>
              )}
              <LayoutRow>
                <Button size="sm" variant="outline" onClick={() => act(() => post<{ added: number }>(`/api/money/jobs/${jobId}/closeout/register`), 'Added to the service register')} data-testid="button-closeout-register">
                  <Plus /> {step('register').done ? 'Update the service register' : 'Add to the service register'}
                </Button>
                {data.site && <Link href={`/service/sites/${data.site.id}`} className="text-xs text-primary hover:underline" data-testid="link-closeout-site">{data.site.name}</Link>}
              </LayoutRow>
              <OwnerGuide jobId={jobId} />
              {data.racks.length > 0 && (
                <div className="text-xs text-muted-foreground">Rack printouts: {data.racks.map((r, i) => <span key={r.id}>{i ? ', ' : ''}<a className="text-primary hover:underline" href={`/api/rackbuilder/racks/${r.id}/print.pdf`} target="_blank" rel="noreferrer">{r.name}</a></span>)}</div>
              )}
              <LayoutRow>
                {data.plan ? <span data-testid="text-closeout-plan">{data.plan.tierName} plan ({data.plan.billingPeriod}), renews {longDay(data.plan.renewalDate)}</span>
                  : data.planDecision?.decision === 'declined' ? <span className="text-muted-foreground" data-testid="text-closeout-plan">Service plan declined</span>
                    : <>
                      <Button size="sm" variant="outline" onClick={() => setPlanOpen(true)} data-testid="button-closeout-plan">Enroll in a service plan</Button>
                      <TextActionDialog
                        title="Client declined the service plan?" label="Note (optional)" submitLabel="Record decline"
                        onConfirm={note => void act(() => post(`/api/money/jobs/${jobId}/closeout/plan`, { decision: 'declined', note }), 'Recorded: no plan')}
                      >
                        <Button size="sm" variant="ghost" data-testid="button-closeout-plan-declined">Client declined</Button>
                      </TextActionDialog>
                    </>}
              </LayoutRow>
              <div className="border-t pt-3">
                <Button size="sm" disabled={!data.finalEligible || step('final_invoice').done} onClick={() => act(() => post(`/api/money/jobs/${jobId}/closeout/final-invoice`, {}), 'Final installment sent to the office for review')} data-testid="button-final-invoice">
                  <Receipt /> {step('final_invoice').done ? 'Final installment recorded' : 'Notify office of handover'}
                </Button>
                <p className="mt-1 text-xs text-muted-foreground">{step('final_invoice').detail}</p>
              </div>
            </CardContent>
          </Card>
        )}
      </div>
      <Card density="compact" className="self-start">
        <CardHeader className="pb-3"><CardTitle>Closeout</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm" data-testid="list-closeout-steps">
          {data.steps.map((s) => (
            <div key={s.key} className="flex items-start gap-2" data-testid={`closeout-step-${s.key}`} data-done={s.done}>
              {s.done ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-green-600" /> : <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
              <div><div className={cn(s.done && 'text-muted-foreground')}>{s.label}</div>{s.detail && <div className="text-xs text-muted-foreground">{s.detail}</div>}</div>
            </div>
          ))}
          {data.ready && <Badge className="mt-2" data-testid="badge-closeout-done">Closed out</Badge>}
        </CardContent>
      </Card>
      {planOpen && <EnrollDialog jobId={jobId} onClose={() => setPlanOpen(false)} />}
    </div>
  );
}

function EnrollDialog({ jobId, onClose }: { jobId: string; onClose: () => void }) {
  const act = useAct();
  const [tier, setTier] = useState<string>('priority');
  const [period, setPeriod] = useState('annual');
  const [start, setStart] = useState(todayYmd());
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Service plan</DialogTitle><DialogDescription>Annual billing is 10% off. Nothing is charged from ProTech OS: billing stays where it is today.</DialogDescription></DialogHeader>
        <div className="grid gap-3">
          <FieldStack><Label htmlFor="plan-tier">Plan</Label>
            <ChoiceField id="plan-tier" className="w-full" value={tier} onChange={(e) => setTier(e.target.value)} data-testid="select-plan-tier">
              {PLAN_TIERS.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
            </ChoiceField></FieldStack>
          <div className="grid grid-cols-2 gap-3">
            <FieldStack><Label htmlFor="plan-period">Billing</Label>
              <ChoiceField id="plan-period" className="w-full" value={period} onChange={(e) => setPeriod(e.target.value)}><option value="annual">Yearly (10% off)</option><option value="monthly">Monthly</option></ChoiceField></FieldStack>
            <FieldStack><Label htmlFor="plan-start">Starts</Label><Input id="plan-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></FieldStack>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button data-testid="button-save-plan" onClick={async () => { if (await act(() => post(`/api/money/jobs/${jobId}/closeout/plan`, { decision: 'enrolled', tier, billingPeriod: period, startDate: start }), 'Enrolled')) onClose(); }}>Enroll</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

