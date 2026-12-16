import { Link } from 'react-router';
import { formatBps, formatCents } from '@shared/proposals/money';
import { errorMessage } from '../../lib/api';
import { Banner, Button, Loading, TestBadge, useToast } from '../ui';
import { PaymentActions, PaymentStatusBadge } from './PaymentActions';
import { TestModeNotice, usePaymentFlow } from './PaymentFlow';
import { useCreatePaymentRequest, usePayments } from './paymentsApi';
import './payments.css';

export interface MilestonePayPanelProps {
  projectId: string;
}

/**
 * Owner-only TEST payment panel for an accepted project's milestones. Used by the fixed
 * proposal view and project detail. This is NOT a public client payment portal.
 */
export function MilestonePayPanel({ projectId }: MilestonePayPanelProps) {
  const payments = usePayments();
  const create = useCreatePaymentRequest();
  const flow = usePaymentFlow();
  const toast = useToast();

  if (payments.isLoading) return <Loading rows={2} label="Loading payment requests…" />;
  if (payments.isError)
    return (
      <Banner kind="danger" title="Payments could not be loaded" action={<Button size="s" onClick={() => payments.refetch()}>Retry</Button>}>
        {errorMessage(payments.error)}
      </Banner>
    );
  const data = payments.data!;
  const project = data.projects.find((p) => p.id === projectId);
  if (!project) return <p className="small muted">No accepted project payment schedule is available for this record.</p>;
  const requestById = new Map(data.requests.map((r) => [r.id, r]));

  return (
    <section className="pay-panel" aria-labelledby={`pay-panel-${projectId}`}>
      <div className="row-between">
        <h3 id={`pay-panel-${projectId}`} className="row" style={{ gap: 8 }}>
          Milestone payments <TestBadge>TEST · owner only</TestBadge>
        </h3>
        <Link to={`/payments?project=${encodeURIComponent(projectId)}`} className="small">
          Open Payments
        </Link>
      </div>
      <TestModeNotice compact />
      {!data.configured && (
        <Banner kind="warn" title="Stripe test keys not configured">
          Milestone amounts are shown below, but checkout is unavailable until STRIPE_TEST_SECRET_KEY and STRIPE_TEST_PUBLISHABLE_KEY are set. <Link to="/payments">Setup steps</Link>
        </Banner>
      )}
      {project.contractCents !== project.baseContractCents && (
        <p className="xs muted">
          Milestones use the original accepted contract ({formatCents(project.baseContractCents)}). Approved change-order balances are separate and are not added to these
          requests.
        </p>
      )}
      <ul className="pay-milestones">
        {project.milestones.map((m) => {
          const req = m.requestId ? requestById.get(m.requestId) : undefined;
          return (
            <li key={m.milestone} className="pay-milestone">
              <div className="grow">
                <div className="pay-ms-title">
                  {m.label} <span className="muted small">· {formatBps(m.basisPoints)}</span>
                </div>
                {m.due && <div className="xs muted">{m.due}</div>}
                {!m.payable && m.reason && <div className="xs" style={{ color: 'var(--fl-signal-ink)' }}>{m.reason}</div>}
                {req?.lastError && <div className="xs" style={{ color: 'var(--fl-danger)' }}>{req.lastError}</div>}
              </div>
              <div className="pay-ms-amount money">{formatCents(m.amountCents)}</div>
              <div className="pay-ms-status">{req ? <PaymentStatusBadge request={req} polling={flow.pollingId === req.id} /> : <span className="xs muted">Not requested</span>}</div>
              <div className="pay-ms-actions">
                {req ? (
                  <PaymentActions request={req} flow={flow} compact />
                ) : (
                  <Button
                    size="s"
                    disabled={!m.payable || !data.configured}
                    pending={create.isPending && create.variables?.milestone === m.milestone}
                    onClick={async () => {
                      try {
                        const res = await create.mutateAsync({ projectId, milestone: m.milestone });
                        if (res.request.canCheckout) flow.openCheckout(res.request);
                      } catch (e) {
                        toast.show({ kind: 'error', message: errorMessage(e) });
                      }
                    }}
                  >
                    Request &amp; pay (TEST)
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {flow.dialogs}
    </section>
  );
}

export default MilestonePayPanel;
