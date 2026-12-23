// The client's pay page (docs/features/payments.md PAY-013..PAY-019): public, opened from the invoice's private link
// (/pay/<token>), made for phones. The invoice, what is due, the payment schedule, and paying by bank transfer (ACH,
// no fee) or card through Stripe's own fields. Only the local payment fixture simulates a fee.
// Card and bank numbers never touch ProTech OS. Also the receipt (/pay/<token>/receipt/<id>) and a printable
// invoice (/pay/<token>/invoice).
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { ArrowLeft, Building2, CheckCircle2, Clock, CreditCard, FileText, Loader2, Printer } from 'lucide-react';
import { BrandLogo } from '@/components/brand-logo';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ApiError, post } from '@/lib/api';
import { cn } from '@/lib/utils';

export interface PublicInvoice {
  serviceOffers?: Array<{key:string;terms:string}>;
  business: { name: string };
  invoice: {
    number: string; kind: string; kindLabel: string; label: string; status: string; issuedOn: string; dueDate: string | null;
    lines: Array<{ label: string; amountCents: number; detail: string | null }>;
    amountCents: number; paidCents: number; pendingCents: number; balanceCents: number; terms: string; overdue: boolean;
  };
  customer: { name: string | null; firstName: string | null };
  job: { name: string; number: string | null } | null;
  schedule: { totalCents: number; termsName: string; milestones: Array<{ label: string; percent: number; amountCents: number; dueDate: string | null; invoiceNumber: string | null; state: string }> } | null;
  payments: Array<{ id: string; receivedOn: string; amountCents: number; cardFeeCents: number; method: string; methodLabel: string; methodDetail: string | null; status: string; providerStatus: string | null; verifyUrl: string | null; refundedCents: number }>;
  pay: { available: boolean; reason: string | null; amountCents: number; mode: string; fake: boolean; publishableKey: string | null; cardFeePercent: number; cardFeeCents: number; achFeeCents: number };
}
interface Receipt extends PublicInvoice {
  authorizations?:Array<{terms:string;verified_at:string|null;revoked_at:string|null}>;
  receipt: { id: string; receivedOn: string; amountCents: number; cardFeeCents: number; appliedCents: number; method: string; methodLabel: string; methodDetail: string | null; status: string; providerStatus: string | null; refundedCents: number; reference: string | null };
}
interface Intent { intentId: string; clientSecret: string; publishableKey: string; fake: boolean; method: 'card' | 'ach'; amountCents: number; cardFeeCents: number; totalCents: number }
interface Refreshed { status: string | null; providerStatus: string | null; paymentId: string | null; failure: string | null; view: PublicInvoice }

export const money = (c: number) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
export const day = (ymd: string | null) => (ymd ? new Date(`${ymd}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '—');

const STATUS_TEXT: Record<string, string> = { issued: 'Due', sent: 'Due', partially_paid: 'Partly paid', paid: 'Paid', void: 'Cancelled', draft: 'Draft' };
const PAYMENT_TEXT: Record<string, string> = { succeeded: 'Paid', pending: 'Processing', refunded: 'Refunded', partially_refunded: 'Partly refunded', disputed: 'Disputed', failed: 'Failed' };

const stripes = new Map<string, Promise<Stripe | null>>();
const stripeFor = (key: string) => {
  if (!stripes.has(key)) stripes.set(key, loadStripe(key));
  return stripes.get(key)!;
};

function Shell({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="min-h-svh bg-muted/30 px-4 pb-6 print:bg-white print:p-0">
      <div className={cn('mx-auto space-y-4', wide ? 'max-w-3xl' : 'max-w-xl')}>
        <div className="top-row flex print:contents"><BrandLogo className="h-9 print:h-10" /></div>
        {children}
      </div>
    </div>
  );
}

function LoadError({ error }: { error: unknown }) {
  return (
    <Card><CardContent className="py-8 text-center text-sm" data-testid="text-pay-invalid">
      {error instanceof ApiError && error.status === 404 ? 'This payment link is not valid. Please ask ProTech for a new one.' : 'This page could not load. Please try again in a moment.'}
    </CardContent></Card>
  );
}

function Pill({ tone, children, testId }: { tone: 'good' | 'warn' | 'bad' | 'muted'; children: ReactNode; testId?: string }) {
  const cls = { good: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300', warn: 'bg-amber-500/15 text-amber-800 dark:text-amber-300', bad: 'bg-red-500/15 text-red-800 dark:text-red-300', muted: 'bg-muted text-muted-foreground' }[tone];
  return <span className={cn('inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium', cls)} data-testid={testId}>{children}</span>;
}

export function PayPage({ token }: { token: string }) {
  const qc = useQueryClient();
  const key = `/api/public/pay/${token}`;
  const { data, error, isLoading } = useQuery<PublicInvoice>({ queryKey: [key], retry: false, refetchOnWindowFocus: false });
  const [method, setMethod] = useState<'card' | 'ach' | null>(null);
  const [offers,setOffers]=useState<string[]>([]);
  const [payer,setPayer]=useState('');
  const [email,setEmail]=useState('');
  const [intent, setIntent] = useState<Intent | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Refreshed | null>(null);

  const finish = async (intentId: string) => {
    setBusy(true);
    try {
      const r = await post<Refreshed>(`${key}/refresh`, { intentId });
      qc.setQueryData([key], r.view);
      if (r.status === 'succeeded' && r.paymentId) { window.location.assign(`/pay/${token}/receipt/${r.paymentId}`); return; }
      if (r.status === 'failed') { setMessage(r.failure ?? 'The payment did not go through. Please try again.'); setIntent(null); setMethod(null); return; }
      setOutcome(r);
      setIntent(null);
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'We could not confirm the payment. Refresh this page in a moment.');
    } finally {
      setBusy(false);
    }
  };

  // Coming back from the bank or 3-D Secure: Stripe adds ?payment_intent=pi_… to the address.
  useEffect(() => {
    const pi = new URLSearchParams(window.location.search).get('payment_intent');
    if (pi) {
      window.history.replaceState(null, '', window.location.pathname);
      void finish(pi);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const start = async (m: 'card' | 'ach') => {
    if(offers.length && (!payer.trim()||!email.trim())) {
      setMessage('Enter the payer’s name and email, or uncheck automatic payments to pay only the deposit.');
      return;
    }
    setMethod(m);
    setMessage(null);
    setBusy(true);
    try {
      setIntent(await post<Intent>(`${key}/intent`, { method: m,...(offers.length?{consent:{offers,payer,email}}:{}) }));
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Payment could not start. Please try again.');
      setMethod(null);
    } finally {
      setBusy(false);
    }
  };

  if (isLoading) return <Shell><p className="text-sm text-muted-foreground">Loading…</p></Shell>;
  if (error || !data) return <Shell><LoadError error={error} /></Shell>;
  const inv = data.invoice;
  const pending = data.payments.filter((p) => p.status === 'pending');
  return (
    <Shell>
      <Card data-testid="card-invoice-summary">
        <CardContent className="space-y-3 py-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs uppercase tracking-wide text-muted-foreground">{inv.kindLabel === 'Invoice' ? 'Invoice' : inv.kindLabel + ' invoice'}</div>
              <h1 className="text-xl font-semibold" data-testid="text-invoice-number">{inv.number}</h1>
              <div className="text-sm text-muted-foreground">{data.customer.name}{data.job ? ` · ${data.job.name}` : ''}</div>
            </div>
            <Pill tone={inv.status === 'paid' ? 'good' : inv.status === 'void' ? 'muted' : inv.overdue ? 'bad' : 'warn'} testId="status-invoice">{inv.overdue && inv.status !== 'paid' ? 'Overdue' : STATUS_TEXT[inv.status] ?? inv.status}</Pill>
          </div>
          <div className="text-sm">{inv.label}</div>
          <div className="rounded-lg bg-muted/60 p-4">
            <div className="text-xs text-muted-foreground">{inv.status === 'paid' ? 'Paid in full' : 'Amount due'}</div>
            <div className="text-3xl font-semibold tabular-nums" data-testid="text-amount-due">{money(inv.status === 'paid' ? inv.amountCents : inv.balanceCents)}</div>
            <div className="mt-1 text-xs text-muted-foreground">
              {inv.dueDate && inv.status !== 'paid' ? `Due ${day(inv.dueDate)}` : `Issued ${day(inv.issuedOn)}`}
              {inv.paidCents > 0 && inv.status !== 'paid' ? ` · ${money(inv.paidCents)} of ${money(inv.amountCents)} paid` : ''}
            </div>
          </div>
          {pending.length > 0 && (
            <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm" data-testid="text-processing">
              <Clock className="mt-0.5 size-4 shrink-0" />
              <div>
                {pending.map((p) => p.providerStatus === 'verification_required' ? (
                  <p key={p.id}>Your bank needs a quick check: Stripe sent small deposits to your account. {p.verifyUrl ? <a className="font-medium underline" href={p.verifyUrl} target="_blank" rel="noreferrer">Verify your bank account</a> : 'Follow the email from Stripe to verify them.'}</p>
                ) : (
                  <p key={p.id}>Your bank payment of {money(p.amountCents)} is processing. Bank transfers take a few business days to clear; nothing else is needed from you.</p>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {outcome && (
        <Card data-testid="card-pay-outcome"><CardContent className="space-y-2 py-5 text-sm">
          <p className="flex items-center gap-2 font-medium"><Clock className="size-4" /> {outcome.providerStatus === 'verification_required' ? 'Almost done: verify your bank account' : 'Thank you! Your bank payment is processing.'}</p>
          <p className="text-muted-foreground">{outcome.providerStatus === 'verification_required' ? 'Stripe will send two small deposits to your account in 1–2 business days. Use the link above (or in Stripe’s email) to confirm them and finish paying.' : 'Bank transfers take a few business days to clear. We will email you a receipt.'}</p>
          {outcome.paymentId && <a className="inline-flex min-h-10 items-center font-medium text-primary underline" href={`/pay/${token}/receipt/${outcome.paymentId}`} data-testid="link-receipt">View your receipt</a>}
        </CardContent></Card>
      )}

      {data.pay.available && !outcome && (
        <Card data-testid="card-pay">
          <CardHeader className="pb-2"><CardTitle className="text-base">Pay {money(data.pay.amountCents)}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {data.pay.mode === 'test' && <p className="rounded bg-sky-500/10 px-2 py-1 text-xs text-sky-800 dark:text-sky-300" data-testid="text-test-mode">Test mode: no real money moves.</p>}
            {!!data.serviceOffers?.length && <fieldset disabled={busy||!!intent} className="space-y-3 rounded-md border p-3 text-sm">
              <legend className="px-1 font-semibold">Optional automatic payments</legend>
              <p>Only your project deposit and any displayed card fee are due today. Leave these unchecked to pay without saving a method for service.</p>
              {data.serviceOffers.map(o=><label key={o.key} className="flex min-h-11 items-start gap-3">
                <input type="checkbox" className="mt-1 size-5 shrink-0" checked={offers.includes(o.key)}
                  onChange={e=>setOffers(e.target.checked?[...offers,o.key]:offers.filter(k=>k!==o.key))}/>
                {o.terms}
              </label>)}
              {!!offers.length&&<>
                <label className="block">Payer’s full name<input autoComplete="name" value={payer} onChange={e=>setPayer(e.target.value)} className="block min-h-11 w-full rounded border bg-background px-2" /></label>
                <label className="block">Payer’s email<input type="email" autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} className="block min-h-11 w-full rounded border bg-background px-2" /></label>
                <p>Only the account holder may authorize. For another payer, request a separate setup link.</p>
              </>}
            </fieldset>}
            {!intent && (
              <div className="grid gap-2">
                <MethodButton icon={<Building2 />} title="Bank transfer (ACH)" note="No fee · log in to your bank, or enter your account details" onClick={() => void start('ach')} busy={busy && method === 'ach'} testId="button-pay-ach" />
                <MethodButton icon={<CreditCard />} title="Card" note={data.pay.cardFeeCents > 0 ? `A ${data.pay.cardFeePercent}% card processing fee (${money(data.pay.cardFeeCents)}) is added` : 'Credit or debit card'} onClick={() => void start('card')} busy={busy && method === 'card'} testId="button-pay-card" />
              </div>
            )}
            {data.pay.cardFeeCents > 0 && !intent && <p className="text-xs text-muted-foreground" data-testid="text-card-fee-note">Card payments include a {data.pay.cardFeePercent}% processing fee. Bank transfers have no fee.</p>}
            {intent && (
              <div className="space-y-3" data-testid="pay-form">
                <div className="flex items-center justify-between text-sm">
                  <span>{intent.method === 'card' ? 'Card' : 'Bank transfer (ACH)'}</span>
                  <button type="button" className="min-h-10 px-2 text-sm text-primary underline" onClick={() => { setIntent(null); setMethod(null); }} data-testid="button-change-method">Change</button>
                </div>
                <div className="space-y-1 rounded-md border p-3 text-sm tabular-nums">
                  <Row label="Invoice balance" value={money(intent.amountCents)} />
                  {intent.cardFeeCents > 0 && <Row label={`Card processing fee (${data.pay.cardFeePercent}%)`} value={money(intent.cardFeeCents)} />}
                  <Row label="You pay" value={money(intent.totalCents)} strong testId="text-pay-total" />
                </div>
                {intent.fake ? (
                  <FakeForm token={token} intent={intent} onDone={finish} />
                ) : (
                  <Elements stripe={stripeFor(intent.publishableKey)} options={{ clientSecret: intent.clientSecret, appearance: { theme: 'stripe' } }}>
                    <StripeForm token={token} intent={intent} onDone={finish} onError={setMessage} />
                  </Elements>
                )}
              </div>
            )}
            {message && <p className="text-sm text-destructive" role="alert" data-testid="text-pay-error">{message}</p>}
          </CardContent>
        </Card>
      )}
      {!data.pay.available && data.pay.reason && inv.status !== 'paid' && !outcome && pending.length === 0 && (
        <Card><CardContent className="py-4 text-sm text-muted-foreground" data-testid="text-pay-unavailable">{data.pay.reason}</CardContent></Card>
      )}

      <InvoiceDetails data={data} token={token} />
    </Shell>
  );
}

function Row({ label, value, strong, testId }: { label: string; value: string; strong?: boolean; testId?: string }) {
  return <div className={cn('flex justify-between gap-3', strong && 'border-t pt-1 font-semibold')}><span>{label}</span><span data-testid={testId}>{value}</span></div>;
}

function MethodButton({ icon, title, note, onClick, busy, testId }: { icon: ReactNode; title: string; note: string; onClick: () => void; busy: boolean; testId: string }) {
  return (
    <button type="button" onClick={onClick} disabled={busy} data-testid={testId}
      className="flex min-h-14 w-full items-center gap-3 rounded-lg border bg-background px-4 py-3 text-left transition hover:bg-accent disabled:opacity-60 [&_svg]:size-5 [&_svg]:shrink-0">
      {busy ? <Loader2 className="animate-spin" /> : icon}
      <span className="min-w-0"><span className="block font-medium">{title}</span><span className="block text-xs text-muted-foreground">{note}</span></span>
    </button>
  );
}

function StripeForm({ token, intent, onDone, onError }: { token: string; intent: Intent; onDone: (id: string) => Promise<void>; onError: (m: string | null) => void }) {
  const stripe = useStripe();
  const elements = useElements();
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!stripe || !elements) return;
    setBusy(true);
    onError(null);
    const { error } = await stripe.confirmPayment({ elements, confirmParams: { return_url: `${window.location.origin}/pay/${token}` }, redirect: 'if_required' });
    if (error) {
      onError(error.message ?? 'The payment did not go through.');
      setBusy(false);
      return;
    }
    await onDone(intent.intentId);
    setBusy(false);
  };
  return (
    <div className="space-y-3">
      <PaymentElement options={{ layout: 'tabs' }} />
      <Button className="h-12 w-full text-base" disabled={!stripe || busy} onClick={() => void submit()} data-testid="button-submit-payment">
        {busy ? <Loader2 className="animate-spin" /> : null} Pay {money(intent.totalCents)}
      </Button>
      {intent.method === 'ach' && <p className="text-xs text-muted-foreground">By paying, you authorize ProTech Audio & Video to debit your bank account for this amount, as shown by Stripe above.</p>}
    </div>
  );
}

/** Tests and local runs only: stands in for Stripe's fields (no network, no money). */
function FakeForm({ token, intent, onDone }: { token: string; intent: Intent; onDone: (id: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const go = async (outcome: 'succeeded' | 'processing' | 'failed' | 'verify') => {
    setBusy(true);
    await post(`/api/public/pay/${token}/fake/confirm`, { intentId: intent.intentId, outcome });
    await onDone(intent.intentId);
    setBusy(false);
  };
  return (
    <div className="space-y-2 rounded-md border border-dashed p-3" data-testid="fake-stripe">
      <p className="text-xs text-muted-foreground">Test payment form (a stand-in for Stripe).</p>
      {intent.method === 'card' ? (
        <>
          <Button className="h-12 w-full text-base" disabled={busy} onClick={() => void go('succeeded')} data-testid="button-submit-payment">Pay {money(intent.totalCents)}</Button>
          <Button variant="outline" className="h-11 w-full" disabled={busy} onClick={() => void go('failed')} data-testid="button-fake-decline">Use a card that is declined</Button>
        </>
      ) : (
        <>
          <Button className="h-12 w-full text-base" disabled={busy} onClick={() => void go('processing')} data-testid="button-submit-payment">Connect bank and pay {money(intent.totalCents)}</Button>
          <Button variant="outline" className="h-11 w-full" disabled={busy} onClick={() => void go('verify')} data-testid="button-fake-microdeposits">Enter account numbers (micro-deposits)</Button>
        </>
      )}
    </div>
  );
}

function InvoiceDetails({ data, token }: { data: PublicInvoice; token: string }) {
  const inv = data.invoice;
  const shown = data.payments.filter((p) => p.status !== 'pending');
  return (
    <>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Details</CardTitle></CardHeader>
        <CardContent className="space-y-1 text-sm" data-testid="list-invoice-lines">
          {inv.lines.map((l, i) => <Row key={i} label={l.label} value={money(l.amountCents)} />)}
          <Row label="Total" value={money(inv.amountCents)} strong />
          {inv.paidCents > 0 && <Row label="Paid" value={`−${money(inv.paidCents)}`} />}
          {inv.status !== 'void' && <Row label="Balance" value={money(inv.balanceCents)} strong />}
        </CardContent>
      </Card>
      {shown.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Payments</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm" data-testid="list-public-payments">
            {shown.map((p) => (
              <a key={p.id} href={`/pay/${token}/receipt/${p.id}`} className="flex min-h-10 items-center justify-between gap-2 rounded-md hover:bg-accent/50">
                <span className="min-w-0"><span className="block">{day(p.receivedOn)}</span><span className="block truncate text-xs text-muted-foreground">{p.methodDetail ?? p.methodLabel}</span></span>
                <span className="text-right tabular-nums"><span className="block">{money(p.amountCents)}</span><span className="block text-xs text-muted-foreground">{PAYMENT_TEXT[p.status] ?? p.status}</span></span>
              </a>
            ))}
          </CardContent>
        </Card>
      )}
      {data.schedule && <ScheduleCard schedule={data.schedule} current={inv.number} />}
      <Card>
        <CardContent className="space-y-3 py-4 text-sm">
          <p className="text-muted-foreground" data-testid="text-terms">{inv.terms}</p>
          <a href={`/pay/${token}/invoice`} className="inline-flex min-h-10 items-center gap-2 font-medium text-primary underline" data-testid="link-printable"><FileText className="size-4" /> Printable invoice (PDF)</a>
        </CardContent>
      </Card>
    </>
  );
}

function ScheduleCard({ schedule, current }: { schedule: NonNullable<PublicInvoice['schedule']>; current: string }) {
  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-base">Payment schedule</CardTitle></CardHeader>
      <CardContent className="space-y-2 text-sm" data-testid="list-schedule">
        <p className="text-xs text-muted-foreground">Contract total {money(schedule.totalCents)}</p>
        {schedule.milestones.map((m, i) => (
          <div key={i} className={cn('flex items-center justify-between gap-2 rounded-md px-2 py-1.5', m.invoiceNumber === current && 'bg-primary/5 ring-1 ring-primary/30')}>
            <span className="min-w-0"><span className="block">{m.label} <span className="text-muted-foreground">({m.percent}%)</span></span>{m.invoiceNumber && <span className="block text-xs text-muted-foreground">{m.invoiceNumber}{m.invoiceNumber === current ? ' · this invoice' : ''}</span>}</span>
            <span className="text-right tabular-nums"><span className="block">{money(m.amountCents)}</span><span className="block text-xs text-muted-foreground">{m.state === 'paid' ? 'Paid' : m.state === 'invoiced' ? 'Invoiced' : 'Later'}</span></span>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export function ReceiptPage({ token, paymentId }: { token: string; paymentId: string }) {
  const { data, error, isLoading } = useQuery<Receipt>({ queryKey: [`/api/public/pay/${token}/receipt/${paymentId}`], retry: false, refetchOnWindowFocus: false });
  if (isLoading) return <Shell><p className="text-sm text-muted-foreground">Loading…</p></Shell>;
  if (error || !data) return <Shell><LoadError error={error} /></Shell>;
  const r = data.receipt;
  const processing = r.status === 'pending';
  return (
    <Shell>
      <Card data-testid="card-receipt">
        <CardContent className="space-y-4 py-6">
          <div className="flex items-center gap-3">
            {processing ? <Clock className="size-8 text-amber-600" /> : <CheckCircle2 className="size-8 text-emerald-600" />}
            <div>
              <h1 className="text-xl font-semibold" data-testid="text-receipt-title">{processing ? 'Payment processing' : r.status === 'succeeded' ? 'Payment received' : PAYMENT_TEXT[r.status] ?? 'Payment'}</h1>
              <p className="text-sm text-muted-foreground">Thank you{data.customer.firstName ? `, ${data.customer.firstName}` : ''}.</p>
            </div>
          </div>
          <div className="space-y-1 rounded-md border p-3 text-sm tabular-nums">
            <Row label="Amount" value={money(r.amountCents)} strong testId="text-receipt-amount" />
            {r.cardFeeCents > 0 && <Row label="Includes card processing fee" value={money(r.cardFeeCents)} />}
            <Row label="Paid with" value={r.methodDetail ?? r.methodLabel} />
            <Row label="Date" value={day(r.receivedOn)} />
            <Row label="Invoice" value={data.invoice.number} />
            {r.reference && <Row label="Reference" value={r.reference} />}
            {r.refundedCents > 0 && <Row label="Refunded" value={money(r.refundedCents)} />}
            <Row label="Invoice balance now" value={money(data.invoice.balanceCents)} testId="text-receipt-balance" />
          </div>
          {!!data.authorizations?.length && <section className="space-y-2 border-t pt-3 text-sm">
            <h2 className="font-semibold">Future recurring payments</h2>
            <p>This receipt covers the deposit only. No service fees were collected.</p>
            {data.authorizations.map((a,i)=><p key={i}><strong>{a.revoked_at?'Revoked':a.verified_at?'Authorized':'Verification pending'}</strong> · {a.terms}</p>)}
          </section>}
          {processing && <p className="text-sm text-muted-foreground">Bank transfers take a few business days to clear. Nothing else is needed from you.</p>}
          <div className="flex flex-wrap gap-2 print:hidden">
            <Button variant="outline" className="h-11" onClick={() => window.print()}><Printer /> Print</Button>
            <Button variant="ghost" className="h-11" asChild><a href={`/pay/${token}`} data-testid="link-back-invoice"><ArrowLeft /> Back to the invoice</a></Button>
          </div>
        </CardContent>
      </Card>
    </Shell>
  );
}

/** Letter-size invoice for printing or "Save as PDF" (PAY-012). */
export function PrintableInvoice({ token }: { token: string }) {
  const { data, error, isLoading } = useQuery<PublicInvoice>({ queryKey: [`/api/public/pay/${token}`], retry: false, refetchOnWindowFocus: false });
  const url = useMemo(() => `${window.location.origin}/pay/${token}`, [token]);
  if (isLoading) return <Shell><p className="text-sm text-muted-foreground">Loading…</p></Shell>;
  if (error || !data) return <Shell><LoadError error={error} /></Shell>;
  const inv = data.invoice;
  return (
    <div className="min-h-svh bg-muted/30 px-4 pb-6 print:bg-white print:p-0">
      <div className="mx-auto max-w-3xl space-y-3">
        <div className="top-row flex flex-wrap gap-2 print:hidden">
          <Button className="h-11" onClick={() => window.print()} data-testid="button-print"><Printer /> Print or save as PDF</Button>
          <Button variant="ghost" className="h-11" asChild><a href={`/pay/${token}`}><ArrowLeft /> Back</a></Button>
        </div>
        <article className="space-y-6 rounded-lg bg-white p-6 text-sm text-black shadow-sm sm:p-10 print:rounded-none print:p-0 print:shadow-none" data-testid="printable-invoice">
          <header className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <img src="/brand/protech-logo-trim.png" alt="ProTech Audio & Video" className="h-12 w-auto" />
              <p className="mt-2 text-xs text-neutral-600">ProTech Audio &amp; Video</p>
            </div>
            <div className="text-right">
              <div className="text-2xl font-bold tracking-wide">INVOICE</div>
              <div className="font-semibold">{inv.number}</div>
              <div className="text-xs text-neutral-600">Issued {day(inv.issuedOn)}{inv.dueDate ? ` · Due ${day(inv.dueDate)}` : ''}</div>
              <div className="mt-1 text-xs font-semibold uppercase">{inv.status === 'paid' ? 'Paid' : inv.status === 'void' ? 'Void' : `Balance ${money(inv.balanceCents)}`}</div>
            </div>
          </header>
          <section className="grid gap-4 sm:grid-cols-2">
            <div><div className="text-xs uppercase text-neutral-500">Bill to</div><div className="font-medium">{data.customer.name ?? '—'}</div></div>
            {data.job && <div><div className="text-xs uppercase text-neutral-500">Project</div><div className="font-medium">{data.job.name}{data.job.number ? ` (${data.job.number})` : ''}</div></div>}
          </section>
          <table className="w-full border-collapse">
            <thead><tr className="border-b-2 border-black text-left"><th className="py-2">Description</th><th className="py-2 text-right">Amount</th></tr></thead>
            <tbody>
              {inv.lines.map((l, i) => <tr key={i} className="border-b border-neutral-200"><td className="py-2 pr-4">{l.label}{l.detail ? <div className="text-xs text-neutral-500">{l.detail}</div> : null}</td><td className="py-2 text-right tabular-nums">{money(l.amountCents)}</td></tr>)}
            </tbody>
            <tfoot className="tabular-nums [&_td:first-child]:pr-4">
              <tr><td className="pt-3 text-right font-semibold">Total</td><td className="pt-3 text-right font-semibold">{money(inv.amountCents)}</td></tr>
              {inv.paidCents > 0 && <tr><td className="text-right">Paid</td><td className="text-right">−{money(inv.paidCents)}</td></tr>}
              <tr><td className="text-right font-bold">Balance due</td><td className="text-right font-bold" data-testid="text-print-balance">{money(inv.status === 'void' ? 0 : inv.balanceCents)}</td></tr>
            </tfoot>
          </table>
          {data.schedule && (
            <section>
              <div className="mb-1 text-xs uppercase text-neutral-500">Payment schedule · contract total {money(data.schedule.totalCents)}</div>
              <table className="w-full border-collapse text-xs">
                <tbody>
                  {data.schedule.milestones.map((m, i) => (
                    <tr key={i} className={cn('border-b border-neutral-200', m.invoiceNumber === inv.number && 'font-semibold')}>
                      <td className="py-1">{m.label} ({m.percent}%)</td><td className="py-1">{m.invoiceNumber ?? ''}</td>
                      <td className="py-1">{m.state === 'paid' ? 'Paid' : m.state === 'invoiced' ? 'Invoiced' : 'Upcoming'}</td><td className="py-1 text-right tabular-nums">{money(m.amountCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
          <section className="space-y-1 border-t pt-4 text-xs text-neutral-700">
            <p>{inv.terms}</p>
            {inv.status !== 'paid' && inv.status !== 'void' && <p className="break-all">Pay online by bank transfer (ACH) or card.<span className="block font-medium">{url}</span></p>}
          </section>
        </article>
      </div>
    </div>
  );
}
