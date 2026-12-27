import { isBulkWire } from '@shared/proposals/bulk-wire';
import { deviceHours, PROGRAMMING_RATE_CENTS } from '@shared/proposals/crew-plan';
// A draft becomes a proposal (CNS-050..CNS-053): the customer's Proposals client (the CRM customer, never a second
// record; wave 3H FLD-110), an opportunity, and an Open proposal (a new version on redraft) saved through Fieldline's
// own commands, then ProTech's pricing rules applied (crew labor rate, PM 4%, mobilization 13%, UniFi markup, one
// recommended plan, payment terms, 30-day validity; FLD-100..111). Pricing commits with the draft save receipt.
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '@shared/schema';
import { initialDrops, dataDrops } from '../../engineering/network-map';
import { NEW_PROPOSAL_CREW, constructionFromScope, termsForConstruction } from '@shared/proposals/pricing-rules';
import { QUOTE_DEFAULTS } from '@shared/proposals/constants';
import { isSafeImageUrl, type QuoteContent, type QuoteContentPatch, type QuoteLine } from '@shared/proposals/schemas';
import { isMonitoring, monitoringPlans, standardOffers } from '@shared/proposals/service-plans';
import type { DraftPlan } from '@shared/schema/consultations';
import type { Principal as CorePrincipal } from '../../access/permissions';
import type { Db } from '../../db';
import { startPerformance } from '../feedback/performance';
import { executeMutation } from '../services/workspace';
import { getOpportunity, getQuote, getTenant } from '../services/repo';
import { newId, sha256Hex } from '../ids';
import { applyRules, clientForCustomer } from '../os/actions';
import { os, systemPrincipal } from '../os/context';

/** ProTech OS itself, writing the draft (shown as "Consultation drafter" in Proposals' activity). */
export const DRAFTER_PRINCIPAL = {
  userId: 'system', name: 'Consultation drafter', email: '', via: 'session', roleId: '', roleName: 'System', isAdmin: false, access: { proposals: 'edit' },
} as CorePrincipal;

export class MaterializeError extends Error {}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function linesFromPlan(plan: DraftPlan, saveRequest?: string): QuoteLine[] {
  const out: QuoteLine[] = [];
  // A retry must reproduce the complete quote.save fingerprint, including every equipment and labor ID.
  const lineId = () => saveRequest ? 'ln_' + sha256Hex(saveRequest + ':' + out.length).slice(0, 20) : newId('ln', 8);
  for (const l of plan.lines) {
    if (l.clientSupplied && (l.source !== 'pricelist' || !l.productId || l.costCents !== 0 || l.priceCents !== 0)) {
      throw new MaterializeError('Check the catalog match and zero equipment price for the client-supplied installation.');
    }
    out.push({
      id: lineId(), productId: l.source === 'pricelist' ? l.productId : null, name: clip(l.name || 'Item', 180), sku: clip(l.sku ?? '', 80), quantity: l.quantity,
      ...(l.clientSupplied === true && { clientSupplied: true }),
      ...(isBulkWire(l) && !l.laborHoursPerUnit && { laborBasis: 'total' as const }),
      costCents: Math.max(0, Math.round(l.costCents)), priceCents: Math.max(0, Math.round(l.priceCents)), laborHours: l.laborHoursPerUnit,
      ...(l.deviceLabor && deviceHours(l.deviceLabor) === l.laborHoursPerUnit && { deviceLabor: { ...l.deviceLabor } }),
      location: clip(l.room, 100), system: clip(l.system, 100), phase: '', category: clip(l.category, 100), taxable: l.taxable, kind: 'equipment',
      description: clip(l.note, 3000), optional: false, selected: true, optionGroup: '', laborType: '', laborRateCents: null, laborCostCents: null,
      imageUrl: l.imageUrl && isSafeImageUrl(l.imageUrl) ? l.imageUrl : '', manufacturer: clip(l.manufacturer, 180), model: clip(l.model, 80), ruleKey: '',
      // Keep the manufacturer’s MSRP for reference only. UniFi markup uses unit cost.
      msrpCents: l.msrpCents,
    });
  }
  const separate = plan.laborOption;
  const extra = separate && plan.labor.length === 1 && !plan.lines.length &&
    plan.labor[0].key === 'task-owned-network' && !plan.pendingProducts?.length && separate.hours>0 && separate.hours<=4 &&
    plan.prewire?.some(r=>r.room===separate.room && r.endpoint==='ap' && r.status==='reuse')
    ? {key:'task-separate-ap',description:'Set up an additional client-supplied access point',room:separate.room,hours:separate.hours,note:''}
    : undefined;
  for (const w of extra ? [...plan.labor,extra] : plan.labor) {
    out.push({
      id: lineId(), productId: null, name: clip(w.description, 180), sku: '', quantity: w.hours, costCents: w.key.startsWith('task-') ? QUOTE_DEFAULTS.laborCostCents : 0, priceCents: 'programming' in w && w.programming ? PROGRAMMING_RATE_CENTS : 0, laborHours: 0,
      location: clip(w.room, 100), system: 'Labor', phase: '', category: 'Labor', taxable: false, kind: 'labor', description: clip(w.note, 3000),
      optional: w === extra, selected: w !== extra, optionGroup: '', laborType: 'programming' in w && w.programming ? 'Programming' : '', laborRateCents: null, laborCostCents: null, imageUrl: '', manufacturer: '', model: '',
      ruleKey: '', msrpCents: null,
    });
  }
  return out;
}

export interface MaterializeResult {
  quoteId: string;
  opportunityId: string;
  newVersion: boolean;
  changes: string[];
}

type PriorTerms = Pick<QuoteContent, 'supportPlans' | 'terms'>;

/** Only change a standard, unchosen monitoring offer. Support terms travel with the version. */
function draftOffers(offer: DraftPlan['monitoringOffer'], previous?: PriorTerms) {
  if (offer === undefined) return {};
  const next = monitoringPlans().filter(p => p.tier === offer);
  if (!previous) return { supportPlans: next };
  const plans = previous.supportPlans;
  const prior = plans.filter(isMonitoring);
  if (prior.length === next.length && prior.every((p, i) => p.tier === next[i]?.tier)) return {};
  if (plans.some(p => p.clientChoice || p.cadence) ||
      prior.some(p => p.selected || p.manual || p.policy) || !standardOffers(prior)) {
    throw new MaterializeError('Review monitoring in the existing proposal. The requested change conflicts with a client choice or protected agreement terms.');
  }
  return { supportPlans: [...plans.filter(p => !isMonitoring(p)), ...next] };
}

/** Shared by the private estimate preview and the initial quote save. */
export function consultationQuotePatch(plan: DraftPlan, previous?: PriorTerms, saveRequest?: string) {
  return {
    // Consultation evidence has narrower permissions than a proposal workspace.
    pendingProducts: (plan.pendingProducts ?? []).map(({ evidence: _evidence, ...product }) => product),
    ...(plan.estimateTaxBps !== undefined ? {
      taxBps: plan.estimateTaxBps, laborTaxBps: 0,
      terms: previous?.terms || 'The deposit is due on acceptance. Equipment is ordered once the deposit clears. The remaining payments follow the schedule below.',
    } : {}),
    ...draftOffers(plan.monitoringOffer, previous),
    ...(!previous && plan.schedulingReserveHours ? {
      crewPlan: { access: 0, integration: 0, returnVisit: 0, instruction: 0, reserve: plan.schedulingReserveHours },
    } : {}),
    title: clip(plan.title || 'Consultation', 180),
    summary: clip(plan.summary, 3000),
    lines: linesFromPlan(plan, saveRequest),
    ...(plan.scope ? { scope: clip(plan.scope, 10_000) } : {}),
    assumptions: clip(plan.assumptions.map((a) => `• ${a}`).join('\n'), 10_000),
  } satisfies QuoteContentPatch;
}

type DraftInput = {
  consultationId: string; runId: string; customerId: string; plan: DraftPlan;
  previousQuoteId: string | null; opportunityId: string | null;
};

/**
 * Writes the draft into Proposals. `previous` is the consultation's earlier proposal: a redraft becomes its new
 * version while the opportunity is still open; otherwise a new opportunity and proposal are made.
 */
export async function materializeDraft(_db: Db, input: DraftInput): Promise<MaterializeResult> {
  const { ctx } = await os();
  // Workspace commands join the current transaction. Bind CRM and pricing reads to that same connection.
  return ctx.db.transaction(client => writeDraft(drizzle(client, { schema }), input));
}

async function writeDraft(db: Db, input: DraftInput): Promise<MaterializeResult> {
  const { ctx, tenantId } = await os();
  const req = (suffix: string) => `cns:${input.consultationId}:${input.runId}:${suffix}`;
  const command = async (cmd: Record<string, unknown>, suffix: string) => {
    const principal = systemPrincipal(tenantId, 'Consultation drafter');
    if (cmd.type === 'quote.save') principal.scopes.push('consultation-draft');
    const revision = Number((await getTenant(ctx.db, tenantId)).revision);
    return executeMutation(ctx, principal, { command: cmd, revision, requestId: req(suffix) });
  };
  const plan = input.plan;
  const clientId = await clientForCustomer(db, DRAFTER_PRINCIPAL, input.customerId);

  let opportunityId: string | null = null;
  if (input.opportunityId) {
    const opp = await getOpportunity(ctx.db, tenantId, input.opportunityId);
    if (opp && opp.clientId === clientId && opp.stage !== 'won' && opp.stage !== 'lost') opportunityId = opp.id;
  }
  let quoteId: string | null = null;
  let newVersion = false;
  let patch: QuoteContentPatch | undefined;
  if (opportunityId && input.previousQuoteId) {
    const prev = await getQuote(ctx.db, tenantId, input.previousQuoteId);
    if (prev && prev.opportunityId === opportunityId) {
      // Resolve any conflict before making a new version or changing a prior agreement.
      patch = consultationQuotePatch(plan, prev, req('save'));
      quoteId = (await command({ type: 'quote.duplicate', quoteId: prev.id }, 'ver')).selectedId;
      newVersion = true;
    }
  }
  if (!opportunityId) {
    opportunityId = (await command({ type: 'opportunity.create', clientId, name: clip(plan.title || 'Consultation', 120), stage: 'discovery' }, 'opp')).selectedId;
  }
  if (!opportunityId) throw new MaterializeError('The opportunity was not created.');
  if (!quoteId) quoteId = (await command({ type: 'quote.create', opportunityId }, 'new')).selectedId;
  if (!quoteId) throw new MaterializeError('The proposal was not created.');

  const estimated = plan.estimateTaxBps !== undefined;
  patch ??= consultationQuotePatch(plan, undefined, req('save'));
  const saved = await initialDrops.run(dataDrops(plan), () => command({ type: 'quote.save', quoteId, patch }, 'save'));
  // The receipt and priced version commit together. A replay may be reading a subsequent human edit.
  if (saved.replayed) return { quoteId, opportunityId, newVersion, changes: [] };
  const construction = plan.constructionType ?? (estimated ? null : constructionFromScope([plan.title, plan.summary, plan.scope].join(' ')));
  const applied = await applyRules(db, DRAFTER_PRINCIPAL, quoteId, {
    revision: saved.revision,
    ...(!newVersion && { crew: NEW_PROPOSAL_CREW, paymentTermsKey: termsForConstruction(construction ?? 'existing') }),
  });
  const priced = await getQuote(ctx.db, tenantId, quoteId);
  if (!priced) throw new MaterializeError('The priced draft could not be loaded.');
  await startPerformance(ctx.db, priced, tenantId);
  return { quoteId, opportunityId, newVersion, changes: applied.changes };
}
