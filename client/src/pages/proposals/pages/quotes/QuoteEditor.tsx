import { Button as ActionButton } from '@/components/ui/button';
import { PageHeader } from '@/components/ds/page-header';
import { SectionPicker } from '@/components/ui/section-picker';
import { splitQuoteAssumptions } from '@shared/proposals/proposal-text';
import { isProjectFee } from '@shared/proposals/project-fees';
import { PresentButton, presentationSearch, type PresentationFormat } from '../../components/proposal/PresentButton';
import DToolsHistory from '../DToolsHistory';
import { HistoryLink } from '../ProposalHistory';
import { useQueryClient } from '@tanstack/react-query';
import {
  LayoutGrid, ReceiptText, FileText, ShieldCheck, ClipboardCheck, Users, Workflow,
  Bot,
  ChevronDown,
  CopyPlus,
  Eye,
  FileStack,
  FolderKanban,
  Lock,
  MoreHorizontal,
  Mic,
  RotateCcw,
  Save,
  Sparkles,
  ThumbsDown,
  FolderPlus,
  Clipboard,
  Printer,
  GitBranchPlus,
} from 'lucide-react';
import { lazy, useEffect, useMemo, useState } from 'react';
import { Link, useBlocker, useNavigate, useParams, useSearchParams } from 'react-router';
import { compareDateOnly, formatDateOnly } from '@shared/proposals/dates';
import { minutesSummary } from '@shared/proposals/minutes-summary';
import { isMonitoring } from '@shared/proposals/service-plans';
import { formatCents } from '@shared/proposals/money';
import { PendingProducts } from '../../components/quote/PendingProducts';
import { LineEditor } from '../../components/quote/LineEditor';
import { QuoteStatusBadge, StageBadge } from '../../components/StatusBadges';
import { Badge, Banner, Button, ConfirmDialog, Dialog, EmptyState, Field, Input, IssueList, Menu, Select, Textarea, useToast } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { buildAgentHandoff } from '../../lib/quoteView';
import { indexWorkspace, useCommand, useWs } from '../../lib/workspace';
import { publicationsKey } from '../../components/proposal/api';
import { OverviewSection, PlansSection, TermsSection, TotalsPanel } from './editor/sections';
import { ReviewTab } from './editor/ReviewTab';
import { ProTechTab } from './editor/ProTechTab';
import { useQuoteDraft } from './editor/useQuoteDraft';
import { useIsPhone } from '@/components/ds/use-phone';
import { ConsultationBanner } from '../consultations/ConsultationBanner';
import { useCanConsult } from '../consultations/api';

const EngineeringTab = lazy(() => import('../engineering/EngineeringTab'));

type TabId = 'overview' | 'quoting' | 'terms' | 'plans' | 'review' | 'protech' | 'engineering';
const sectionIcons = {overview: LayoutGrid, quoting: ReceiptText, terms: FileText, plans: ShieldCheck, review: ClipboardCheck, protech: Users, engineering: Workflow};
const TABS: { id: TabId; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'quoting', label: 'Quoting' },
  { id: 'terms', label: 'Scope & terms' },
  { id: 'plans', label: 'Service plans' },
  { id: 'review', label: 'Review' },
  // ProTech OS (plan 5.9): pricing rules, the job and racks, and the client's page.
  { id: 'protech', label: 'Rules & sharing' },
  { id: 'engineering', label: 'Engineering' },
];

function duration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? (hours ? hours + 'h ' : '') + (minutes % 60) + 'm' : hours + 'h';
}

export default function QuoteEditor() {
  const { quoteId = '' } = useParams();
  const ws = useWs();
  const quote = ws.quotes.find((q) => q.id === quoteId);
  if (!quote) {
    return (
      <EmptyState
        title="Proposal not found"
        action={
          <ActionButton asChild size="sm"><Link to="/quotes">
            Back to proposals
          </Link></ActionButton>
        }
      >
        This proposal does not exist in your workspace, or the link is mistyped.
      </EmptyState>
    );
  }
  return <Editor key={quote.id} quoteId={quote.id} />;
}

function Editor({ quoteId }: { quoteId: string }) {
  const ws = useWs();
  const idx = useMemo(() => indexWorkspace(ws), [ws]);
  const quote = idx.quotes.get(quoteId)!;
  const opportunity = idx.opportunities.get(quote.opportunityId) ?? null;
  const client = opportunity ? idx.clients.get(opportunity.clientId) ?? null : null;
  const project = idx.projectByQuote.get(quote.id) ?? null;
  const oppProject = opportunity ? idx.projectByOpportunity.get(opportunity.id) ?? null : null;
  const { draft, setDraft, dirty, save, saving, saveError, conflict, discard, validation } = useQuoteDraft(quote, ws);
  const { run, pending: commandPending } = useCommand();
  const navigate = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const phone = useIsPhone();
  const [params, setParams] = useSearchParams();
  const canEngineer = useCanConsult();
  const allowedTabs = canEngineer ? TABS : TABS.filter(t => t.id !== 'engineering');
  const tabs = quote.original ? allowedTabs.filter(t => ['overview', 'quoting', 'protech', 'engineering'].includes(t.id))
    .map(t => ({ ...t, label: t.id === 'overview' ? 'Original' : t.id === 'quoting' ? 'Imported lines' : t.label })) : allowedTabs;
  const section = tabs.find(t => t.id === params.get('tab'))
    ?? tabs.find(t => t.id === (quote.original ? 'overview' : 'quoting'))!;
  const tab = section.id;
  const [reviewPending, setReviewPending] = useState(false);
  const setTab = (t: TabId) => {
    setReviewPending(false);
    setParams((p) => {
      const n = new URLSearchParams(p);
      n.set('tab', t);
      return n;
    }, { replace: true });
  };

  const [dialog, setDialog] = useState<null | 'version' | 'template' | 'agent' | 'decline' | 'reopen' | 'win'>(null);
  const imported = quote.importedFrom === 'dtools';
  const locked = imported || quote.status !== 'open' || opportunity?.stage === 'won' || opportunity?.stage === 'lost';
  const expired = !!quote.expiresOn && compareDateOnly(quote.expiresOn, ws.today) < 0;
  const totals = validation.totals;
  const reviewTime = tab === 'review' && ws.canRelease && !locked && totals?.includedLineCount &&
    !draft.pendingProducts?.length && !validation.issues.length ? minutesSummary(draft.lines, totals, draft.crewPlan) : null;
  const recommendation = draft.supportPlans.find(p => !isMonitoring(p) && (p.recommended ?? p.selected));

  // Unsaved-changes guard: in-app navigation and browser unload.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    // The previous module may be outside React Router. Let the existing
    // parent action invoke the unsaved-draft blocker before leaving.
    const stayInRouter = (event: Event) => event.preventDefault();
    window.addEventListener('protech:before-cross-app-back', stayInRouter);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('protech:before-cross-app-back', stayInRouter);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [dirty]);

  const doSave = async () => {
    const ok = await save();
    if (ok) {
      toast.show({ kind: 'success', message: `Saved ${quote.number} v${quote.version}.` });
      void qc.invalidateQueries({ queryKey: publicationsKey(quote.id) });
    }
    return ok;
  };

  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const hasPending = !!draft.pendingProducts?.length;
  const reviewPricing = () => {
    setTab('quoting');
    setReviewPending(true);
  };
  const previewDisabled = hasPending || saving || conflict || commandPending;
  const openPreview = async (view: PresentationFormat | 'client' | 'print') => {
    if (previewDisabled || (dirty && !(await save()))) return;
    const suffix = view === 'client' ? '' : view === 'print' ? '?print=1' : presentationSearch(view);
    setPreviewPath(`/quotes/${quote.id}/preview${suffix}`);
  };
  // Let the saved draft and the navigation guard update before leaving. A cached
  // preview from an earlier save must not flash on screen or be sent to print.
  useEffect(() => {
    if (!previewPath || saving) return;
    setPreviewPath(null);
    if (dirty || previewDisabled || blocker.state !== 'unblocked') return;
    void qc.resetQueries({ queryKey: publicationsKey(quote.id), exact: true });
    void navigate(previewPath);
  }, [previewPath, saving, dirty, previewDisabled, blocker.state, qc, quote.id, navigate]);

  const previewActions = (held = false) => (
    <div className="qe-preview-actions" role="group" aria-label="Proposal views">
      <PresentButton disabled={previewDisabled || held} onPresent={openPreview} />
      <Button size="s" className="qe-preview-btn" inset="compact" aria-label="Client preview" title="Client preview" icon={<Eye aria-hidden />} disabled={previewDisabled} onClick={() => void openPreview('client')}>
        <span>Client preview</span>
      </Button>
    </div>
  );

  // D-43: an imported quote is history; Revise makes the first ProTech OS version of it.
  const revise = async () => {
    const res = await run({ type: 'quote.duplicate', quoteId: quote.id });
    toast.show({ kind: 'success', message: 'New ProTech OS version created from the imported quote. Lines not in the catalog are marked.' });
    if (res.selectedId) navigate(`/quotes/${res.selectedId}?tab=quoting`);
  };

  const createProposal = async () => {
    if (dirty) {
      const ok = await doSave();
      if (!ok) return;
    }
    setTab('review');
  };

  const pendingReview = (
    <PendingProducts items={draft.pendingProducts} review={reviewPending} editor={locked || saving || commandPending ? undefined : {
      lines: draft.lines,
      resolve: (item, line) => setDraft(d => {
        if (!d.pendingProducts?.includes(item)) return d;
        return {
          ...d,
          pendingProducts: d.pendingProducts.filter(p => p !== item),
          lines: line ? [...d.lines.filter(l => !isProjectFee(l)), line, ...d.lines.filter(isProjectFee)] : d.lines,
        };
      }),
    }} />
  );

  const jump = tab === 'quoting' && !phone && (
    <Button
      className="qe-jump" inset="compact"
      size="s"
      title="View proposal totals"
      onClick={() => document.getElementById('quote-breakdown')?.scrollIntoView({ block: 'center' })}
    >
      {quote.original ? formatCents(quote.original.totalCents) : totals ? formatCents(totals.totalCents) : '—'}
      <ChevronDown aria-hidden />
    </Button>
  );
  const saveState = imported ? 'Read only' : saving ? 'Saving…' : dirty ? 'Unsaved changes' : 'All changes saved';

  return (
    <div className={tab === 'quoting' ? 'qe qe-items' : 'qe'}>
      <PageHeader title={draft.title} className="mb-0" />
      <header className="qe-head">
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="qe-crumbs small">
            <span className="mono small muted">{quote.number} · v{quote.version}</span>
            <QuoteStatusBadge status={quote.status} expired={expired} />
            {!phone && opportunity && <span className="qe-stage"><StageBadge stage={opportunity.stage} /></span>}
          </div>
          <div className="small muted qe-client-line">
            {client?.name ?? 'Unknown client'}
            {client?.contact && client.contact!==client.name ? ` · ${client.contact}` : ''}<span className="qe-validity"> · valid through {formatDateOnly(draft.expiresOn) || '—'}</span>
            {jump && <span className="qe-inline-total">{jump}</span>}
            {quote.parentQuoteId && <> · <Link to={`/quotes/${quote.parentQuoteId}`}>previous version</Link></>}
          </div>
        </div>
        <div className="qe-head-actions">
          {jump && <div className="qe-main-total">{jump}</div>}
          <span className={`qe-savestate ${dirty ? 'is-dirty' : ''}`} role="status" aria-live="polite">
            {saveState}
          </span>
          {!locked && (
            <Button aria-label="Save" title={saveState} className="qe-header-save" inset="compact" icon={<Save aria-hidden />} onClick={() => void doSave()} pending={saving} disabled={!dirty} variant={dirty ? 'default' : 'ghost'}>
              <span>Save</span>
            </Button>
          )}
          {!phone && !locked && (
            <Button className="qe-create" inset="compact" variant="primary" icon={<Sparkles aria-hidden />} onClick={() => void createProposal()} pending={saving}>
              Create proposal
            </Button>
          )}
          {imported && (
            <Button
              variant="primary"
              icon={<GitBranchPlus aria-hidden />}
              pending={commandPending}
              disabled={opportunity?.stage === 'won' || opportunity?.stage === 'lost'}
              onClick={() => void revise()}
              data-testid="button-revise-imported"
            >
              Revise
            </Button>
          )}
          {quote.status === 'accepted' && !imported && !project && !oppProject && (
            <ActionButton type="button" iconOnly="below-sm" title="Create project" aria-label="Create project" onClick={() => setDialog('win')}>
              <FolderPlus aria-hidden />
              <span className="hidden sm:inline">Create project</span>
            </ActionButton>
          )}
          {!phone && (project || oppProject) && (
            <ActionButton asChild size="sm"><Link to={`/projects/${(project ?? oppProject)!.id}`}>
              <FolderKanban aria-hidden /> Open project
            </Link></ActionButton>
          )}
          <Menu
            trigger={<Button iconOnly aria-label="More proposal actions" icon={<MoreHorizontal aria-hidden />} />}
            items={[
              ...(quote.original ? [
                { label: 'View original record', icon: <Eye aria-hidden />, onSelect: () => navigate(`/history/quote/${quote.original!.sourceId}`) },
              ] : [
                { label: 'Preview saved quote', icon: <Eye aria-hidden />, onSelect: () => void openPreview('client'), disabled: previewDisabled },
                { label: 'Print or save PDF', icon: <Printer aria-hidden />, onSelect: () => void openPreview('print'), disabled: previewDisabled },
              ]),
              ...(phone && !locked ? [{ label: 'Create proposal', icon: <Sparkles aria-hidden />, onSelect: () => void createProposal(), disabled: saving, separatorBefore: true }] : []),
              ...(opportunity ? [{ label: 'Open opportunity', onSelect: () => navigate(`/opportunities?focus=${opportunity.id}`) }] : []),
              ...(phone && (project || oppProject) ? [{ label: 'Open project', onSelect: () => navigate(`/projects/${(project ?? oppProject)!.id}`) }] : []),
              { label: 'All proposals', onSelect: () => navigate('/quotes') },
              { label: 'New version…', separatorBefore: true, icon: <CopyPlus aria-hidden />, onSelect: () => setDialog('version'), disabled: opportunity?.stage === 'won' || opportunity?.stage === 'lost' },
              { label: 'Save as template…', icon: <FileStack aria-hidden />, onSelect: () => setDialog('template') },
              { label: 'Ask a connected agent…', icon: <Bot aria-hidden />, onSelect: () => setDialog('agent'), disabled: quote.status !== 'open' },
              ...(quote.sourceTranscriptId ? [{ label: 'Open source transcript', icon: <Mic aria-hidden />, onSelect: () => navigate(`/studio/${quote.sourceTranscriptId}`) }] : []),
              ...(ws.canRelease && quote.status === 'presented' && !imported ? [{ label: 'Mark declined…', icon: <ThumbsDown aria-hidden />, onSelect: () => setDialog('decline'), separatorBefore: true }] : []),
              ...(ws.canRelease && (quote.status === 'presented' || quote.status === 'declined') && !imported
                ? [{ label: 'Reopen for editing…', icon: <RotateCcw aria-hidden />, onSelect: () => setDialog('reopen'), disabled: opportunity?.stage === 'won' || opportunity?.stage === 'lost' }]
                : []),
            ]}
          />
        </div>
      </header>


      {imported && (
        <Banner kind="info" title={<span className="row" style={{ gap: 6 }}><Lock size={14} aria-hidden /> Imported quote</span>}>
          {quote.original ? <>
            <strong className="money">{formatCents(quote.original.totalCents)}</strong> · Original proposal total.
            {opportunity?.stage === 'won' || opportunity?.stage === 'lost'
              ? ' This opportunity is closed.'
              : ' Revise creates a separate draft and recalculates its pricing.'}
          </> : <>
          <HistoryLink quoteId={quote.id} />{' '}
          This is an imported quote kept as read-only history ({quote.status === 'accepted' ? 'accepted' : quote.status === 'declined' ? 'declined' : 'not accepted'}).
          {opportunity?.stage === 'won' || opportunity?.stage === 'lost'
            ? ' Its opportunity is closed; changes to a won job go through change orders.'
            : ' Revise makes a new ProTech OS version you can edit, with each line on its catalog product; lines that are not in the catalog are marked for you to check.'}
          </>}
        </Banner>
      )}
      {locked && !imported && (
        <details className="qe-lock">
          <summary>
            <Lock size={14} aria-hidden /> This proposal is locked
            <ChevronDown size={14} aria-hidden className="motion-safe:transition-transform" />
          </summary>
          <p>
            {quote.status === 'accepted'
              ? 'Accepted proposals cannot change. Create a new version for a revised offer, or use a project change order once a project exists.'
              : quote.status === 'presented'
                ? 'It was recorded as Presented. Reopen it to edit (saved copies are kept), mark it declined, or record approval in Review.'
                : quote.status === 'declined'
                  ? 'It was marked Declined. Reopen it to edit, or create a new version.'
                  : opportunity?.stage === 'won'
                    ? 'The opportunity is Won. Use project change orders for scope changes.'
                    : 'The opportunity is Lost. Reopen the opportunity before editing.'}
          </p>
        </details>
      )}
      {conflict && (
        <Banner
          kind="danger"
          title="This proposal changed elsewhere"
          action={
            <Button size="s" onClick={discard}>
              Discard my draft & load latest
            </Button>
          }
        >
          Another tab or a connected agent saved a newer version while you were editing. Your unsaved draft is still shown, but saving it would overwrite reviewed changes, so ProTech OS will refuse. Copy anything you need, then load the latest version and re-apply your edits.
        </Banner>
      )}
      {!!saveError && !conflict && (
        <Banner kind="danger" title="Not saved">
          {errorMessage(saveError)}
          <IssueList error={saveError} />
        </Banner>
      )}
      {!imported && expired && quote.status !== 'accepted' && (
        <Banner kind="warn">This proposal expired on {formatDateOnly(quote.expiresOn, 'long')}. Update “Valid through” in Overview before presenting it.</Banner>
      )}

      <div className="qe-section-row">
        <SectionPicker
          testId="proposal-section-picker"
          label="Proposal sections"
          className="qe-section-picker"
          value={tab}
          onValueChange={setTab}
          options={tabs.map(t => ({
            value: t.id,
            label: t.label,
            icon: sectionIcons[t.id],
            suffix: t.id === 'review' && validation.issues.length > 0 && (
              <span className="ml-auto tabular-nums">{validation.issues.length}<span className="sr-only">{validation.issues.length === 1 ? ' issue' : ' issues'}</span></span>
            ),
          }))}
        />
        {reviewTime && totals && (
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline justify-end gap-x-3 text-right text-small tabular-nums"
            data-testid="proposal-review-summary">
            <Link data-tap="inline" replace to="?tab=overview" title="Review labor in Overview">
              Install {duration(reviewTime.installation)} · Program {duration(reviewTime.programming)}
            </Link>
            <Link data-tap="inline" replace to="?tab=plans" title="Review recommended service plan">
              {recommendation ? 'Plan · ' + recommendation.name : 'No plan'}
            </Link>
            <strong>{formatCents(totals.totalCents)}</strong>
          </div>
        )}
        {!quote.original && tab !== 'review' && (!phone || !hasPending) && previewActions()}
      </div>

      {tab !== 'quoting' && hasPending && (
        <Banner kind="warn">Resolve pending products before presenting. <Button variant="link" data-tap="inline" onClick={reviewPricing}>Review pricing</Button></Banner>
      )}
      <div role="region" id={`panel-${tab}`} aria-label={section.label} className="qe-panel" tabIndex={-1}>
        {tab === 'engineering' && (
          <div className="stack">
            <ConsultationBanner quoteId={quote.id} calculations={splitQuoteAssumptions(draft.assumptions).engineering} />
            <EngineeringTab quote={quote} dirty={dirty || saving || conflict} />
          </div>
        )}
        {tab === 'overview' && quote.original && <DToolsHistory quoteSourceId={quote.original.sourceId} />}
        {tab === 'overview' && !quote.original && <OverviewSection draft={draft} setDraft={setDraft} totals={totals} disabled={locked} client={client} opportunity={opportunity} />}
        {tab === 'quoting' && (
          <div className="qe-quoting">
            <div style={{ minWidth: 0 }}>
              <LineEditor
                pendingReview={pendingReview}
                lines={quote.original ? draft.lines : draft.lines.filter(l => !isProjectFee(l))}
                onChange={(lines) => setDraft((d) => ({ ...d, lines: [...lines, ...d.lines.filter(isProjectFee)] }))}
                totals={totals}
                rates={{ laborRateCents: draft.laborRateCents, laborCostCents: draft.laborCostCents }}
                disabled={locked}
                viewKey={quote.id}
              />
              {validation.issues.some((i) => i.path === 'lines' || i.path.startsWith('lines.')) && (
                <Banner kind="danger" title="Line issues">
                  <ul className="qe-issues">
                    {validation.issues
                      .filter((i) => i.path === 'lines' || i.path.startsWith('lines.'))
                      .slice(0, 6)
                      .map((i, n) => (
                        <li key={n}>{i.message}</li>
                      ))}
                  </ul>
                </Banner>
              )}
            </div>
            <aside className="qe-aside" id="quote-breakdown">
              <div className="card card-pad">
                {quote.original ? <><span className="muted">Original proposal total</span>
                  <h2 className="money">{formatCents(quote.original.totalCents)}</h2>
                  <p>Imported lines may omit original adjustments. See Original for the full record.</p>
                </> : <TotalsPanel totals={totals} draft={draft} compact />}
              </div>
            </aside>
          </div>
        )}
        {tab === 'terms' && <TermsSection draft={draft} setDraft={setDraft} disabled={locked} totals={totals} />}
        {tab === 'plans' && <PlansSection totalCents={totals?.totalCents??0} plans={draft.supportPlans} disabled={locked} onChange={(supportPlans) => setDraft((d) => ({ ...d, supportPlans }))} />}
        {tab === 'protech' && <ProTechTab onFix={key => {
            if (key === 'pending_equipment') return reviewPricing();
            const target = key === 'validity' || key === 'discount' ? 'overview' : key === 'service_plan' ? 'plans' : 'quoting';
            setTab(target);
            requestAnimationFrame(() => {
              const panel = document.getElementById('panel-' + target);
              const field = panel?.querySelector<HTMLElement>(key === 'validity' ? '#quote-valid' : key === 'discount' ? '#quote-discount' : key === 'service_plan' ? 'input[type=checkbox],button' : '[aria-label="Search lines"]') ?? panel;
              field?.focus({ preventScroll: true });
              field?.scrollIntoView({ block: 'center' });
            });
          }} quote={quote} draft={draft} dirty={dirty} ws={ws} opportunity={opportunity} project={project ?? oppProject} />}
        {tab === 'review' && (
          <ReviewTab quote={quote} draft={draft} dirty={dirty} validation={validation} ws={ws} client={client} opportunity={opportunity} onSave={doSave} saving={saving}
            previewActions={previewActions} onPrint={previewDisabled ? undefined : () => void openPreview('print')} />
        )}
      </div>

      {/* Sticky footer total on narrow screens */}
      <div className="qe-mobilebar" data-floating-bar="">
        <span className="small muted" role="status" aria-live="polite">{saveState}</span>
        <strong className="money">{quote.original ? formatCents(quote.original.totalCents) : totals ? formatCents(totals.totalCents) : '—'}</strong>
        {!locked && (
          <Button size="s" variant="primary" pending={saving} disabled={!dirty} onClick={() => void doSave()}>
            Save
          </Button>
        )}
      </div>

      {/* ---------------------------------------------------------------- dialogs */}
      <Dialog
        open={blocker.state === 'blocked'}
        onOpenChange={(o) => !o && blocker.state === 'blocked' && blocker.reset()}
        title="Leave without saving?"
        description="Your unsaved changes to this proposal will be lost."
        footer={
          <>
            <Button onClick={() => blocker.state === 'blocked' && blocker.reset()}>Stay</Button>
            <Button
              onClick={async () => {
                if (blocker.state !== 'blocked') return;
                const ok = await save();
                if (ok) blocker.proceed();
              }}
              pending={saving}
            >
              Save and leave
            </Button>
            <Button variant="danger" onClick={() => blocker.state === 'blocked' && blocker.proceed()}>
              Discard changes
            </Button>
          </>
        }
      />

      <NewVersionDialog
        open={dialog === 'version'}
        onOpenChange={(o) => setDialog(o ? 'version' : null)}
        dirty={dirty}
        onCreate={async (note) => {
          const res = await run({ type: 'quote.duplicate', quoteId: quote.id, revisionNote: note });
          toast.show({ kind: 'success', message: 'New version created as an Open draft. The previous version is unchanged.' });
          if (res.selectedId) navigate(`/quotes/${res.selectedId}?tab=quoting`);
        }}
      />
      <TemplateDialog
        open={dialog === 'template'}
        onOpenChange={(o) => setDialog(o ? 'template' : null)}
        dirty={dirty}
        templates={ws.templates}
        defaultName={draft.title}
        onSave={async (name, description, templateId) => {
          await run({ type: 'template.save', quoteId: quote.id, name, description, ...(templateId ? { templateId } : {}) });
          toast.show({ kind: 'success', message: `Template “${name}” saved from the saved proposal. Customer identity and approvals are not included.` });
        }}
      />
      <AgentHandoffDialog
        open={dialog === 'agent'}
        onOpenChange={(o) => setDialog(o ? 'agent' : null)}
        dirty={dirty}
        quote={{ id: quote.id, number: quote.number, version: quote.version, sourceTranscriptId: quote.sourceTranscriptId }}
      />
      <ConfirmDialog
        open={dialog === 'decline'}
        onOpenChange={(o) => setDialog(o ? 'decline' : null)}
        title="Mark this proposal declined?"
        body="Records that the client declined this version. Its saved copies are kept, and you can reopen it or create a new version later."
        confirmLabel="Mark declined"
        danger
        onConfirm={async () => {
          await run({ type: 'quote.transition', quoteId: quote.id, to: 'declined' });
          void qc.invalidateQueries({ queryKey: publicationsKey(quote.id) });
          toast.show({ kind: 'success', message: `${quote.number} marked Declined.` });
        }}
      />
      <ConfirmDialog
        open={dialog === 'reopen'}
        onOpenChange={(o) => setDialog(o ? 'reopen' : null)}
        title="Reopen for editing?"
        body="The proposal returns to Open so you can change it. Saved copies stay unchanged. Present it again when ready."
        confirmLabel="Reopen"
        onConfirm={async () => {
          await run({ type: 'quote.transition', quoteId: quote.id, to: 'open' });
          void qc.invalidateQueries({ queryKey: publicationsKey(quote.id) });
          toast.show({ kind: 'success', message: `${quote.number} reopened for editing.` });
        }}
      />
      <ConfirmDialog
        open={dialog === 'win'}
        onOpenChange={(o) => setDialog(o ? 'win' : null)}
        title="Create a project and mark the opportunity Won?"
        body={
          <>
            Creates one project from this accepted proposal with its selected lines, the accepted total of{' '}
            <strong className="money">{totals ? formatCents(totals.totalCents) : '—'}</strong>, and the original payment schedule. Later scope changes use change orders.
          </>
        }
        confirmLabel="Create project"
        onConfirm={async () => {
          const res = await run({ type: 'opportunity.win', quoteId: quote.id });
          toast.show({ kind: 'success', message: 'Project created and opportunity marked Won.' });
          if (res.selectedId) navigate(`/projects/${res.selectedId}`);
        }}
      />
      {commandPending && <span className="sr-only">Working…</span>}
    </div>
  );
}

function NewVersionDialog({ open, onOpenChange, onCreate, dirty }: { open: boolean; onOpenChange: (o: boolean) => void; onCreate: (note: string) => Promise<void>; dirty: boolean }) {
  const [note, setNote] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (pending) return;
        if (o) {
          setNote('');
          setError(null);
        }
        onOpenChange(o);
      }}
      title="Create a new version"
      description="Copies the saved content into an independent Open draft with a fresh expiry. Approvals, saved copies and transcript links are not copied."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button
            variant="primary"
            pending={pending}
            onClick={async () => {
              setPending(true);
              setError(null);
              try {
                await onCreate(note.trim());
                onOpenChange(false);
              } catch (e) {
                setError(e);
              } finally {
                setPending(false);
              }
            }}
          >
            Create version
          </Button>
        </>
      }
    >
      <div className="stack">
        {dirty && <Banner kind="warn">You have unsaved changes. The new version copies the last saved content, not your unsaved edits.</Banner>}
        <Field label="Revision note" hint="Shown to the client on the new version — what changed and why.">
          {(p) => <Textarea {...p} rows={3} maxLength={3000} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        {!!error && <Banner kind="danger">{errorMessage(error)}</Banner>}
      </div>
    </Dialog>
  );
}

function TemplateDialog({
  open,
  onOpenChange,
  onSave,
  templates,
  defaultName,
  dirty,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onSave: (name: string, description: string, templateId?: string) => Promise<void>;
  templates: { id: string; name: string; description: string }[];
  defaultName: string;
  dirty: boolean;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (pending) return;
        if (o) {
          setName(defaultName);
          setDescription('');
          setTemplateId('');
          setError(null);
        }
        onOpenChange(o);
      }}
      title="Save as template"
      description="Keeps lines, prices, labor, taxes, adjustments, scope, terms, presentation, payment schedule and support plans. Never includes the client, opportunity, approvals or transcript links."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button
            variant="primary"
            pending={pending}
            disabled={!name.trim()}
            onClick={async () => {
              setPending(true);
              setError(null);
              try {
                await onSave(name.trim(), description.trim(), templateId || undefined);
                onOpenChange(false);
              } catch (e) {
                setError(e);
              } finally {
                setPending(false);
              }
            }}
          >
            {templateId ? 'Update template' : 'Save template'}
          </Button>
        </>
      }
    >
      <div className="stack">
        {dirty && <Banner kind="warn">Templates are created from the saved proposal. Save first to include your latest edits.</Banner>}
        {templates.length > 0 && (
          <Field label="Save to">
            {(p) => (
              <Select
                {...p}
                value={templateId}
                onChange={(e) => {
                  setTemplateId(e.target.value);
                  const t = templates.find((x) => x.id === e.target.value);
                  if (t) {
                    setName(t.name);
                    setDescription(t.description);
                  }
                }}
              >
                <option value="">A new template</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    Replace “{t.name}”
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <Field label="Template name">{(p) => <Input {...p} value={name} maxLength={180} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="Description">{(p) => <Textarea {...p} rows={2} maxLength={3000} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
        {!!error && <Banner kind="danger">{errorMessage(error)}</Banner>}
      </div>
    </Dialog>
  );
}

function AgentHandoffDialog({
  open,
  onOpenChange,
  dirty,
  quote,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  dirty: boolean;
  quote: { id: string; number: string; version: number; sourceTranscriptId: string | null };
}) {
  const [request, setRequest] = useState('');
  const [copied, setCopied] = useState<null | 'ok' | 'fail'>(null);
  const text = request.trim() ? buildAgentHandoff({ quoteId: quote.id, number: quote.number, version: quote.version, sourceTranscriptId: quote.sourceTranscriptId, request }) : '';
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) {
          setRequest('');
          setCopied(null);
        }
        onOpenChange(o);
      }}
      wide
      title="Ask a connected agent to change this proposal"
      description="ProTech OS prepares an instruction for an external agent you have connected through MCP (for example Claude Code or Codex). Nothing is changed until that agent saves a draft, which you then review here."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Close</Button>
          <Button
            variant="primary"
            icon={<Clipboard aria-hidden />}
            disabled={!text || dirty}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(text);
                setCopied('ok');
              } catch {
                setCopied('fail');
              }
            }}
          >
            Copy instruction
          </Button>
        </>
      }
    >
      <div className="stack">
        {dirty && <Banner kind="warn" title="Save first">The agent reads the saved proposal. Save your local changes before handing off, or they would be overwritten or ignored.</Banner>}
        <Field label="What should change?" hint="Example: “Add a second Sonos Amp for the patio and remove the kitchen ceiling speakers.”">
          {(p) => <Textarea {...p} rows={3} maxLength={2000} value={request} disabled={dirty} onChange={(e) => setRequest(e.target.value)} />}
        </Field>
        {text && (
          <Field label="Instruction to paste into your agent">
            {(p) => <Textarea {...p} className="mono" rows={12} readOnly value={text} onFocus={(e) => e.currentTarget.select()} />}
          </Field>
        )}
        {copied === 'ok' && <Banner kind="success">Copied. Paste it into your connected agent; this is not an executed edit.</Banner>}
        {copied === 'fail' && <Banner kind="warn">Copy failed — select the text above and copy it manually.</Banner>}
        <p className="xs muted">
          Agents can only edit Open drafts with catalog prices; they cannot present, approve, send, charge or delete. Set up connections on the <Link to="/agents">Agent connections</Link> page.
        </p>
      </div>
    </Dialog>
  );
}

