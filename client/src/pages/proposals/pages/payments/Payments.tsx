import { Table } from '@/components/ui/table';
import { CreditCard, Landmark, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { formatBps, formatCents } from '@shared/proposals/money';
import { formatInstant } from '@shared/proposals/dates';
import { errorMessage } from '../../lib/api';
import { Banner, Button, EmptyState, ErrorState, Field, Loading, PageHeader, Select, TestBadge, useToast } from '../../components/ui';
import { PaymentActions, PaymentStatusBadge } from '../../components/payments/PaymentActions';
import { TestModeNotice, usePaymentFlow } from '../../components/payments/PaymentFlow';
import { useCreatePaymentRequest, usePayments, type PaymentRequestView, type PaymentsOverview } from '../../components/payments/paymentsApi';
import '../../components/payments/payments.css';

function SetupCard({ data }: { data: PaymentsOverview }) {
  return (
    <section className="card card-pad stack" aria-labelledby="pay-setup">
      <h2 id="pay-setup" style={{ fontSize: 'var(--fl-text-l)' }}>
        Set up Stripe TEST payments
      </h2>
      {data.liveKeyRejected && (
        <Banner kind="danger" title="Live Stripe key rejected">
          This release only processes Stripe test-mode payments. Remove the live key; live activation is a separate, explicitly authorized phase.
        </Banner>
      )}
      <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
        {data.setupIssues.map((i) => (
          <li key={i}>{i}</li>
        ))}
      </ul>
      <ol className="pay-setup-steps">
        <li>In the Stripe Dashboard, open a sandbox (test mode) and copy its test API keys.</li>
        <li>
          Add them to the server’s <code>.env</code>: <code>STRIPE_TEST_SECRET_KEY=sk_test_…</code> and <code>STRIPE_TEST_PUBLISHABLE_KEY=pk_test_…</code> (both from the same
          sandbox). Never paste keys into the browser, chat or Git.
        </li>
        <li>Enable Cards and ACH Direct Debit (US bank account) for the sandbox, then restart ProTech OS.</li>
      </ol>
      <p className="xs muted">Everything else in ProTech OS keeps working without Stripe. Payment requests and milestone amounts are still shown.</p>
    </section>
  );
}

function RequestForm({ data, initialProject, onCreated }: { data: PaymentsOverview; initialProject: string | null; onCreated: (r: PaymentRequestView) => void }) {
  const projects = data.projects;
  const [projectId, setProjectId] = useState(initialProject && projects.some((p) => p.id === initialProject) ? initialProject : projects[0]?.id ?? '');
  const project = projects.find((p) => p.id === projectId);
  const firstOpen = project?.milestones.find((m) => m.payable && !m.requestId)?.milestone ?? project?.milestones[0]?.milestone ?? '';
  const [milestone, setMilestone] = useState(firstOpen);
  useEffect(() => setMilestone(firstOpen), [projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  const create = useCreatePaymentRequest();
  const m = project?.milestones.find((x) => x.milestone === milestone);

  if (!projects.length) {
    return (
      <EmptyState title="No accepted projects yet" icon={<CreditCard size={22} />}>
        Milestone payment requests come from accepted projects. Record an offline approval on a presented proposal, then convert it to a project.
      </EmptyState>
    );
  }
  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!project || !m) return;
        try {
          const res = await create.mutateAsync({ projectId: project.id, milestone: m.milestone });
          onCreated(res.request);
        } catch {
          /* shown inline */
        }
      }}
    >
      <div className="grid-2">
        <Field label="Accepted project">
          {(p) => (
            <Select {...p} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              {projects.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  {pr.number} · {pr.name} — {pr.clientName}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Milestone" hint={m?.due || undefined}>
          {(p) => (
            <Select {...p} value={milestone} onChange={(e) => setMilestone(e.target.value)}>
              {project?.milestones.map((ms) => (
                <option key={ms.milestone} value={ms.milestone}>
                  {ms.label} · {formatBps(ms.basisPoints)} · {formatCents(ms.amountCents)}
                  {ms.requestStatus ? ` (requested — ${ms.requestStatus.replace('_', ' ')})` : ''}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {project && project.contractCents !== project.baseContractCents && (
        <p className="xs muted">
          Amounts come from the original accepted contract ({formatCents(project.baseContractCents)}) and its payment schedule. Change-order balances are not added to milestone
          requests.
        </p>
      )}
      {m && !m.payable && m.reason && <Banner kind="warn">{m.reason}</Banner>}
      {create.error && <Banner kind="danger">{errorMessage(create.error)}</Banner>}
      <div className="row">
        <Button type="submit" variant="primary" pending={create.isPending} disabled={!m || !m.payable}>
          {m?.requestId ? 'Open existing request' : 'Create payment request'}
        </Button>
        <span className="xs muted">The amount is fixed by the server from the accepted project; one request per milestone.</span>
      </div>
    </form>
  );
}

function times(r: PaymentRequestView) {
  return (
    <div className="pay-times">
      <div>Created {formatInstant(r.createdAt)}</div>
      {r.checkedAt && <div>Checked {formatInstant(r.checkedAt)}</div>}
      {r.paidAt && <div>Confirmed {formatInstant(r.paidAt)}</div>}
    </div>
  );
}

export default function Payments() {
  const payments = usePayments();
  const flow = usePaymentFlow();
  const toast = useToast();
  const create = useCreatePaymentRequest();
  const [params, setParams] = useSearchParams();
  const returned = useRef(false);

  // Returned from a Stripe redirect (bank authentication): reconcile that request and poll briefly.
  useEffect(() => {
    const id = params.get('request');
    if (!id || returned.current || !payments.data) return;
    returned.current = true;
    if (payments.data.requests.some((r) => r.id === id)) {
      toast.show({ message: 'Returned from Stripe — checking the payment status…' });
      flow.startPolling(id);
    }
    const next = new URLSearchParams(params);
    next.delete('request');
    next.delete('session_id');
    setParams(next, { replace: true });
  }, [params, payments.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // Refresh pending requests once when the page opens.
  const refreshedOnOpen = useRef(false);
  useEffect(() => {
    if (refreshedOnOpen.current || !payments.data?.configured) return;
    refreshedOnOpen.current = true;
    for (const r of payments.data.requests.filter((x) => x.hasSession && ['ready', 'processing', 'verification_required'].includes(x.status)).slice(0, 10)) {
      void flow.refresh(r.id, true);
    }
  }, [payments.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const data = payments.data;
  const sorted = useMemo(() => data?.requests ?? [], [data]);

  if (payments.isLoading) return <Loading rows={5} label="Loading payments…" />;
  if (payments.isError || !data) return <ErrorState error={payments.error} onRetry={() => payments.refetch()} title="Payments could not be loaded" />;

  const demoRequest = data.demo.requestId ? data.requests.find((r) => r.id === data.demo.requestId) : undefined;

  return (
    <div className="stack-l">
      <PageHeader
        eyebrow={<TestBadge>Stripe TEST mode</TestBadge>}
        title="Payments"
        sub="Embedded card and ACH checkout for accepted project milestones — owner-only testing, not a public client payment portal."
        actions={
          <Button icon={<RefreshCw aria-hidden />} onClick={() => payments.refetch()} pending={payments.isFetching}>
            Reload
          </Button>
        }
      />
      <TestModeNotice />
      {!data.configured && <SetupCard data={data} />}

      <div className="pay-stats">
        <div className="card stat">
          <span className="stat-label">Requested</span>
          <span className="stat-value">{formatCents(data.totals.requestedCents)}</span>
          <span className="stat-sub">{data.totals.count} request{data.totals.count === 1 ? '' : 's'} · TEST</span>
        </div>
        <div className="card stat">
          <span className="stat-label">Processing</span>
          <span className="stat-value">{formatCents(data.totals.processingCents)}</span>
          <span className="stat-sub">Pending ACH or bank verification</span>
        </div>
        <div className="card stat">
          <span className="stat-label">Paid (TEST)</span>
          <span className="stat-value">{formatCents(data.totals.paidCents)}</span>
          <span className="stat-sub">Confirmed by a succeeded test payment</span>
        </div>
        <div className="card stat">
          <span className="stat-label">Limits</span>
          <span className="stat-value" style={{ fontSize: 'var(--fl-text-l)' }}>
            {formatCents(data.limits.minCents)}–{formatCents(data.limits.maxCents, { whole: true })}
          </span>
          <span className="stat-sub">Per TEST request · up to {data.limits.requestsPerOwner} requests</span>
        </div>
      </div>

      <div className="pay-two">
        <section className="card" aria-labelledby="pay-new">
          <div className="card-head">
            <h2 id="pay-new">Request a milestone payment</h2>
          </div>
          <div className="card-body">
            <RequestForm
              data={data}
              initialProject={params.get('project')}
              onCreated={(r) => {
                toast.show({ kind: 'success', message: `${r.reference} ready — ${formatCents(r.amountCents)} (TEST).` });
                if (r.canCheckout) flow.openCheckout(r);
              }}
            />
          </div>
        </section>
        <section className="card" aria-labelledby="pay-demo">
          <div className="card-head">
            <h2 id="pay-demo">Large-payment TEST example</h2>
            <TestBadge>Fictional</TestBadge>
          </div>
          <div className="card-body stack">
            <div className="pay-demo-amount">{formatCents(data.demo.amountCents)}</div>
            <p className="small muted">
              A fictional request not tied to any project, for exercising large ACH and card test payments. A successful test does not prove live transaction limits or
              merchant underwriting eligibility.
            </p>
            {demoRequest ? (
              <div className="row-between">
                <PaymentStatusBadge request={demoRequest} polling={flow.pollingId === demoRequest.id} />
                <PaymentActions request={demoRequest} flow={flow} />
              </div>
            ) : (
              <Button
                icon={<Landmark aria-hidden />}
                pending={create.isPending && create.variables?.projectId === data.demo.projectId}
                onClick={async () => {
                  try {
                    const res = await create.mutateAsync({ projectId: data.demo.projectId, milestone: data.demo.milestone });
                    if (res.request.canCheckout) flow.openCheckout(res.request);
                    else toast.show({ message: `${res.request.reference} created. Configure Stripe test keys to open checkout.` });
                  } catch (e) {
                    toast.show({ kind: 'error', message: errorMessage(e) });
                  }
                }}
              >
                Create $80,000 TEST request
              </Button>
            )}
          </div>
        </section>
      </div>

      <section className="card" aria-labelledby="pay-requests">
        <div className="card-head">
          <h2 id="pay-requests">Payment requests</h2>
          <span className="small muted">Status comes from Stripe; refresh to reconcile. ACH debits can take several business days.</span>
        </div>
        {sorted.length === 0 ? (
          <EmptyState title="No payment requests yet" icon={<CreditCard size={22} />}>
            Create a request from an accepted project milestone, or try the fictional $80,000 TEST example.
          </EmptyState>
        ) : (
          <>
            <div className="table-wrap pay-table-wrap">
              <Table layout="directory" className="pay-table">
                <thead>
                  <tr>
                    <th>Reference</th>
                    <th>Project / client</th>
                    <th>Milestone</th>
                    <th className="r">Amount</th>
                    <th>Status</th>
                    <th>Method</th>
                    <th>Times</th>
                    <th className="r">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((r) => (
                    <tr key={r.id}>
                      <td className="pay-ref">
                        <span className="mono">{r.reference}</span> {r.isDemo && <TestBadge>Demo</TestBadge>}
                      </td>
                      <td>
                        {r.isDemo ? (
                          <span>{r.projectName}</span>
                        ) : (
                          <Link className="rowlink" to={`/projects/${encodeURIComponent(r.projectId)}`}>
                            {r.projectName}
                          </Link>
                        )}
                        <div className="xs muted">{r.clientName}</div>
                      </td>
                      <td>
                        {r.milestoneLabel}
                        {r.basisPoints ? <span className="xs muted"> · {formatBps(r.basisPoints)}</span> : null}
                      </td>
                      <td className="r money" style={{ fontWeight: 650 }}>
                        {formatCents(r.amountCents)}
                      </td>
                      <td>
                        <PaymentStatusBadge request={r} polling={flow.pollingId === r.id} />
                        {r.lastError && <div className="xs" style={{ color: 'var(--fl-danger)', maxWidth: 240 }}>{r.lastError}</div>}
                      </td>
                      <td className="small">{r.method || <span className="muted">—</span>}</td>
                      <td>{times(r)}</td>
                      <td className="r">
                        <PaymentActions request={r} flow={flow} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
            <div className="pay-cards" style={{ padding: 'var(--fl-space-3)' }}>
              {sorted.map((r) => (
                <article key={r.id} className="card pay-card" aria-label={`${r.reference} payment request`}>
                  <div className="row-between">
                    <span className="mono small">{r.reference}</span>
                    <span className="money" style={{ fontWeight: 700 }}>
                      {formatCents(r.amountCents)}
                    </span>
                  </div>
                  <div className="small">
                    {r.projectName} · {r.milestoneLabel}
                  </div>
                  <div className="xs muted">{r.clientName}</div>
                  <PaymentStatusBadge request={r} polling={flow.pollingId === r.id} />
                  {r.method && <div className="xs">{r.method}</div>}
                  {r.lastError && <div className="xs" style={{ color: 'var(--fl-danger)' }}>{r.lastError}</div>}
                  {times(r)}
                  <PaymentActions request={r} flow={flow} />
                </article>
              ))}
            </div>
          </>
        )}
      </section>

      <section className="card card-pad stack" aria-labelledby="pay-policy">
        <h2 id="pay-policy" style={{ fontSize: 'var(--fl-text-m)' }}>
          What this release does and does not do
        </h2>
        <ul className="small" style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }}>
          <li>Card and US bank account (ACH) payments run in Stripe’s embedded checkout, in TEST mode only. Card and bank details go directly to Stripe.</li>
          <li>A request is marked paid only when Stripe reports the payment succeeded — not when checkout closes or a redirect returns.</li>
          <li>No card surcharges or fee pass-through are applied, and ProTech OS makes no claim about processor pricing. Any fee policy needs separate review.</li>
          <li>Selecting a support plan does not create a subscription. Refunds and disputes are shown when Stripe reports them but cannot be started here.</li>
          <li>Live payments, a public client payment link, webhooks and QuickBooks posting are future phases that require explicit authorization.</li>
        </ul>
      </section>
      {flow.dialogs}
    </div>
  );
}
