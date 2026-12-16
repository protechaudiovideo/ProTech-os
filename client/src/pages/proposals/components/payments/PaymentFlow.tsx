import { EmbeddedCheckout, EmbeddedCheckoutProvider } from '@stripe/react-stripe-js';
import { ExternalLink, FlaskConical } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { formatCents } from '@shared/proposals/money';
import { formatInstant } from '@shared/proposals/dates';
import { downloadFromApi, errorMessage, ApiError } from '../../lib/api';
import { Banner, Button, Dialog, Field, Input, Segmented, useToast } from '../ui';
import { startCheckout, stripeFor, useRefreshPayment, useVerifyMicrodeposits, type PaymentRequestView } from './paymentsApi';

export const POLL_INTERVAL_MS = 5_000;
export const POLL_MAX = 12;
const STOP_STATUSES = new Set(['paid', 'refunded', 'disputed', 'failed', 'expired', 'verification_required']);

// ---------------------------------------------------------------------------
// Embedded checkout dialog
// ---------------------------------------------------------------------------
type CheckoutState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string; retryable: boolean }
  | { phase: 'ready'; clientSecret: string; sessionId: string; publishableKey: string };

function CheckoutDialog({ request, onClose, onCompleted }: { request: PaymentRequestView; onClose: () => void; onCompleted: () => void }) {
  const [state, setState] = useState<CheckoutState>({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [stripeError, setStripeError] = useState<string | null>(null);
  const completedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    setState({ phase: 'loading' });
    startCheckout(request.id)
      .then((r) => {
        if (cancelled) return;
        stripeFor(r.publishableKey)
          .then((s) => {
            if (!cancelled && !s) setStripeError('Stripe.js could not be loaded. Check your connection or content blockers and try again.');
          })
          .catch((e) => !cancelled && setStripeError(errorMessage(e)));
        setState({ phase: 'ready', clientSecret: r.clientSecret, sessionId: r.sessionId, publishableKey: r.publishableKey });
      })
      .catch((e) => {
        if (cancelled) return;
        setState({ phase: 'error', message: errorMessage(e), retryable: e instanceof ApiError ? e.retryable !== false && e.code !== 'not_payable' : true });
      });
    return () => {
      cancelled = true;
    };
  }, [request.id, attempt]);

  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={`Pay ${formatCents(request.amountCents)} — ${request.reference}`}
      description={`${request.projectName} · ${request.milestoneLabel}`}
      footer={
        <Button onClick={onClose}>{completedRef.current ? 'Done' : 'Close'}</Button>
      }
    >
      <div className="stack">
        <Banner kind="test" title="Stripe TEST mode — no real money moves">
          Use Stripe test cards (for example 4242 4242 4242 4242, any future date, any CVC) or Stripe test bank accounts. Bank payments can require provider-owned steps
          (bank login or microdeposit verification). A completed checkout is not the same as a settled ACH payment; ProTech OS marks a request paid only after Stripe
          confirms the payment succeeded.
        </Banner>
        {state.phase === 'loading' && (
          <div className="pay-checkout-frame pay-checkout-loading" aria-busy="true">
            <span className="muted small">Preparing secure Stripe checkout…</span>
          </div>
        )}
        {state.phase === 'error' && (
          <Banner kind="danger" title="Checkout could not be opened" action={state.retryable ? <Button size="s" onClick={() => setAttempt((a) => a + 1)}>Try again</Button> : undefined}>
            {state.message}
          </Banner>
        )}
        {stripeError && <Banner kind="danger">{stripeError}</Banner>}
        {state.phase === 'ready' && !stripeError && (
          <div className="pay-checkout-frame">
            <EmbeddedCheckoutProvider
              key={state.sessionId}
              stripe={stripeFor(state.publishableKey)}
              options={{
                clientSecret: state.clientSecret,
                onComplete: () => {
                  completedRef.current = true;
                  onCompleted();
                },
              }}
            >
              <EmbeddedCheckout className="pay-embedded" />
            </EmbeddedCheckoutProvider>
          </div>
        )}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Microdeposit verification dialog
// ---------------------------------------------------------------------------
function VerifyDialog({ request, onClose, onVerified }: { request: PaymentRequestView; onClose: () => void; onVerified: () => void }) {
  const expected = request.verification?.type ?? null;
  const [mode, setMode] = useState<'descriptor_code' | 'amounts'>(expected ?? 'descriptor_code');
  const [code, setCode] = useState('');
  const [a1, setA1] = useState('');
  const [a2, setA2] = useState('');
  const verify = useVerifyMicrodeposits();
  const toast = useToast();
  const codeValid = /^SM[A-Z0-9]{4}$/.test(code.trim().toUpperCase());
  const amt = (v: string) => (/^\d{1,2}$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= 99 ? Number(v) : null);
  const amountsValid = amt(a1) !== null && amt(a2) !== null;
  const submit = async () => {
    try {
      const res = await verify.mutateAsync({
        id: request.id,
        body: mode === 'descriptor_code' ? { descriptorCode: code.trim().toUpperCase() } : { amounts: [amt(a1)!, amt(a2)!] },
      });
      toast.show({ kind: 'success', message: `Bank account verified. Payment status: ${res.request.status === 'processing' ? 'processing (ACH debits take time to settle)' : res.request.status}.` });
      onVerified();
    } catch {
      /* error displayed inline; inputs preserved */
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !verify.isPending && onClose()}
      title="Verify bank microdeposits"
      description={`${request.reference} · ${formatCents(request.amountCents)} (TEST)`}
      footer={
        <>
          <Button onClick={onClose} disabled={verify.isPending}>
            Cancel
          </Button>
          <Button variant="primary" pending={verify.isPending} disabled={mode === 'descriptor_code' ? !codeValid : !amountsValid} onClick={submit}>
            Verify
          </Button>
        </>
      }
    >
      <div className="stack">
        <p className="small">
          Stripe sends test microdeposits to the bank account. Enter what the statement shows. Attempts are limited (3 tries with amounts, 10 with a descriptor code) and
          verification expires after 10 days. Verifying the account confirms ownership; it does not mean the payment has settled.
        </p>
        {request.verification?.arrivalDate && <p className="small muted">Expected arrival: {formatInstant(request.verification.arrivalDate, { dateStyle: 'medium' })}</p>}
        {expected === null && (
          <Segmented
            label="Microdeposit type"
            value={mode}
            onChange={setMode}
            options={[
              { id: 'descriptor_code', label: 'Descriptor code' },
              { id: 'amounts', label: 'Two amounts' },
            ]}
          />
        )}
        {mode === 'descriptor_code' ? (
          <Field label="6-character code from the statement" hint="Starts with SM, for example SM11AA.">
            {(p) => <Input {...p} value={code} maxLength={6} autoComplete="off" onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="SM____" style={{ fontFamily: 'var(--fl-font-mono)', letterSpacing: '0.12em' }} />}
          </Field>
        ) : (
          <div className="grid-2">
            <Field label="First deposit (cents)">{(p) => <Input {...p} inputMode="numeric" value={a1} onChange={(e) => setA1(e.target.value)} placeholder="32" />}</Field>
            <Field label="Second deposit (cents)">{(p) => <Input {...p} inputMode="numeric" value={a2} onChange={(e) => setA2(e.target.value)} placeholder="45" />}</Field>
          </div>
        )}
        {verify.error && <Banner kind="danger">{errorMessage(verify.error)}</Banner>}
        {request.verification?.hostedVerificationUrl && (
          <a className="small row" href={request.verification.hostedVerificationUrl} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={14} aria-hidden /> Or verify on Stripe’s hosted page
          </a>
        )}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Shared flow hook: checkout, verification, refresh, bounded polling, receipt
// ---------------------------------------------------------------------------
export function usePaymentFlow() {
  const refresh = useRefreshPayment();
  const toast = useToast();
  const [checkout, setCheckout] = useState<PaymentRequestView | null>(null);
  const [verifyFor, setVerifyFor] = useState<PaymentRequestView | null>(null);
  const [polling, setPolling] = useState<{ id: string; count: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshOnce = useCallback(
    async (id: string, quiet = false) => {
      try {
        const r = await refresh.mutateAsync(id);
        return r.request;
      } catch (e) {
        if (!quiet) toast.show({ kind: 'error', message: errorMessage(e) });
        return null;
      }
    },
    [refresh, toast],
  );

  const startPolling = useCallback((id: string) => setPolling({ id, count: 0 }), []);

  useEffect(() => {
    if (!polling) return;
    if (polling.count >= POLL_MAX) {
      setPolling(null);
      return;
    }
    timer.current = setTimeout(async () => {
      const req = await refreshOnce(polling.id, true);
      if (!req || STOP_STATUSES.has(req.status)) setPolling(null);
      else setPolling((p) => (p && p.id === polling.id ? { id: p.id, count: p.count + 1 } : p));
    }, polling.count === 0 ? 800 : POLL_INTERVAL_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [polling, refreshOnce]);

  const downloadReceipt = useCallback(
    async (req: PaymentRequestView) => {
      try {
        await downloadFromApi(`/api/payments/${encodeURIComponent(req.id)}/receipt.txt`, `fieldline-TEST-receipt-${req.reference}.txt`);
      } catch (e) {
        toast.show({ kind: 'error', message: errorMessage(e) });
      }
    },
    [toast],
  );

  const dialogs: ReactNode = (
    <>
      {checkout && (
        <CheckoutDialog
          request={checkout}
          onClose={() => {
            const id = checkout.id;
            setCheckout(null);
            void refreshOnce(id, true);
          }}
          onCompleted={() => startPolling(checkout.id)}
        />
      )}
      {verifyFor && (
        <VerifyDialog
          request={verifyFor}
          onClose={() => setVerifyFor(null)}
          onVerified={() => {
            const id = verifyFor.id;
            setVerifyFor(null);
            startPolling(id);
          }}
        />
      )}
    </>
  );

  return {
    openCheckout: setCheckout,
    openVerify: setVerifyFor,
    refresh: refreshOnce,
    refreshing: refresh.isPending ? (refresh.variables as string | undefined) ?? null : null,
    startPolling,
    pollingId: polling?.id ?? null,
    downloadReceipt,
    dialogs,
  };
}

export function TestModeNotice({ compact }: { compact?: boolean }) {
  return (
    <div className={`pay-test-notice ${compact ? 'compact' : ''}`} role="note">
      <FlaskConical size={16} aria-hidden />
      <span>
        <strong>TEST mode.</strong> Stripe test keys only — no real money moves, nothing is posted to QuickBooks.
      </span>
    </div>
  );
}

/** Creates (or reuses) a request then opens checkout for it. */
export async function createAndOpen(
  create: (b: { projectId: string; milestone: string }) => Promise<{ request: PaymentRequestView }>,
  body: { projectId: string; milestone: string },
  open: (r: PaymentRequestView) => void,
) {
  const res = await create(body);
  if (res.request.canCheckout) open(res.request);
  return res.request;
}

