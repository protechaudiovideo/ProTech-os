import { DisclosureSummary } from '@/components/ui/disclosure';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import type { EngineeringAllowance, EngineeringUsage } from '@shared/engineering';
import { Badge, Banner, Button, Dialog, useToast } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { osFetch } from '../../lib/osApi';
import { when } from '../consultations/api';

type Request = EngineeringAllowance['pending'][number];
type Decision = 'approve-once' | 'decline';
type Schedule = { enabled: boolean; keyConfigured: boolean; auto: boolean; monthlyLimit: number; used: number };
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const cost = (usd: number) => (usd > 0 && usd < 0.01 ? '<$0.01' : dollars.format(usd));
const count = (n: number) => n.toLocaleString('en-US');

function ExtraReviews({ requests, limit, active }: { requests: Request[]; limit: number; active: boolean }) {
  const client = useQueryClient();
  const toast = useToast();
  const lock = useRef(false);
  const [selected, setSelected] = useState<Request>();
  const [pending, setPending] = useState<Decision>();
  const [error, setError] = useState('');
  const current = selected && requests.find((r) => r.id === selected.id);

  async function decide(request: Request, decision: Decision) {
    if (lock.current) return;
    lock.current = true;
    setPending(decision);
    setError('');
    try {
      await osFetch('/engineering/allowance/' + encodeURIComponent(request.id), { body: { decision } });
      setSelected(undefined);
      toast.show({
        kind: 'success',
        message: decision === 'approve-once' ? 'One extra review approved.' : 'Extra review declined.',
      });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      await client.invalidateQueries({ queryKey: ['engineering'] });
      setPending(undefined);
      lock.current = false;
    }
  }

  if (!requests.length && !selected) return null;
  return (
    <section className="card card-pad eng-source eng-approvals" aria-label="Extra review requests">
      <div className="row">
        <h2 className="eng-heading">Extra reviews</h2>
        <Badge tone="signal">{requests.length} awaiting approval</Badge>
      </div>
      <ul className="eng-list">
        {requests.map((request) => (
          <li className="row-between" key={request.id}>
            <div className="grow">
              <strong>{request.title}</strong>
              <div className="small muted">{when(request.requestedAt)}</div>
            </div>
            <Button
              size="s"
              disabled={!!pending}
              onClick={() => {
                setError('');
                setSelected(request);
              }}
            >
              Review request
            </Button>
          </li>
        ))}
      </ul>
      {selected && (
        <Dialog
          open
          title="Allow one extra review?"
          focusTitle
          onOpenChange={(value) => {
            if (!value && !lock.current) setSelected(undefined);
          }}
          footer={
            <>
              <Button disabled={!!pending} onClick={() => setSelected(undefined)}>
                Cancel
              </Button>
              <Button
                disabled={!!pending || !current}
                pending={pending === 'decline'}
                onClick={() => current && decide(current, 'decline')}
              >
                Decline
              </Button>
              <Button
                variant="primary"
                disabled={!!pending || !current || !active}
                pending={pending === 'approve-once'}
                onClick={() => current && decide(current, 'approve-once')}
              >
                Approve one run
              </Button>
            </>
          }
        >
          <div className="stack eng-source">
            <strong>{selected.title}</strong>
            <p>
              Approval allows one paid OpenAI review for this saved design. The monthly limit stays at {limit}. Each
              additional run needs separate approval.
            </p>
            <p className="small muted">
              The charge depends on tokens and web searches. OpenAI may charge for work completed before a failure.
            </p>
            {!active && <Banner kind="warn">Enable online research with a working key to approve this request.</Banner>}
            {error && <Banner kind="danger">{error}</Banner>}
            {!current && !pending && <Banner kind="warn">This request is no longer pending.</Banner>}
          </div>
        </Dialog>
      )}
    </section>
  );
}

export function ResearchUsage({
  usage,
  settings,
  allowance,
}: {
  usage: EngineeringUsage;
  settings: Schedule;
  allowance?: EngineeringAllowance;
}) {
  const { used, monthlyLimit, enabled, keyConfigured, auto } = settings;
  const extra = allowance?.extraUsed ?? 0;
  const active = enabled && keyConfigured;
  const limited = active && used >= monthlyLimit;
  return (
    <>
      {allowance?.owner && <ExtraReviews requests={allowance.pending} limit={monthlyLimit} active={active} />}
      <section className="card eng-source eng-usage" aria-label="OpenAI research usage">
        <header className="row-between">
          <h2 className="eng-heading">OpenAI research</h2>
          <Badge tone={limited ? 'signal' : active ? 'success' : 'neutral'}>
            {!enabled
              ? 'Off'
              : !keyConfigured
                ? 'Key unavailable'
                : limited
                  ? 'Limit reached'
                  : auto
                    ? 'Automatic'
                    : 'Manual'}
          </Badge>
        </header>
        <dl className="eng-metrics">
          <div>
            <dt className="small muted">Estimated cost</dt>
            <dd className="stat-value">{usage.incomplete && !usage.estimatedUsd ? 'Unknown' : cost(usage.estimatedUsd)}</dd>
          </div>
          <div>
            <dt className="small muted">Reviews used</dt>
            <dd className="stat-value">
              {used} <span className="muted">of {monthlyLimit}</span>
            </dd>
          </div>
          <div>
            <dt className="small muted">Web searches</dt>
            <dd className="stat-value">{count(usage.searches)}</dd>
          </div>
          <div>
            <dt className="small muted">Items reused</dt>
            <dd className="stat-value">{count(usage.reused)}</dd>
          </div>
        </dl>
        <div className="small muted">
          This month (UTC)
          {extra > 0 && (
            <>
              {' '}
              · {extra} extra {extra === 1 ? 'review' : 'reviews'} beyond the allowance
            </>
          )}
          {usage.sampleCount > 0 && (
            <>
              {' '}
              · Includes {usage.incomplete && !usage.sampleUsd ? 'unconfirmed charges' : cost(usage.sampleUsd)} for{' '}
              {usage.sampleCount} web {usage.sampleCount === 1 ? 'test' : 'tests'}
            </>
          )}
        </div>
        {usage.incomplete > 0 && (
          <p className="small eng-warning">
            Usage data is incomplete for {usage.incomplete} {usage.incomplete === 1 ? 'run' : 'runs'}. The actual cost may be
            higher.
          </p>
        )}
        <details>
          <DisclosureSummary density="row">Cost details and recent activity</DisclosureSummary>
          <div className="small">
            <p>
              Estimates use OpenAI rates for recorded tokens and web searches. Check your OpenAI bill for final charges. Web
              tests are separate from the review limit.
            </p>
            <p className="num muted">
              {count(usage.inputTokens)} input tokens ({count(usage.cachedTokens)} cached) · {count(usage.outputTokens)}{' '}
              output tokens
            </p>
            <p>
              Reused items are equipment lines with a recent match in saved research. Reviewing design notes can still use
              tokens.
            </p>
            {!!usage.recent.length && (
              <ul className="eng-list">
                {usage.recent.map((run, i) => (
                  <li key={i} className="row-between">
                    <div className="grow">
                      <strong>{run.title}</strong>
                      <div className="muted">
                        {when(run.date)} · {run.outcome} · {run.searches} {run.searches === 1 ? 'search' : 'searches'} ·{' '}
                        {run.reused} reused
                      </div>
                    </div>
                    <span className="num">
                      {run.estimatedUsd == null ? 'Unavailable' : cost(run.estimatedUsd)}
                      {run.incomplete && ' · partial'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </details>
      </section>
    </>
  );
}
