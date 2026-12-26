import { DisclosureSummary } from '@/components/ui/disclosure';
import { Checkbox } from '@/components/ui/checkbox';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Bot, CheckCircle2, Clipboard, FileText, HelpCircle, RefreshCw, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { formatInstant } from '@shared/proposals/dates';
import { formatCents } from '@shared/proposals/money';
import { isDraftable, type AnalysisItem, type SourceRef, type TranscriptAnalysis } from '@shared/proposals/transcript';
import { PricingBadge } from '../../components/StatusBadges';
import { ButtonLink, Badge, Banner, Button, ConfirmDialog, EmptyState, ErrorState, IssueList, Loading, PageHeader, ProductThumb, useToast } from '../../components/ui';
import { apiFetch, errorMessage } from '../../lib/api';
import { useCommand } from '../../lib/workspace';
import { agentTaskForTranscript, SOURCE_LABELS, STATUS_LABELS, STUDIO_KEY, transcriptKey, useStudio, type TranscriptDetail as Detail } from './studioApi';
import { useCanConsult } from '../consultations/api';
import { Estimating } from '../consultations/Estimating';
import './studio.css';

export default function TranscriptDetail() {
  const { transcriptId = '' } = useParams();
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const studio = useStudio();
  const canEstimate = useCanConsult();
  const q = useQuery({
    queryKey: transcriptKey(transcriptId),
    queryFn: ({ signal }) => apiFetch<Detail>(`/api/proposal-assistant/${encodeURIComponent(transcriptId)}`, { signal }),
    refetchInterval: (query) => (query.state.data?.analyzing ? 3000 : false),
  });
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<unknown>(null);
  const [confirmRerun, setConfirmRerun] = useState(false);

  if (q.isLoading) return <Loading rows={6} />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} title="This transcript could not be loaded" />;
  const t = q.data;
  const ai = studio.data?.ai;

  const analyze = async (force = false) => {
    setAnalyzing(true);
    setAnalyzeError(null);
    try {
      const res = await apiFetch<{ session: Detail; reused: boolean }>(`/api/proposal-assistant/${encodeURIComponent(t.id)}/analyze`, { method: 'POST', body: force ? { force: true } : {} });
      qc.setQueryData(transcriptKey(t.id), res.session);
      void qc.invalidateQueries({ queryKey: STUDIO_KEY });
    } catch (e) {
      setAnalyzeError(e);
      void q.refetch();
    } finally {
      setAnalyzing(false);
    }
  };

  return (
    <div className="stack-l">
      <PageHeader
        eyebrow={`${SOURCE_LABELS[t.sourceKind]}${t.sourceId ? ` · ${t.sourceId}` : ''}`}
        title={t.title}
        sub={
          <span className="row" style={{ gap: 8 }}>
            <Badge tone={t.status === 'applied' ? 'success' : t.status === 'review' ? 'info' : t.analyzing ? 'signal' : 'neutral'}>{STATUS_LABELS[t.status]}</Badge>
            {t.opportunityName ? <><Link to={`/opportunities?focus=${t.opportunityId}`}>{t.opportunityName}</Link> · {t.clientName}</> : 'Opportunity deleted'} · imported {formatInstant(t.createdAt)}
          </span>
        }
      />
      {params.get('existing') && <Banner kind="info">This exact transcript was already imported, so the existing record was opened instead of creating a duplicate.</Banner>}
      {t.appliedQuoteId && t.appliedQuoteNumber && (
        <Banner kind="success" title={`Draft ${t.appliedQuoteNumber ?? ''} was created from this transcript`} action={<ButtonLink size="s"><Link to={`/quotes/${t.appliedQuoteId}`}><FileText aria-hidden /> Open draft</Link></ButtonLink>}>
          Each transcript creates at most one linked draft. Edit quantities, rooms and products in the proposal editor.
        </Banner>
      )}
      {t.opportunityName && canEstimate && (t.sourceKind === 'plaud-mcp' || t.sourceKind === 'plaud-export') && (
        <Estimating key={t.id} kind="studio" id={t.id} />
      )}
      <div className="tx-grid">
        <section className="card" aria-labelledby="seg-h">
          <div className="card-head">
            <h2 id="seg-h">Source passages</h2>
            <span className="xs muted">
              {t.segments.length} passages · {t.charCount.toLocaleString()} characters · original text preserved
            </span>
          </div>
          <ol className="segments">
            {t.segments.map((s) => (
              <li key={s.id} id={`seg-${s.id}`} tabIndex={-1}>
                <div className="seg-meta">
                  <span className="mono seg-id">{s.id}</span>
                  {s.start && <span className="mono xs muted">{s.start}</span>}
                  {s.speaker && <span className="seg-speaker">{s.speaker}</span>}
                </div>
                <p className="prewrap">{s.text}</p>
              </li>
            ))}
          </ol>
        </section>
        {t.opportunityName && <div className="stack-l">
          <section className="card" aria-labelledby="an-h">
            <div className="card-head">
              <h2 id="an-h">Analysis</h2>
              {t.analysis && (
                <Button size="s" variant="ghost" icon={<RefreshCw aria-hidden />} disabled={!ai?.configured || analyzing || t.analyzing} onClick={() => setConfirmRerun(true)}>
                  Re-run
                </Button>
              )}
            </div>
            <div className="card-body stack">
              {t.lastError && !t.analyzing && (
                <Banner kind="danger" title="The last analysis did not complete">
                  {t.lastError.message} {t.lastError.retryable ? 'The transcript is saved; you can try again.' : ''}
                </Banner>
              )}
              {!!analyzeError && (
                <Banner kind="danger">
                  {errorMessage(analyzeError)}
                  <IssueList error={analyzeError} />
                </Banner>
              )}
              {t.analyzing || analyzing ? (
                <div className="stack" aria-live="polite">
                  <Loading rows={2} label="Analyzing transcript" />
                  <p className="small muted">Analyzing with {ai?.provider ?? 'the configured provider'}. This can take up to 90 seconds; the transcript stays saved either way.</p>
                </div>
              ) : t.analysis ? (
                <AnalysisReview t={t} analysis={t.analysis} />
              ) : ai?.configured ? (
                <div className="stack">
                  <p className="small">
                    Analyze sends the numbered passages, this opportunity’s context and up to 150 relevant priced catalog products to {ai.provider} ({ai.model}). Results are checked against the transcript before you see them. Nothing is added to a proposal until you choose.
                  </p>
                  <div>
                    <Button variant="primary" icon={<Sparkles aria-hidden />} onClick={() => analyze(false)}>
                      Analyze transcript
                    </Button>
                  </div>
                </div>
              ) : (
                <Banner kind="warn" title={ai?.status === 'disabled' ? 'In-app analysis is turned off' : 'Setup required for in-app analysis'}>
                  {ai?.message ?? 'Checking configuration…'} You can still use a connected agent (below) or build the proposal manually.
                </Banner>
              )}
            </div>
          </section>
          <AgentHandoff t={t} />
        </div>}
      </div>
      <ConfirmDialog
        open={confirmRerun}
        onOpenChange={setConfirmRerun}
        title="Re-run the analysis?"
        confirmLabel="Re-run analysis"
        body="This sends the transcript to the AI provider again and replaces the saved analysis (it is billed again by the provider). Drafts already created are not changed."
        onConfirm={() => analyze(true)}
      />
    </div>
  );
}

function Cite({ r }: { r: SourceRef }) {
  return (
    <a
      className="cite"
      href={`#seg-${r.segmentId}`}
      onClick={(e) => {
        e.preventDefault();
        const el = document.getElementById(`seg-${r.segmentId}`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el?.focus();
      }}
      title={`“${r.quote}”`}
    >
      <span className="mono">{r.segmentId}</span>
      {r.timestamp ? <span className="muted"> {r.timestamp}</span> : null}
      <span className="cite-quote">“{r.quote}”</span>
    </a>
  );
}

function AnalysisReview({ t, analysis }: { t: Detail; analysis: TranscriptAnalysis }) {
  const navigate = useNavigate();
  const toast = useToast();
  const { run, pending } = useCommand();
  const qc = useQueryClient();
  const initial = useMemo(() => new Set(analysis.proposedItems.map((it, i) => (isDraftable(it) && it.verified ? i : -1)).filter((i) => i >= 0)), [analysis]);
  const [selected, setSelected] = useState<Set<number>>(initial);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => setSelected(initial), [initial]);
  const selectedTotal = [...selected].reduce((a, i) => {
    const it = analysis.proposedItems[i];
    return a + (it?.product?.priceCents ?? 0) * (it?.quantity ?? 0);
  }, 0);

  const createDraft = async () => {
    setError(null);
    try {
      const res = await run({ type: 'quote.from-transcript', transcriptId: t.id, selectedItems: [...selected].sort((a, b) => a - b) });
      await qc.invalidateQueries({ queryKey: STUDIO_KEY });
      await qc.invalidateQueries({ queryKey: transcriptKey(t.id) });
      toast.show({ kind: 'success', message: 'Draft created — review it in the editor.' });
      navigate(`/quotes/${res.selectedId}`);
    } catch (e) {
      setError(e);
    }
  };

  return (
    <div className="stack">
      <p className="xs muted">
        {analysis.provider.provider} · {analysis.provider.model} · {formatInstant(analysis.generatedAt)} · {analysis.candidateCount} catalog candidates considered
      </p>
      <div>
        <h3 className="an-h">{analysis.title}</h3>
        <p className="small prewrap">{analysis.summary}</p>
      </div>
      {analysis.warnings.length > 0 && (
        <Banner kind="warn" title="Review before drafting">
          <ul className="an-list">
            {analysis.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </Banner>
      )}
      <details open>
        <DisclosureSummary className="font-semibold">Requirements ({analysis.requirements.length})</DisclosureSummary>
        <ul className="an-reqs">
          {analysis.requirements.map((r, i) => (
            <li key={i}>
              <div className="row" style={{ gap: 6, alignItems: 'flex-start', flexWrap: 'nowrap' }}>
                {r.verified ? <CheckCircle2 size={15} className="ok" aria-label="Evidence verified" /> : <AlertTriangle size={15} className="warn" aria-label="Evidence not verified" />}
                <span className="small">{r.description}</span>
              </div>
              <div className="cites">{r.sourceRefs.map((s, k) => <Cite key={k} r={s} />)}</div>
            </li>
          ))}
        </ul>
      </details>
      <div className="stack" style={{ gap: 8 }}>
        <div className="row-between">
          <h3 className="an-h">Suggested items</h3>
          <span className="xs muted">Only matched, quantified, priced suggestions can be added. Exact quotes prove the passage exists, not that the product choice is right.</span>
        </div>
        <ul className="an-items">
          {analysis.proposedItems.map((it, i) => (
            <SuggestionRow
              key={i}
              item={it}
              checked={selected.has(i)}
              disabled={!isDraftable(it) || !!t.appliedQuoteId}
              onToggle={(on) =>
                setSelected((s) => {
                  const n = new Set(s);
                  if (on) n.add(i);
                  else n.delete(i);
                  return n;
                })
              }
            />
          ))}
        </ul>
      </div>
      {(['assumptions', 'exclusions', 'questions'] as const).map((k) =>
        analysis[k].length ? (
          <details key={k}>
            <DisclosureSummary className="font-semibold">
              {k === 'questions' ? 'Open questions' : k[0].toUpperCase() + k.slice(1)} ({analysis[k].length})
            </DisclosureSummary>
            <ul className="an-list small">
              {analysis[k].map((x, i) => (
                <li key={i}>{x}</li>
              ))}
            </ul>
          </details>
        ) : null,
      )}
      {!!error && (
        <Banner kind="danger">
          {errorMessage(error)}
          <IssueList error={error} />
        </Banner>
      )}
      {t.appliedQuoteId ? (
        <Banner kind="info">A draft already exists for this transcript. Make further changes in the proposal editor.</Banner>
      ) : (
        <div className="row-between an-cta">
          <span className="small">
            {selected.size} selected · ≈ {formatCents(selectedTotal)} equipment at catalog prices
          </span>
          <Button variant="primary" pending={pending} disabled={selected.size === 0} onClick={createDraft}>
            Create draft from {selected.size} item{selected.size === 1 ? '' : 's'}
          </Button>
        </div>
      )}
    </div>
  );
}

function SuggestionRow({ item: it, checked, disabled, onToggle }: { item: AnalysisItem; checked: boolean; disabled: boolean; onToggle: (on: boolean) => void }) {
  const reason = !it.catalogProductId || !it.product ? 'No confident catalog match' : it.quantity === null ? 'Quantity not stated' : it.product.pricingStatus === 'needs_price' ? 'Needs an approved price' : null;
  return (
    <li className={`an-item ${disabled ? 'is-disabled' : ''}`}>
      <label className="an-item-check">
        <Checkbox checked={checked} disabled={disabled} onChange={(e) => onToggle(e.target.checked)} aria-label={`Include ${it.description}`} />
      </label>
      <ProductThumb src={it.product?.imageUrl} alt={it.product?.name ?? it.description} />
      <div className="grow stack" style={{ gap: 4, minWidth: 0 }}>
        <div className="row" style={{ gap: 6 }}>
          <strong className="small">{it.product?.name ?? it.description}</strong>
          <Badge tone={it.confidence === 'high' ? 'success' : it.confidence === 'medium' ? 'info' : 'signal'} plain>
            {it.confidence} confidence
          </Badge>
          {!it.verified && <Badge tone="signal">Evidence unverified</Badge>}
          {it.product && <PricingBadge status={it.product.pricingStatus} />}
        </div>
        <div className="xs muted">
          Qty {it.quantity ?? '—'} · {it.location || 'No room'} · {it.system || 'No system'}
          {it.product ? ` · ${formatCents(it.product.priceCents)} each` : ''}
        </div>
        {it.product && it.description !== it.product.name && <div className="xs">Heard: {it.description}</div>}
        {it.rationale && <div className="xs muted">{it.rationale}</div>}
        <div className="cites">{it.sourceRefs.map((s, k) => <Cite key={k} r={s} />)}</div>
        {reason && (
          <div className="xs warn-text row" style={{ gap: 4 }}>
            <HelpCircle size={13} aria-hidden /> {reason} — add it manually in the editor if needed.
          </div>
        )}
        {it.flags.map((f, k) => (
          <div key={k} className="xs warn-text">
            {f}
          </div>
        ))}
      </div>
    </li>
  );
}

function AgentHandoff({ t }: { t: Detail }) {
  const toast = useToast();
  const text = agentTaskForTranscript(t);
  return (
    <section className="card" aria-labelledby="ag-h">
      <div className="card-head">
        <h2 id="ag-h" className="row" style={{ gap: 6 }}>
          <Bot size={16} aria-hidden /> Draft with a connected agent
        </h2>
        <Button
          size="s"
          icon={<Clipboard aria-hidden />}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              toast.show({ kind: 'success', message: 'Agent task copied' });
            } catch {
              toast.show({ kind: 'error', message: 'Copy failed — select the text and copy it manually.' });
            }
          }}
        >
          Copy task
        </Button>
      </div>
      <div className="card-body stack">
        <p className="xs muted">Paste this into Claude Code, Codex or another agent connected to the ProTech OS MCP server. It prepares a draft only; you review everything here.</p>
        <details><DisclosureSummary>Review task text</DisclosureSummary><pre className="agent-task">{text}</pre></details>
        {t.segments.length === 0 && <EmptyState title="No passages" />}
      </div>
    </section>
  );
}
