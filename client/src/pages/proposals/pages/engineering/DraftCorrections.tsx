import { DisclosureSummary } from '@/components/ui/disclosure';
import { Table } from '@/components/ui/table';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ClipboardList, History, ShieldCheck, Undo2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import type { EngineeringReview, Finding } from '@shared/engineering';
import { riskScope, type DraftCorrectionsState, type TestOutcome } from '@shared/engineering-corrections';
import type { ReplacementPreview, ReplacementSide } from '@shared/engineering-replacements';
import { formatCents } from '@shared/proposals/money';
import type { Quote } from '@shared/proposals/schemas';
import { publicationsKey } from '../../components/proposal/api';
import { Badge, Banner, Button, Checkbox, Dialog, Field, Select, Textarea, useToast } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { osFetch } from '../../lib/osApi';
import { useWs, WORKSPACE_KEY } from '../../lib/workspace';
import { when } from '../consultations/api';
import './draft-corrections.css';

type Entry = DraftCorrectionsState['history'][number];
type Action = Entry['action'];
type Suggestion = DraftCorrectionsState['suggestions'][number];
type Decision =
  | { kind: 'presented' }
  | { kind: 'manual-test'; finding: Finding }
  | { kind: 'accept-risk'; finding: Finding }
  | { kind: 'undo'; undo: NonNullable<DraftCorrectionsState['undo']> }
  | { kind: 'review'; suggestion: Suggestion };

// Keep the original version and proposal terms until the user closes the dialog.
export type OpenDecision = { decision: Decision; revision: string; token: string };
const statusLabel = {
  internal: 'Internal draft', protected: 'Protected', uncertain: 'History unclear', accepted: 'Accepted',
};
const outcomes: Record<TestOutcome, string> = {
  passed: 'Passed', failed: 'Failed', partial: 'Partial', unable: 'Unable to test',
};
const actions: Record<Action, string> = {
  'accept-risk': 'Owner accepted risk', apply: 'Correction applied', undo: 'Correction reversed', presented: 'Presentation recorded',
  request: 'Approval requested', decline: 'Correction declined', dismiss: 'Suggestion dismissed', 'manual-test': 'Test recorded',
};

const model = (item: ReplacementSide) => [item.manufacturer, item.model || item.sku].filter(Boolean).join(' ') || item.name;
function difference(change: ReplacementPreview) {
  const delta = change.after.totalCents - change.before.totalCents;
  return delta === 0 ? 'Same total' : (delta > 0 ? '+' : '') + formatCents(delta);
}

function Comparison({ change, restore = false }: { change: ReplacementPreview; restore?: boolean }) {
  const { before, after } = change;
  const sides = restore ? [after, before] : [before, after];
  return (
    <Table layout="comparison" density="details">
      <caption>{change.room || 'Equipment'} · Quantity {change.quantity}</caption>
      <thead>
        <tr><th scope="col">Equipment</th><th scope="col">Before</th><th scope="col">{restore ? 'Restored' : 'Proposed'}</th></tr>
      </thead>
      <tbody>
        <tr>
          <th scope="row">Model</th>
          {sides.map((s, i) => (
            <td key={i}>
              <strong>{model(s)}</strong>
              {s.sku && s.sku !== s.model && <div className="muted">SKU {s.sku}</div>}
              {s.name !== model(s) && <div>{s.name}</div>}
            </td>
          ))}
        </tr>
        <tr><th scope="row">Unit price</th>{sides.map((s, i) => <td key={i}>{formatCents(s.priceCents)}</td>)}</tr>
        <tr><th scope="row">Labor per unit</th>{sides.map((s, i) => <td key={i}>{s.laborHours} h</td>)}</tr>
        <tr><th scope="row">All labor</th>{sides.map((s, i) => <td key={i}>{formatCents(s.laborCents)}</td>)}</tr>
        <tr><th scope="row">Proposal total</th>{sides.map((s, i) => <td key={i}><strong>{formatCents(s.totalCents)}</strong></td>)}</tr>
      </tbody>
    </Table>
  );
}

export function TestNote({ history, findingId }: { history: Entry[]; findingId: string }) {
  const latest = history.find(h => h.test?.current && h.test.findingId === findingId);
  if (!latest?.test) return null;
  return (
    <details className="eng-source small">
      <DisclosureSummary density="row">Manual test · {outcomes[latest.test.outcome]}</DisclosureSummary>
      <p className="prewrap">{latest.test.evidence}</p>
      <span className="muted">{latest.actor} · {when(latest.date)}</span>
    </details>
  );
}

function HistoryList({ history }: { history: Entry[] }) {
  return (
    <details className="eng-source eng-decision-history">
      <DisclosureSummary density="row"><History size={15} aria-hidden /> Change and test history ({history.length})</DisclosureSummary>
      <ol className="eng-list small">
        {history.map(h => (
          <li key={h.id}>
            <div className="row-between">
              <strong>{actions[h.action]}</strong>
              <span className="muted">{h.actor} · {when(h.date)}</span>
            </div>
            <p>{h.summary}</p>
            {h.risk && <>
              <strong>{h.risk.current ? 'Accepted for this design' : 'Earlier decision'}</strong>
              <p className="prewrap">{h.risk.reason}</p>
              <p className="prewrap muted">Evidence · {h.risk.evidence}</p>
            </>}
            {h.test && <>
              <strong>{outcomes[h.test.outcome]}{!h.test.current && ' · Earlier record'}</strong>
              <p className="prewrap">{h.test.evidence}</p>
            </>}
            {h.preview && <details className="eng-source">
              <DisclosureSummary density="row">Compare equipment and totals</DisclosureSummary>
              <Comparison change={h.preview} restore={h.action === 'undo'} />
            </details>}
          </li>
        ))}
      </ol>
    </details>
  );
}

export function DraftCorrections({ state, quote, disabled, open }: {
  state: DraftCorrectionsState;
  quote: Quote;
  disabled: boolean;
  open: (decision: Decision) => void;
}) {
  const { projects } = useWs();
  const project = projects.find(p => p.quoteId === quote.id) ?? projects.find(p => p.opportunityId === quote.opportunityId);
  const { status, reasons, history, suggestions, undo } = state;
  return (
    <section className="card eng-corrections" aria-label="Draft corrections">
      <div className="row-between">
        <div className="row">
          <h2 className="eng-heading"><ClipboardList size={17} aria-hidden /> Draft corrections</h2>
          <Badge tone={status === 'internal' ? 'neutral' : 'signal'}>{statusLabel[status]}</Badge>
        </div>
        <div className="row">
          {state.canRecordPresentation &&
            <Button size="s" variant="ghost" disabled={disabled} onClick={() => open({ kind: 'presented' })}>
              Record presentation
            </Button>}
          {undo && <Button size="s" disabled={disabled} icon={<Undo2 aria-hidden />} onClick={() => open({ kind: 'undo', undo })}>Undo correction</Button>}
        </div>
      </div>
      {status !== 'internal' && <div className="eng-protection small">
        <ShieldCheck size={16} aria-hidden />
        <div>
          {reasons.map(r => <p key={r}>{r}</p>)}
          {status === 'accepted' ? (
            <p>Changes are held. Keep the accepted scope intact. {project
              ? <Link to={'/projects/' + encodeURIComponent(project.id) + '#co-h'}>Open project change orders</Link>
              : 'Use a new version or a project change order.'}</p>
          ) : status === 'uncertain' ? <p>Corrections are held until the history is clear.</p>
            : <p>Changes are held for owner approval. Check the client commitment and any existing orders.</p>}
        </div>
      </div>}
      {suggestions.length > 0 && (
        <ul className="eng-list">
          {suggestions.map(s => (
            <li key={s.id} className="row-between">
              <div className="grow">
                <div className="row small muted">
                  {s.room || 'Equipment'} · {s.quantity} × {s.before.name}
                  {s.action === 'pending' && <Badge tone="signal">Awaiting approval</Badge>}
                  {s.action === 'preview' && <Badge>Preview only</Badge>}
                </div>
                <div className="row">
                  <strong>{model(s.before)}</strong>
                  <ArrowRight size={15} aria-label="to" />
                  <strong>{model(s.after)}</strong>
                </div>
              </div>
              <span className="num small">{difference(s)}</span>
              <Button size="s" disabled={disabled} onClick={() => open({ kind: 'review', suggestion: s })}>Review correction</Button>
            </li>
          ))}
        </ul>
      )}
      {history.length > 0 && <HistoryList history={history} />}
    </section>
  );
}

export function CorrectionDialog({ selected, review, state, disabled, close }: {
  selected: OpenDecision;
  review: EngineeringReview;
  state: DraftCorrectionsState;
  disabled: boolean;
  close: () => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const lock = useRef(false);
  const [pending, setPending] = useState<Action>();
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [outcome, setOutcome] = useState<TestOutcome | ''>('');
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const { decision, revision, token } = selected;
  const quoteId = review.context.quoteId;
  const stale = revision !== review.revision || token !== state.token;
  const busy = !!pending || disabled || stale;
  const suggestion = decision.kind === 'review' ? decision.suggestion : undefined;
  const restoring = decision.kind === 'undo';
  const risk = decision.kind === 'accept-risk' ? decision.finding : undefined;
  const finding = decision.kind === 'manual-test' ? decision.finding : undefined;
  const testRoom = finding && review.result.requirements.find(r => r.id === finding.requirementId)?.room;
  const internal = state.status === 'internal';
  const change = restoring ? decision.undo.preview : suggestion;
  const canApply = suggestion?.action === 'apply' && (internal || state.owner);
  const title = {
    'accept-risk': 'Accept this risk?', review: 'Review correction', undo: 'Undo correction?', presented: 'Record an offline presentation?', 'manual-test': 'Record test',
  }[decision.kind];

  async function send(action: Action) {
    if (lock.current || busy) return;
    lock.current = true;
    setPending(action);
    setError('');
    const id = restoring ? decision.undo.id : finding?.id ?? risk?.id ?? suggestion?.id;
    const affectsDraft = action === 'apply' || action === 'undo';
    try {
      const { changed } = await osFetch<{ changed: boolean }>('/engineering/quotes/' + encodeURIComponent(quoteId) + '/corrections', {
        body: {
          revision, token, action, id,
          ...(affectsDraft && { confirmed }),
          ...(risk && { confirmed, evidence: evidence.trim(), reason: reason.trim() }),
          ...(finding && { outcome, evidence: evidence.trim() }),
        },
      });
      if (changed) {
        await Promise.all([
          client.invalidateQueries({ queryKey: WORKSPACE_KEY }),
          client.invalidateQueries({ queryKey: publicationsKey(quoteId) }),
          client.invalidateQueries({ queryKey: ['os-rules', quoteId] }),
        ]);
      }
      await client.invalidateQueries({ queryKey: ['engineering'] });
      toast.show({ kind: 'success', message: actions[action] + '.' });
      close();
    } catch (e) {
      setError(errorMessage(e));
      await Promise.all([
        client.invalidateQueries({ queryKey: WORKSPACE_KEY }),
        client.invalidateQueries({ queryKey: ['engineering', 'quote', quoteId] }),
      ]);
    } finally {
      lock.current = false;
      setPending(undefined);
    }
  }

  function actionButton(action: Action, label: string, unavailable = false, primary = true) {
    return <Button variant={primary ? 'primary' : 'default'} pending={pending === action}
      disabled={busy || unavailable} onClick={() => void send(action)}>{label}</Button>;
  }
  return (
    <Dialog open title={title} wide={!!change} focusTitle pinnedHeader={!!finding}
      onOpenChange={open => { if (!open && !lock.current) close(); }}
      footer={<>
        <Button variant="ghost" disabled={!!pending} onClick={close}>Cancel</Button>
        {decision.kind === 'presented' && actionButton('presented', 'Confirm presentation')}
        {risk && actionButton('accept-risk', 'Accept risk', !confirmed || reason.trim().length < 10 || evidence.trim().length < 10)}
        {finding && actionButton('manual-test', 'Save test', !outcome || evidence.trim().length < 10)}
        {restoring && actionButton('undo', 'Restore draft', !confirmed)}
        {suggestion?.action === 'request' && actionButton('request', 'Request approval')}
        {canApply && (internal ? actionButton('dismiss', 'Dismiss', false, false) : actionButton('decline', 'Decline', false, false))}
        {canApply && actionButton('apply', internal ? 'Apply to draft' : 'Approve and apply', !confirmed)}
      </>}>
      <div className="eng-decision stack">
        {decision.kind === 'presented' && <>
          <strong>{review.context.title} · v{review.context.version}</strong>
          <p>Confirm that the client has seen this proposal outside ProTech OS. This permanently requires owner approval for Engineering changes to this proposal and its revisions.</p>
          <p className="muted small">This records a past presentation internally. The client receives nothing. Current holds stay in effect.</p>
        </>}
        {risk && <>
          <div><strong>{risk.title}</strong><p>{riskScope(review, risk)}</p><p>{risk.detail}</p><p>{risk.nextStep}</p></div>
          <Field label="Evidence reviewed" hint="Include the exact part, configuration and evidence you checked.">
            {props => <Textarea {...props} rows={3} maxLength={2000} value={evidence} disabled={!!pending} onChange={e => setEvidence(e.target.value)} />}
          </Field>
          <Field label="Why accept the remaining risk?">
            {props => <Textarea {...props} rows={3} maxLength={1500} value={reason} disabled={!!pending} onChange={e => setReason(e.target.value)} />}
          </Field>
          <Checkbox label="I accept this risk for this design. The warning stays visible and all required tests and holds remain in effect."
            checked={confirmed} onChange={e => setConfirmed(e.target.checked)} disabled={!!pending} />
        </>}
        {finding && <>
          <div>
            <strong>{testRoom && testRoom + ' · '}{finding.title}</strong>
            <p>{finding.nextStep || finding.detail}</p>
          </div>
          <Field label="Outcome">
            {props => <Select {...props} value={outcome} disabled={!!pending} onChange={e => setOutcome(e.target.value as TestOutcome)}>
              <option value="">Select an outcome</option>
              {Object.entries(outcomes).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </Select>}
          </Field>
          <Field label="Test evidence" hint="Include the equipment, test conditions and what happened, or why testing was blocked. Use at least 10 characters.">
            {props => <Textarea {...props} rows={5} maxLength={2000} value={evidence} disabled={!!pending} onChange={e => setEvidence(e.target.value)} />}
          </Field>
          <p className="small muted">This saves your observations for this design. Review any remaining findings separately.</p>
        </>}
        {change && <>
          {restoring ? <Banner kind="warn">Restoring the previous equipment may bring back a compatibility issue. Check the design again before presenting it.</Banner>
            : <p>{change.reasons.join(' ')}</p>}
          <Comparison change={change} restore={restoring} />
          {suggestion && <>
            {suggestion.checks.length > 0 && <div>
              <strong>Checked against catalog specifications</strong>
              {suggestion.checks.map(check => <p key={check} className="small">{check}</p>)}
            </div>}
            <details className="eng-source small">
              <DisclosureSummary density="row">Equipment specifications</DisclosureSummary>
              {[change.before, change.after].map(side => (
                <div key={side.productId}>
                  <strong>{model(side)}</strong>
                  <p className="prewrap">{side.description || 'No description on file.'}</p>
                </div>
              ))}
            </details>
            {suggestion.cautions.length > 0 && <Banner kind="warn">
              {suggestion.cautions.map(c => <p key={c}>{c}</p>)}
            </Banner>}
            {suggestion.hold && <Banner>{suggestion.hold}</Banner>}
            {suggestion.action === 'pending' && <p>This correction is awaiting owner approval.</p>}
            {suggestion.action === 'request' && <p>The owner will receive this comparison for approval. Requesting approval leaves the draft unchanged.</p>}
          </>}
          {!internal && <p className="small">Check delivery dates and existing orders. Handle any substitution, return or cancellation separately.</p>}
          {(canApply || restoring) && <>
            <p className="small">Only the draft changes. Check scope, layout and rack plans before sharing. This action sends nothing and places no orders.</p>
            <Checkbox label="I checked the client requirements, fit, accessories and labor."
              checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} />
          </>}
        </>}
        {error && <Banner kind="danger">{error}</Banner>}
        {stale && !pending && <Banner kind="warn">This review changed. Close this dialog and check the latest version before continuing.</Banner>}
      </div>
    </Dialog>
  );
}
