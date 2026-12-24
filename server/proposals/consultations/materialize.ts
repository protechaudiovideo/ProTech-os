// A draft becomes a proposal (CNS-050..CNS-053): the customer's Proposals client (the CRM customer, never a second
// record; wave 3H FLD-110), an opportunity, and an Open proposal (a new version on redraft) saved through Fieldline's
// own commands, then ProTech's pricing rules applied (crew labor rate, PM 4%, mobilization 13%, UniFi markup, one
// recommended plan, payment terms, 30-day validity; FLD-100..111). Every write carries a request id made from the
// run, so trying again after a failure replays instead of making a second proposal.
import { initialDrops, dataDrops } from '../../engineering/network-map';
import { NEW_PROPOSAL_CREW, constructionFromScope, termsForConstruction } from '@shared/proposals/pricing-rules';
import { QUOTE_DEFAULTS } from '@shared/proposals/constants';
import { isSafeImageUrl, type QuoteContentPatch, type QuoteLine } from '@shared/proposals/schemas';
import type { DraftPlan } from '@shared/schema/consultations';
import type { Principal as CorePrincipal } from '../../access/permissions';
import type { Db } from '../../db';
import { executeMutation } from '../services/workspace';
import { getOpportunity, getQuote, getTenant } from '../services/repo';
import { newId } from '../ids';
import { applyRules, clientForCustomer } from '../os/actions';
import { os, systemPrincipal } from '../os/context';
import { AppError } from '../http/errors';

/** ProTech OS itself, writing the draft (shown as "Consultation drafter" in Proposals' activity). */
export const DRAFTER_PRINCIPAL = {
  userId: 'system', name: 'Consultation drafter', email: '', via: 'session', roleId: '', roleName: 'System', isAdmin: false, access: { proposals: 'edit' },
} as CorePrincipal;

export class MaterializeError extends Error {}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function linesFromPlan(plan: DraftPlan): QuoteLine[] {
  const out: QuoteLine[] = [];
  for (const l of plan.lines) {
    out.push({
      id: newId('ln', 8), productId: l.source === 'pricelist' ? l.productId : null, name: clip(l.name || 'Item', 180), sku: clip(l.sku ?? '', 80), quantity: l.quantity,
      costCents: Math.max(0, Math.round(l.costCents)), priceCents: Math.max(0, Math.round(l.priceCents)), laborHours: l.laborHoursPerUnit,
      location: clip(l.room, 100), system: clip(l.system, 100), phase: '', category: clip(l.category, 100), taxable: l.taxable, kind: 'equipment',
      description: clip(l.note, 3000), optional: false, selected: true, optionGroup: '', laborType: '', laborRateCents: null, laborCostCents: null,
      imageUrl: l.imageUrl && isSafeImageUrl(l.imageUrl) ? l.imageUrl : '', manufacturer: clip(l.manufacturer, 180), model: clip(l.model, 80), ruleKey: '',
      // Keep the manufacturer’s MSRP for reference only. UniFi markup uses unit cost.
      msrpCents: l.msrpCents,
    });
  }
  for (const w of plan.labor) {
    out.push({
      id: newId('ln', 8), productId: null, name: clip(w.description, 180), sku: '', quantity: w.hours, costCents: w.key.startsWith('task-') ? QUOTE_DEFAULTS.laborCostCents : 0, priceCents: 0, laborHours: 0,
      location: clip(w.room, 100), system: 'Labor', phase: '', category: 'Labor', taxable: false, kind: 'labor', description: clip(w.note, 3000),
      optional: false, selected: true, optionGroup: '', laborType: '', laborRateCents: null, laborCostCents: null, imageUrl: '', manufacturer: '', model: '',
      ruleKey: '', msrpCents: null,
    });
  }
  return out;
}

async function command(tenantId: string, cmd: Record<string, unknown>, requestId: string): Promise<string | null> {
  const { ctx } = await os();
  const principal = systemPrincipal(tenantId, 'Consultation drafter');
  // One retry when someone else saved in the same instant (the workspace revision moved on).
  for (let attempt = 0; ; attempt++) {
    const revision = Number((await getTenant(ctx.db, tenantId)).revision);
    try {
      return (await executeMutation(ctx, principal, { command: cmd, revision, requestId })).selectedId;
    } catch (e) {
      if (attempt === 0 && e instanceof AppError && e.code === 'revision_conflict') continue;
      throw e;
    }
  }
}

export interface MaterializeResult {
  quoteId: string;
  opportunityId: string;
  newVersion: boolean;
  changes: string[];
}

/**
 * Writes the draft into Proposals. `previous` is the consultation's earlier proposal: a redraft becomes its new
 * version while the opportunity is still open; otherwise a new opportunity and proposal are made.
 */
export async function materializeDraft(db: Db, input: { consultationId: string; runId: string; customerId: string; plan: DraftPlan; previousQuoteId: string | null; opportunityId: string | null }): Promise<MaterializeResult> {
  const { ctx, tenantId } = await os();
  const req = (suffix: string) => `cns:${input.consultationId}:${input.runId}:${suffix}`;
  const plan = input.plan;
  const clientId = await clientForCustomer(db, DRAFTER_PRINCIPAL, input.customerId);

  let opportunityId: string | null = null;
  if (input.opportunityId) {
    const opp = await getOpportunity(ctx.db, tenantId, input.opportunityId);
    if (opp && opp.clientId === clientId && opp.stage !== 'won' && opp.stage !== 'lost') opportunityId = opp.id;
  }
  let quoteId: string | null = null;
  let newVersion = false;
  if (opportunityId && input.previousQuoteId) {
    const prev = await getQuote(ctx.db, tenantId, input.previousQuoteId);
    if (prev && prev.opportunityId === opportunityId) {
      quoteId = await command(tenantId, { type: 'quote.duplicate', quoteId: prev.id }, req('ver'));
      newVersion = true;
    }
  }
  if (!opportunityId) {
    opportunityId = await command(tenantId, { type: 'opportunity.create', clientId, name: clip(plan.title || 'Consultation', 120), stage: 'discovery' }, req('opp'));
  }
  if (!opportunityId) throw new MaterializeError('The opportunity was not created.');
  if (!quoteId) quoteId = await command(tenantId, { type: 'quote.create', opportunityId }, req('new'));
  if (!quoteId) throw new MaterializeError('The proposal was not created.');

  const estimated = plan.estimateTaxBps !== undefined;
  const patch: QuoteContentPatch = {
    // Consultation evidence has narrower permissions than a proposal workspace.
    pendingProducts: (plan.pendingProducts ?? []).map(({ evidence: _evidence, ...product }) => product),
    ...(estimated ? {taxBps:plan.estimateTaxBps,laborTaxBps:0,terms:'The deposit is due on acceptance. Equipment is ordered once the deposit clears. The remaining payments follow the schedule below.'} : {}),
    title: clip(plan.title || 'Consultation', 180),
    summary: clip(plan.summary, 3000),
    lines: linesFromPlan(plan),
    ...(plan.scope ? { scope: clip(plan.scope, 10_000) } : {}),
    assumptions: clip(plan.assumptions.map((a) => `• ${a}`).join('\n'), 10_000),
  };
  await initialDrops.run(dataDrops(plan), () => command(tenantId, { type: 'quote.save', quoteId, patch }, req('save')));
  const construction = plan.constructionType ?? (estimated ? null : constructionFromScope([plan.title, plan.summary, plan.scope].join(' ')));
  const applied = await applyRules(db, DRAFTER_PRINCIPAL, quoteId, newVersion ? {} : {
    crew: NEW_PROPOSAL_CREW, paymentTermsKey: termsForConstruction(construction ?? 'existing'),
  });
  return { quoteId, opportunityId, newVersion, changes: applied.changes };
}
