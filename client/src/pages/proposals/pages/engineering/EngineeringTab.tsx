import { DisclosureSummary } from '@/components/ui/disclosure';
import { NetworkPlanner } from '@/components/network/NetworkPlanner';
import { DesignChecks } from './DesignChecks';
import { BenchTests } from './BenchTests';
import { InquiryAction } from './Inquiries';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, ClipboardCheck, Globe, PencilLine, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import type { EngineeringLine, EngineeringReview, EngineeringSource, Finding, FindingStatus, Requirement } from '@shared/engineering';
import type { Quote } from '@shared/proposals/schemas';
import { Dictation } from '@/pages/photos/Dictation';
import { ButtonLink, Badge, Banner, Button, Dialog, ErrorState, Field, Loading, Select, Textarea, useToast } from '../../components/ui';
import { ApiError, errorMessage } from '../../lib/api';
import { osFetch } from '../../lib/osApi';
import { when } from '../consultations/api';
import { EvidenceList, FindingBadge, reviewStatus, Source } from './Evidence';
import { CorrectionDialog, DraftCorrections, TestNote, type OpenDecision } from './DraftCorrections';

const priority: Record<FindingStatus, number> = { incompatible: 0, testing_required: 1, needs_information: 2, verified: 3 };
const measurementHints = new Map([
  ['Door thickness', 'Include the measurement name and units, e.g. “Door thickness 44 mm”.'],
  ['Backset', 'Include the measurement name and units, e.g. “Backset 60 mm”.'],
  ['Bore diameter', 'Include the measurement name and units, e.g. “Bore diameter 54 mm”.'],
]);
const running = (r?: EngineeringReview) => r?.status === 'queued' || r?.status === 'researching';
type Edit = { finding?: Finding; value: string; revision: string };

function Equipment({ lines }: { lines: EngineeringLine[] }) {
  return (
    <ul className="eng-list small">
      {lines.map(line => {
        const identity = [line.manufacturer, line.model || line.sku].filter(Boolean).join(' ');
        return (
          <li key={line.id}>
            <div>
              <strong>{line.quantity} × </strong>
              {line.productId
                ? <Link to={`/catalog?focus=${encodeURIComponent(line.productId)}`}>{line.name}</Link>
                : line.name}
            </div>
            <div className="muted">{[identity !== line.name && identity, line.location, line.system,
              line.clientSupplied && 'Client supplied', line.optional && (line.selected ? 'Option selected' : 'Option excluded')].filter(Boolean).join(' · ')}</div>
          </li>
        );
      })}
    </ul>
  );
}

function FindingGroup({ review, disabled, findings, requirement, sources, lines, answers, onEdit, onTest, onRisk, history }: {
  review: EngineeringReview;
  disabled: boolean;
  findings: Finding[];
  requirement?: Requirement;
  sources: Map<string, EngineeringSource>;
  lines: Map<string, EngineeringLine>;
  answers: Record<string, string>;
  onEdit?: (finding: Finding) => void;
  onTest?: (finding: Finding) => void;
  onRisk?: (finding: Finding) => void;
  history?: NonNullable<EngineeringReview['corrections']>['history'];
}) {
  const references = requirement?.sourceIds.map(id => sources.get(id)).filter(s => s !== undefined) ?? [];
  const related = [...new Set([...findings.flatMap(f => f.lineIds), ...(requirement?.lineIds ?? [])])]
    .map(id => lines.get(id)).filter(l => l !== undefined);
  const first = findings[0];
  const sameStatus = findings.every(f => f.status === first.status);
  const allCritical = findings.every(f => f.critical && f.status !== 'verified');
  const sharedDetail = findings.length > 1 && findings.every(f => f.detail === first.detail);
  return (
    <article className="eng-finding">
      <div className="row">
        {requirement?.room && <h3>{requirement.room}</h3>}
        {sameStatus && <FindingBadge status={first.status} />}
        {allCritical && <Badge tone="danger" plain>Critical</Badge>}
      </div>
      {requirement && requirement.text !== first.title && <p>{requirement.text}</p>}
      {sharedDetail && <p className="small muted">{first.detail}</p>}
      <ol className="eng-steps">
        {findings.map(f => (
          <li key={f.id}>
            <div className="row">
              <strong>{f.title}</strong>
              {!sameStatus && <FindingBadge status={f.status} />}
              {!allCritical && f.critical && f.status !== 'verified' && <Badge tone="danger" plain>Critical</Badge>}
            </div>
            {!sharedDetail && <p>{f.detail}</p>}
            {f.nextStep && <p className="eng-next">{f.nextStep}</p>}
            {answers[f.id] && <p className="small prewrap"><strong>Saved answer</strong> · {answers[f.id]}</p>}
            {history?.filter(h => h.risk?.current && h.risk.findingId === f.id).map(h =>
              <details key={h.id} className="eng-source">
                <DisclosureSummary density="row">Risk accepted by {h.actor} · {when(h.date)}</DisclosureSummary>
                <p className="prewrap">{h.risk?.reason}</p>
                <p className="prewrap muted">Evidence · {h.risk?.evidence}</p>
              </details>)}
            {history && <TestNote history={history} findingId={f.id} />}
            <div className="eng-tools">
              {onEdit && !f.readOnly && (f.status === 'needs_information' || answers[f.id]) &&
                <Button size="s" onClick={() => onEdit(f)}>{answers[f.id] ? 'Edit answer' : 'Answer'}</Button>}
              {onTest && !f.readOnly && f.status !== 'verified' &&
                <Button size="s" variant={f.status === 'testing_required' ? 'default' : 'ghost'} onClick={() => onTest(f)}>Record test</Button>}
              {onRisk && review.corrections?.eligibleRisks?.includes(f.id) &&
                <Button size="s" variant="ghost" onClick={() => onRisk(f)}>Accept risk</Button>}
              {!f.readOnly && f.status !== 'verified' && <InquiryAction review={review} finding={f} disabled={disabled} />}
              {f.evidence.length > 0 && <details className="eng-source">
                <DisclosureSummary density="row">Evidence ({f.evidence.length})</DisclosureSummary>
                <EvidenceList items={f.evidence} sources={sources} />
              </details>}
              {f.alternatives.length > 0 && <details className="eng-source">
                <DisclosureSummary density="row">Alternatives ({f.alternatives.length})</DisclosureSummary>
                <ul className="eng-list small">{f.alternatives.map((a, i) => <li key={i}>{a}</li>)}</ul>
              </details>}
            </div>
          </li>
        ))}
      </ol>
      <div className="eng-tools">
        {related.length > 0 && <details className="eng-source">
          <DisclosureSummary density="row">Equipment ({related.length})</DisclosureSummary>
          <Equipment lines={related} />
        </details>}
        {references.length > 0 && <details className="eng-source">
          <DisclosureSummary density="row">Sources ({references.length})</DisclosureSummary>
          {references.map(s => <Source key={s.id} source={s} />)}
        </details>}
      </div>
    </article>
  );
}

export default function EngineeringTab({ quote, dirty }: { quote: Quote; dirty: boolean }) {
  const client = useQueryClient();
  const toast = useToast();
  const [room, setRoom] = useState('');
  const [edit, setEdit] = useState<Edit | null>(null);
  const [decision, setDecision] = useState<OpenDecision>();
  const [listening, setListening] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState('');
  const path = `/engineering/quotes/${encodeURIComponent(quote.id)}`;
  const key = ['engineering', 'quote', quote.id, quote.updatedAt];
  const query = useQuery({
    queryKey: key,
    queryFn: () => osFetch<EngineeringReview>(path),
    retry: false,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchInterval: q => {
      if (q.state.error) return false;
      const data = q.state.data;
      if (data?.allowanceStatus === 'pending') return 15000;
      if (data?.status === 'queued' && data.automatic) return 10000;
      return running(data) ? 4000 : false;
    },
  });
  const check = useMutation({
    mutationFn: (body: Pick<EngineeringReview, 'revision' | 'notes' | 'answers'> & { research: boolean }) =>
      osFetch<EngineeringReview>(path, { body }),
    onSuccess: result => {
      client.setQueryData(key, result);
      void client.invalidateQueries({ queryKey: ['engineering', 'reviews'] });
      void client.invalidateQueries({ queryKey: ['engineering', 'product'] });
      setEdit(null);
      toast.show({ kind: 'success', message: running(result) ? 'Research queued.' : 'Engineering review saved.' });
    },
    onError: err => {
      if (err instanceof ApiError && err.isConflict) void query.refetch();
    },
  });

  if (query.isPending) return <Loading label="Checking the saved design…" />;
  if (query.isError) return <ErrorState error={query.error} title="Couldn’t open this review" onRetry={() => void query.refetch()} />;
  const review = query.data;
  const { result, context, status, canEdit, researchEnabled, corrections } = review;
  const waiting = running(review);
  const editingDisabled = dirty || check.isPending || status === 'researching';
  const disabled = editingDisabled || waiting;
  const outdated = context.quoteRevision !== undefined && context.quoteRevision !== quote.rev;
  // A presentation can be recorded during research. The server supplies separate action rights.
  const decisionBlocked = dirty || check.isPending || outdated;
  const open = (choice: OpenDecision['decision']) => {
    if (corrections) setDecision({ decision: choice, revision: review.revision, token: corrections.token });
  };
  const { allowanceStatus, automatic, atLimit } = review;
  const requirements = new Map(result.requirements.map(r => [r.id, r]));
  const rooms = [...new Set(result.requirements.map(r => r.room).filter(Boolean))];
  const currentRoom = rooms.includes(room) && rooms.length > 1 ? room : '';
  const ordered = result.findings.filter(f => !currentRoom || requirements.get(f.requirementId)?.room === currentRoom)
    .sort((a, b) => Number(b.critical) - Number(a.critical) || priority[a.status] - priority[b.status]);
  const unresolved = ordered.filter(f => f.status !== 'verified');
  const verified = ordered.filter(f => f.status === 'verified');
  const critical = unresolved.filter(f => f.critical).length;
  const warnings = Array.from(new Set([...context.warnings, ...result.warnings]));
  const sources = new Map(context.sources.map(s => [s.id, s]));
  const lines = new Map(context.lines.map(l => [l.id, l]));
  const selected = context.lines.filter(l => l.selected);
  const maxLength = edit?.finding ? 1000 : 4000;

  const openEditor = (finding?: Finding) => {
    setVoiceStatus('');
    setListening(false);
    check.reset();
    setEdit({ finding, revision: review.revision, value: finding ? review.answers[finding.id] ?? '' : review.notes });
  };
  const save = (research: boolean) => {
    const answers = { ...review.answers };
    if (edit?.finding) {
      if (edit.value.trim()) answers[edit.finding.id] = edit.value.trim();
      else delete answers[edit.finding.id];
    }
    check.mutate({ revision: edit?.revision ?? review.revision, notes: edit && !edit.finding ? edit.value.trim() : review.notes, answers, research });
  };
  // Preserve risk order by placing each goal at its highest priority finding.
  const renderGroups = (findings: Finding[]) => {
    const groups = new Map<string, Finding[]>();
    for (const f of findings) {
      const group = groups.get(f.requirementId) ?? [];
      group.push(f);
      groups.set(f.requirementId, group);
    }
    return [...groups].map(([id, items]) => (
      <FindingGroup key={id} review={review} disabled={editingDisabled || outdated} findings={items} requirement={requirements.get(id)} sources={sources} lines={lines}
        answers={review.answers} onEdit={canEdit && !editingDisabled ? openEditor : undefined}
        history={corrections?.history}
        onRisk={corrections?.owner && !decisionBlocked ? finding => open({ kind: 'accept-risk', finding }) : undefined}
        onTest={corrections?.canTest && !decisionBlocked ? finding => open({ kind: 'manual-test', finding }) : undefined} />
    ));
  };
  return (
    <div className="stack eng-review" data-testid="engineering-review">
      <header className="eng-header">
        <h2 className="eng-heading">Design review</h2>
        <div className="muted small">
          {context.origin === 'dtools' || quote.importedFrom ? 'D-Tools import' : 'ProTech OS'} · {!review.reviewedAt ? 'Unreviewed' : review.stale ? 'Out of date' : review.design?.review === 'incomplete' ? 'Incomplete review' : reviewStatus[status]}
          {review.reviewedAt && ` · ${when(review.reviewedAt)}`}
        </div>
        <ButtonLink variant="ghost" size="s"><Link to="/engineering">All reviews</Link></ButtonLink>
        <div className="row eng-actions">
          <NetworkPlanner proposalId={quote.id} disabled={dirty} />
          {canEdit && <Button icon={<PencilLine aria-hidden />} disabled={editingDisabled} onClick={() => openEditor()}>Edit intent</Button>}
          {canEdit && <>
            <Button variant={researchEnabled && !automatic ? 'default' : 'primary'} onClick={() => save(false)} disabled={disabled}
              pending={check.isPending && !check.variables.research} icon={<RefreshCw aria-hidden />}>
              {review.reviewedAt ? 'Check again' : 'Check design'}
            </Button>
            {researchEnabled && allowanceStatus !== 'pending' && <Button variant={automatic ? 'default' : 'primary'} icon={<Globe aria-hidden />} onClick={() => save(true)}
              pending={check.isPending && check.variables.research} disabled={disabled}>
              {atLimit ? 'Request extra review' : status === 'failed' ? 'Retry research' : 'Research online'}
            </Button>}
          </>}
        </div>
      </header>
      {dirty && <Banner kind="warn">Save your proposal changes first. This review uses the last saved version.</Banner>}
      {review.stale && <Banner kind="warn" title="This review is out of date">Check the saved design again before relying on earlier findings.</Banner>}
      {allowanceStatus === 'pending' && <div role="status"><Banner title="Awaiting approval">The monthly limit was reached. Local findings are available while the owner reviews this request.</Banner></div>}
      {allowanceStatus === 'declined' && <Banner kind="warn" title="Extra review declined">No additional research was authorized for this design. Local checks remain available.</Banner>}
      {!waiting && !allowanceStatus && (automatic || researchEnabled || atLimit) && <p className="small muted">
        {automatic && (review.reviewedAt
          ? 'Automatic research groups design changes and reuses recent evidence when possible. '
          : 'Choose Check design to start automatic research for this proposal. ')}
        {atLimit ? 'Extra reviews need owner approval.' : status === 'failed' ? 'Retrying starts a fresh paid review.' : researchEnabled && 'Use Research online for a fresh paid review.'}
      </p>}
      {waiting && <div role="status"><Banner title={status === 'queued' ? 'Research queued' : 'Research in progress'}>{status === 'queued' && automatic && 'Edits to saved reviews are grouped for at least two minutes. '}This page will update automatically. You can return later.</Banner></div>}
      {status === 'failed' && <Banner kind="warn">Research stopped. Treat any unconfirmed requirements as open.</Banner>}
      {check.isError && !edit && <Banner kind="danger">{errorMessage(check.error)}</Banner>}
      {outdated && !dirty && <Banner kind="warn">The saved proposal changed. Reload the proposal before reviewing corrections.</Banner>}
      {review.design && <DesignChecks design={review.design} disabled={decisionBlocked || waiting} />}
      {corrections && <DraftCorrections state={corrections} quote={quote} open={open} disabled={decisionBlocked} />}
      {corrections && decision && <CorrectionDialog selected={decision} review={review} state={corrections}
        disabled={decisionBlocked} close={() => setDecision(undefined)} />}
      <BenchTests quoteId={quote.id} review={review} room={currentRoom} disabled={decisionBlocked || waiting} />
      <div className="eng-grid">
        <section className="card" aria-labelledby="eng-findings">
          <div className="card-head">
            <h2 id="eng-findings">{unresolved.length ? `${unresolved.length} open ${unresolved.length === 1 ? 'finding' : 'findings'}` : 'Findings'}</h2>
            {critical > 0 && <Badge tone="danger">{critical} critical</Badge>}
            {rooms.length > 1 && <Select sizeVariant="s" className="eng-room" aria-label="Filter findings by room" value={currentRoom} onChange={e => setRoom(e.target.value)}>
              <option value="">All rooms</option>
              {rooms.map(r => <option key={r}>{r}</option>)}
            </Select>}
          </div>
          {!ordered.length && <p className="card-pad muted">No checks to show yet. Add the intended outcome and exact equipment to assess this design.</p>}
          {renderGroups(unresolved)}
          {verified.length > 0 && <details className="eng-source eng-passed">
            <DisclosureSummary density="row">Verified ({verified.length})</DisclosureSummary>
            {renderGroups(verified)}
          </details>}
        </section>
        <aside className="stack">
          <section className="card">
            <div className="card-head">
              <h2>Design intent</h2>
            </div>
            <div className="card-pad small">
              {review.notes && <p className="prewrap">{review.notes}</p>}
              {!review.notes && !requirements.size && <p className="muted">Describe what the client needs, what is already installed and any site constraints.</p>}
              <ul className="eng-list">
                {result.requirements.map(r => (
                  <li key={r.id}>
                    {r.room && <strong>{r.room}</strong>}
                    <p>{r.text}</p>
                    {r.sourceIds.map(id => sources.has(id) && <Source key={id} source={sources.get(id)!} />)}
                  </li>
                ))}
              </ul>
            </div>
          </section>
          <section className="card card-pad small">
            <h2 className="eng-heading"><BookOpen size={16} aria-hidden /> Review inputs</h2>
            <details className="eng-source">
              <DisclosureSummary density="row">Equipment ({selected.length} selected)</DisclosureSummary>
              <Equipment lines={context.lines} />
            </details>
            <details className="eng-source">
              <DisclosureSummary density="row">Sources ({sources.size})</DisclosureSummary>
              {context.sources.map(s => <Source key={s.id} source={s} />)}
            </details>
            {warnings.map(w => <p key={w} className="eng-warning">{w}</p>)}
            <p className="muted">Internal review only. Checks leave the proposal unchanged.{!researchEnabled && !automatic && !allowanceStatus && !atLimit && ' Online research is off.'}</p>
          </section>
        </aside>
      </div>
      {edit && <Dialog open title={edit.finding ? 'Answer a design question' : 'Edit design intent'}
        description={edit.finding?.nextStep || 'Use plain language to clarify requirements or correct assumptions for this proposal.'}
        onOpenChange={v => { if (!v && !check.isPending) { check.reset(); setEdit(null); } }}
        footer={<>
          <Button disabled={check.isPending} onClick={() => { check.reset(); setEdit(null); }}>Cancel</Button>
          <Button variant="primary" icon={<ClipboardCheck aria-hidden />} pending={check.isPending}
            disabled={editingDisabled || listening || edit.revision !== review.revision} onClick={() => save(false)}>Save and check</Button>
        </>}>
        <div className="stack">
          {check.isError && <Banner kind="danger">{errorMessage(check.error)}</Banner>}
          {edit.revision !== review.revision && <Banner kind="warn">The saved design changed. Copy your text, then reopen this editor to review the latest version.</Banner>}
          <Field label={edit.finding ? 'Your answer' : 'Design intent'} hint={edit.finding && measurementHints.get(edit.finding.title)}>
            {props => <Textarea {...props} disabled={check.isPending} rows={5} value={edit.value}
              onChange={e => setEdit({ ...edit, value: e.target.value })} maxLength={maxLength} />}
          </Field>
          <div className="row eng-voice small">
            <Dictation value={edit.value} maxLength={maxLength} onListeningChange={setListening} onStatus={setVoiceStatus}
              disabled={check.isPending} onChange={value => setEdit(d => d ? { ...d, value } : d)} />
            <span role="status">{voiceStatus || 'Dictate or type your notes'}</span>
          </div>
        </div>
      </Dialog>}
    </div>
  );
}
