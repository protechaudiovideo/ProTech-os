import { CreditCard, Download, RefreshCw, ShieldCheck } from 'lucide-react';
import { Badge, Button } from '../ui';
import { STATUS_LABELS, statusTone, type PaymentRequestView } from './paymentsApi';
import type { usePaymentFlow } from './PaymentFlow';

export function PaymentStatusBadge({ request, polling }: { request: Pick<PaymentRequestView, 'status'>; polling?: boolean }) {
  return (
    <span className="row" style={{ gap: 4, display: 'inline-flex' }}>
      <Badge tone={statusTone(request.status)}>{STATUS_LABELS[request.status]}</Badge>
      {polling && <span className="xs muted" aria-live="polite">checking…</span>}
    </span>
  );
}

/** Row actions for a payment request; only offers what the server says is allowed. */
export function PaymentActions({ request, flow, compact }: { request: PaymentRequestView; flow: ReturnType<typeof usePaymentFlow>; compact?: boolean }) {
  const size = compact ? 's' : 's';
  const refreshing = flow.refreshing === request.id;
  return (
    <div className="row pay-actions">
      {request.canCheckout && (
        <Button size={size} variant="primary" icon={<CreditCard aria-hidden />} disabled={request.busy} onClick={() => flow.openCheckout(request)}>
          {request.status === 'ready' && request.hasSession ? 'Resume checkout' : 'Pay (TEST)'}
        </Button>
      )}
      {request.status === 'verification_required' && (
        <Button size={size} variant="signal" icon={<ShieldCheck aria-hidden />} disabled={request.busy} onClick={() => flow.openVerify(request)}>
          Verify deposits
        </Button>
      )}
      {request.status === 'paid' && (
        <Button size={size} icon={<Download aria-hidden />} onClick={() => void flow.downloadReceipt(request)}>
          TEST receipt
        </Button>
      )}
      {request.hasSession && (
        <Button
          size={size}
          variant="ghost"
          iconOnly={compact}
          pending={refreshing}
          icon={<RefreshCw aria-hidden />}
          aria-label={`Refresh status of ${request.reference}`}
          title="Refresh status from Stripe"
          onClick={() => void flow.refresh(request.id)}
        >
          {compact ? null : 'Refresh'}
        </Button>
      )}
    </div>
  );
}
