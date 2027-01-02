// The editor's "Pricing & client" tab (plan 5.9, D-36/D-40): ProTech's pricing rules (crew → labor rate, PM,
// mobilization with trash removal, UniFi cost + 40%, a discount only as a line, ≥ 30 days' validity, one recommended
// service plan, one extra-parts line, 50/40/10 or 30/30/30/10), the job ("Design racks" opens the Rack Builder),
// sharing on the customer's private page (the person copies the link; nothing is sent) and, once accepted, the job
// and its payment milestones.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, AlertTriangle, CheckCircle2, Copy, ExternalLink, Link2, Server, Share2, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { useLocation } from 'wouter';
import { checkPricingRules } from '@shared/proposals/pricing-rules';
import { currentHandoff, HandoffPanel, useProjectHandoff } from '../../../components/protech/ProjectHandoff';
import { formatInstant } from '@shared/proposals/dates';
import type { Opportunity, Project, Quote, Workspace } from '@shared/proposals/schemas';
import { ButtonLink, Badge, Banner, Button, Field, Select, useToast } from '../../../components/ui';
import { errorMessage } from '../../../lib/api';
import { WORKSPACE_KEY } from '../../../lib/workspace';
import { publicationsKey } from '../../../components/proposal/api';
import { osFetch, type RulesView, type SharingView } from '../../../lib/osApi';
import { contentOfDraft, type Draft } from './useQuoteDraft';
import { SendToClientCard } from '../../../components/protech/SendToClientCard';
import '../../../components/protech/protech-os.css';

type Crew = 'standard' | 'with_alman';
type Terms = '' | 'standard' | 'newConstruction' | 'wholeHome';

export function ProTechTab({ onFix, quote, draft, dirty, ws, opportunity, project }: { onFix: (key: string) => void; quote: Quote; draft: Draft; dirty: boolean; ws: Workspace; opportunity: Opportunity | null; project: Project | null }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [, navigate] = useLocation();
  const rules = useQuery({ queryKey: ['os-rules', quote.id, quote.rev], queryFn: () => osFetch<RulesView>(`/rules?quoteId=${encodeURIComponent(quote.id)}`) });
  const sharing = useQuery({ queryKey: ['os-sharing', quote.id], queryFn: () => osFetch<SharingView>(`/quotes/${encodeURIComponent(quote.id)}/sharing`), refetchInterval: quote.status === 'presented' ? 15_000 : false });
  const handoff = useProjectHandoff(project?.id);
  const [crew, setCrew] = useState<Crew>((draft.crew || 'with_alman') as Crew);
  const [terms, setTerms] = useState<Terms>(draft.paymentTermsKey || '');
  const [busy, setBusy] = useState<null | 'rules' | 'job' | 'share' | 'link'>(null);
  const [error, setError] = useState<unknown>(null);
  const [link, setLink] = useState<string | null>(null);
  const [changes, setChanges] = useState<string[]>([]);
  const open = quote.status === 'open' && opportunity?.stage !== 'won' && opportunity?.stage !== 'lost';

  // The check runs on the draft as you edit, with the rules from the server.
  const issues = rules.data && open
    ? checkPricingRules(contentOfDraft(draft), rules.data.rules, { today: ws.today, expiresOn: draft.expiresOn })
    : rules.data?.issues ?? [];
  const blocking = issues.filter((i) => i.blocking);
  const unapplied = draft.crew !== crew || (draft.paymentTermsKey || '') !== terms;

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: WORKSPACE_KEY });
    await qc.invalidateQueries({ queryKey: ['os-rules', quote.id] });
    await qc.invalidateQueries({ queryKey: ['os-sharing', quote.id] });
    await qc.invalidateQueries({ queryKey: publicationsKey(quote.id) });
  };
  const act = async (what: NonNullable<typeof busy>, fn: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const applyRules = () => act('rules', async () => {
    const r = await osFetch<{ changes: string[] }>(`/quotes/${encodeURIComponent(quote.id)}/apply-rules`, { body: { crew, paymentTermsKey: terms, revision: ws.revision } });
    setChanges(r.changes);
    await refresh();
    toast.show({ kind: 'success', message: r.changes.length ? 'Pricing rules applied.' : 'Already follows the pricing rules.' });
  });
  const designRacks = () => act('job', async () => {
    const r = await osFetch<{ coreProjectId: string }>(`/quotes/${encodeURIComponent(quote.id)}/job`, { body: {} });
    navigate(`/rack-builder/jobs/${r.coreProjectId}`);
  });
  const share = (newLink: boolean) => act(newLink ? 'link' : 'share', async () => {
    const r = await osFetch<{ linkUrl: string | null }>(`/quotes/${encodeURIComponent(quote.id)}/share`, { body: { newLink } });
    setLink(r.linkUrl);
    await refresh();
    toast.show({ kind: 'success', message: r.linkUrl ? 'Shared. Copy the link and send it to the client yourself.' : 'Shared on the customer’s page.' });
  });

  const preview = useQuery({
    queryKey: ['rack-preview', quote.id, draft.lines], enabled: open && dirty,
    queryFn: () => osFetch<NonNullable<RulesView['rackPlans']>>('/rack-preview', { body: { lines: draft.lines } }),
    retry: false,
  });
  const plans = open ? (dirty ? preview.data : rules.data?.rackPlans) : undefined;
  const pendingProducts = !!draft.pendingProducts?.length;
  const latest = sharing.data?.shared[0] ?? null;
  const h = currentHandoff(handoff);

  // D-43: imported history is never shared, signed, given a job or re-priced; Revise makes a version that can.
  if (quote.importedFrom === 'dtools') {
    return (
      <div className="os-grid" data-testid="panel-protech">
        <Banner kind="info" title="Imported quote">
          Pricing rules, the client page, signing and the job work on ProTech OS versions. Use Revise at the top to make one from this quote.
        </Banner>
      </div>
    );
  }
  return (
    <div className="os-grid" data-testid="panel-protech">
      {!!error && <Banner kind="danger">{errorMessage(error)}</Banner>}

      <section className="card card-pad stack" aria-labelledby="os-rules-h">
        <div className="row-between">
          <h2 className="qe-h2" id="os-rules-h">Pricing rules</h2>
          {rules.data && open && (blocking.length ? <Badge tone="danger">{blocking.length} to fix</Badge> : issues.length ? <Badge tone="signal">{issues.length} to check</Badge> : <Badge tone="success">Follows the rules</Badge>)}
        </div>
        {open ? (
          <>
            {issues.length > 0 ? (
              <ul className="os-issues" data-testid="list-rule-issues">
                {[...blocking, ...issues.filter(i => !i.blocking)].map((i) => (
                  <li key={i.key} className={i.blocking ? 'is-blocking' : 'is-warning'}>{i.blocking ? <AlertCircle aria-hidden /> : <AlertTriangle aria-hidden />} <span>{i.message}
                    {i.blocking && <Button variant="link" className="ml-2" onClick={() => onFix(i.key)}>
                      {i.key === 'pending_equipment' ? 'Review products' : i.key === 'validity' ? 'Edit validity' : i.key === 'discount' ? 'Edit discount' : i.key === 'service_plan' ? 'Review plans' : 'Review lines'}
                    </Button>}
                  </span></li>
                ))}
              </ul>
            ) : rules.data ? <p className="small" data-testid="text-rules-ok"><CheckCircle2 size={14} aria-hidden /> This proposal follows the pricing rules.</p> : null}
            {rules.isError && <Banner kind="warn" action={<Button onClick={() => void rules.refetch()}>Try again</Button>}>Couldn’t check the pricing rules.</Banner>}
            <div className="os-two">
              <Field label="Crew" hint={rules.data ? `Labor $${((rules.data.crews.find((c) => c.key === crew)?.rateCents ?? 0) / 100).toFixed(0)}/hr` : undefined}>
                {(p) => (
                  <Select {...p} value={crew} onChange={(e) => setCrew(e.target.value as Crew)} data-testid="select-crew">
                    {(rules.data?.crews ?? []).map((c) => <option key={c.key} value={c.key}>{c.label} (${(c.rateCents / 100).toFixed(0)}/hr)</option>)}
                  </Select>
                )}
              </Field>
              <Field label="Payment terms" hint="Use standard terms for existing homes of any size.">
                {(p) => (
                  <Select {...p} value={terms} onChange={(e) => setTerms(e.target.value as Terms)} data-testid="select-terms">
                    {!draft.paymentTermsKey && <option value="">Keep custom schedule</option>}
                    {draft.paymentTermsKey === 'wholeHome' && <option value="wholeHome">Saved whole-home schedule</option>}
                    {(rules.data?.paymentTerms ?? []).map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
                  </Select>
                )}
              </Field>
            </div>
            {unapplied && <p role="status" className="small muted">These selections are not applied yet. Sharing uses saved pricing.</p>}
            {dirty && <Banner kind="warn">Save your changes first; the rules work on the saved proposal.</Banner>}
            <div className="row">
              <Button variant="primary" icon={<Sparkles aria-hidden />} pending={busy === 'rules'} disabled={dirty || !rules.data} onClick={() => void applyRules()} data-testid="button-apply-rules">
                Apply pricing rules
              </Button>
            </div>
            {rules.data && (
              <p className="xs muted">
                {rules.data.proposalPricing.pmLabel} {rules.data.proposalPricing.pmPercent}% of equipment and labor · {rules.data.proposalPricing.mobilizationLabel} {rules.data.proposalPricing.mobilizationPercent}% of labor · UniFi at cost + {rules.data.proposalPricing.unifiMarkupPercent}% · valid at least {rules.data.proposalPricing.minValidityDays} days · one recommended service plan. Change these in Admin → Business rules.
              </p>
            )}
            {changes.length > 0 && (
              <ul className="os-issues" data-testid="list-rule-changes">
                {changes.map((c, i) => <li key={i} className="is-ok"><CheckCircle2 aria-hidden /> {c}</li>)}
              </ul>
            )}

          </>
        ) : (
          <p className="small muted">The rules apply while a proposal is Open. {quote.status === 'presented' ? 'Reopen it to change prices.' : ''}</p>
        )}
      </section>

      <section className="card card-pad stack" aria-labelledby="os-job-h">
        <h2 className="qe-h2" id="os-job-h">Job and racks</h2>
        {plans?.length ? plans.map(plan => (
          <div className="small" key={plan.room} data-testid="proposal-rack">
            <strong>{plan.room} · {plan.size}</strong>
            <p>{plan.spare}</p>
            {(plan.vents.one > 0 || plan.vents.two > 0) && <p>Vents · {plan.vents.one} × 1U · {plan.vents.two} × 2U</p>}
            {plan.included > 0 && <p className="muted">Rack includes {plan.included} × 2U vents and {plan.included} × 2U shelves.</p>}
            {plan.parts.length > 0 && <p>Still needed · {plan.parts.join(' · ')}</p>}
            {plan.review.map(note => <p key={note} className="muted">{note}</p>)}
          </div>
        )) : <p className="small muted">{open && dirty && preview.isPending ? 'Checking rack space…' :
          open && dirty && preview.isError ? 'Check the equipment lines to refresh the rack plan.' :
          'Design racks on the job. Acceptance creates the equipment list from this proposal.'}</p>}
        <div className="row">
          <Button icon={<Server aria-hidden />} pending={busy === 'job'} onClick={() => void designRacks()} data-testid="button-design-racks">Design racks</Button>
          {h && handoff.data?.canOpenJob && <ButtonLink><a href={`/projects/${h.coreProjectId}`} data-testid="link-open-job"><ExternalLink aria-hidden /> Open job</a></ButtonLink>}
        </div>
      </section>

      <section className="card card-pad stack" aria-labelledby="os-share-h">
        <h2 className="qe-h2" id="os-share-h">Client page</h2>
        {quote.status === 'accepted' ? (
          <Banner kind="success" title={quote.acceptanceSnapshot?.method === 'e_signature' ? `Signed by ${quote.acceptanceSnapshot.approverName}` : 'Accepted'}>
            {quote.acceptanceSnapshot?.method === 'e_signature' ? `The client accepted on their page and signed with ProTech Sign (${formatInstant(quote.acceptanceSnapshot.acceptedAt)}).` : 'Approval was recorded in ProTech OS.'}
          </Banner>
        ) : !ws.canRelease ? (
          <p className="small muted" data-testid="owner-review-required">Ben reviews the final proposal and shares it with the client. You can still edit the draft and preview it privately.</p>
        ) : (
          <>
            <p className="small muted">Sharing marks the proposal Presented and puts this copy on the customer’s private page. They can accept and sign there. You send the link yourself.</p>
            {dirty && <Banner kind="warn">Save your changes before sharing.</Banner>}
            {blocking.length > 0 && <Banner kind="warn">Resolve {blocking.length} pricing {blocking.length === 1 ? 'issue' : 'issues'} before sharing. <Button variant="link" data-tap="inline" onClick={() => document.getElementById('os-rules-h')?.scrollIntoView({ block: 'center' })}>Review issues</Button></Banner>}
            <div className="row">
              <Button variant="primary" icon={<Share2 aria-hidden />} pending={busy === 'share'} disabled={pendingProducts || dirty || blocking.length > 0 || (quote.status !== 'open' && quote.status !== 'presented')} onClick={() => void share(false)} data-testid="button-share-client">
                {latest ? 'Share the current version' : 'Share with the client'}
              </Button>
              {latest && <Button icon={<Link2 aria-hidden />} pending={busy === 'link'} disabled={pendingProducts} onClick={() => void share(true)} data-testid="button-new-link">Make a new link</Button>}
            </div>
          </>
        )}
        {link && (
          <div className="os-link" data-testid="box-client-link">
            <code data-testid="text-client-link">{link}</code>
            <Button size="s" icon={<Copy aria-hidden />} onClick={() => void navigator.clipboard?.writeText(link).then(() => toast.show({ kind: 'success', message: 'Link copied.' }), () => undefined)}>Copy</Button>
          </div>
        )}
        {link && <p className="xs muted">This link opens the customer’s private page. Any earlier link for this customer no longer works.</p>}
        {!link && latest && <p className="xs muted">On the customer’s page since {formatInstant(latest.sharedAt)}.{ws.canRelease && ' Copy the link from the customer page or make a new link to replace it.'}</p>}
        {latest?.signature && (
          <p className="small" data-testid="text-signature-status">
            {latest.signature === 'waiting' ? 'The client opened the signing page and has not finished signing yet.' : latest.signature === 'accepted' ? `Signed by ${latest.signerName}.` : latest.signature === 'declined' ? 'The client declined or the signing link expired.' : 'Signed; finishing up.'}
          </p>
        )}
      </section>

      <SendToClientCard quote={quote} disabled={pendingProducts || dirty || blocking.length > 0} />

      {project && <HandoffPanel key={project.id} projectId={project.id} query={handoff} onQuote />}
    </div>
  );
}
