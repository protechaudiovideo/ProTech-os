// A private, repeatable test. The caller supplies the synthetic model readings.
// The very same prompt, verification, catalog, local engineering and pricing
// code run in a read-only transaction. Nothing can promote this to a sales job.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { allocatePayments } from '@shared/proposals/calc';
import { hasScope } from '../../access/middleware';
import { registerTool } from '../../platform/mcp';
import { badRequest, HttpError } from '../../lib/http';
import { estimate } from './estimate';
import { quoteWithdrawalReason } from './quote-withdrawal';
import { OpenAIDraftError } from './openai-draft';


// Keep the private rehearsal and both receipt tools in sync.
export const estimateReviewChecks = [
  'For v59, check who approved and supplies each item, later revisions, separate options and the final model and count by room. Verify catalog dimensions, pack sizes and physical units. Compare disk, switch and camera orders to approvals and completed jacks to new wiring. A room reference cannot put an option in base. Separate orders and direct withdrawals skip external product research.',
  'For v58, check the final model, room and count, including changes across turns. Compare physical units with unitsPerSale and cable stock with route labor. Check standalone power separately from rack parts, camera finishes, mounts and usable recording capacity.',
  'For v49, check shared wiring, retained systems and new equipment separately.',
  'For v50, compare panel variants, speaker counts by room, cited camera approvals and provisional wiring hours.',
  'Anonymous speaker changes are context only.',
  'For v51, check room-specific cancellations against the surviving orders and verify component exclusions in product titles.',
  'Check direct panel requests and distinguish speaker positions from room names.',
  'For v54, check agreed device counts separately from coverage and mounting locations.',
  'For v55, check exact catalog orders, package counts and who supplies the wiring.',
  'For v56, verify the sale unit, approved quantity and destination of each order, including separately retained equipment.',
  'For v57, compare full product names, quantities and rooms with the final purchase instructions.',
  'Check separate packages and who supplies each item.',
  'Compare explicit package assignments with base lines and options.',
  'Shared purchases stay in base.',
  'A single explicit model order with no priced candidate can reach pendingProducts with zero readings.',
  'Check each named purchase against its own quantity, destination and supplier.',
  'Verify unitsPerSale, separate disks and trade-supplied mounting hardware.',
  'For v53, verify a room and quantity against the specific order.',
  'Check later decisions on replacements, switches and confirmed wiring.',
].join(' ');

const input = {
  synthetic: z.literal(true).describe('Fictional material only. Do not include client or site identifiers.'),
  transcript: z.string().trim().min(30).max(150_000),
  recorderSummary: z.string().trim().min(1).max(60_000).optional(),
  readings: z.array(z.string().min(2).max(90_000)).max(3).optional()
    .describe('Ordered JSON strings matching the returned schema, or report.fictionalReadings for the same fictional exercise. Omit for a new prompt. No prices or expected answers.'),
};

registerTool({
  name: 'proposals_rehearse_estimate',
  module: 'proposals',
  access: 'read',
  strictInput: true,
  permitted: p => p.isAdmin && p.via !== 'device' && p.access.proposals === 'manage' && hasScope(p, 'proposals', 'manage'),
  description: 'Rehearse a fictional walkthrough. Admin with Proposals manage only. An explicitly withdrawn quote returns status withdrawn without pricing. When status is reading_required, use the returned prompt, candidates and schema. Only supply readings as requested. Repeat with readings to exercise local engineering, labor, scope, pricing, plans and payment schedule with no paid AI requests. A specialty correction requests only items with 1-based request indexes and original bracketed sentence numbers. Preserve the original references. Exact local catalog recovery requires no second reading. Check report.selection for extracted roles, specialty decisions and one-based source references. Verify room-specific purchases and exclusions, repeated orders, corrected sizes and reversals. From v45, give one bracketed sentence number as evidence for each new search. Check the confirmed total for shared locations and pendingProducts for made-to-order pricing. Check wiring-only proposals separately from later equipment, wired doorbell replacements, declined additional entrances and uncertain power paths. Use selection.sources for original references in final items and pendingProducts. Null means no unique source. Test abbreviated names, shared packs, later changes by room, and app setup versus new purchases. From v48, compare short product names, equipment ratings and retained devices against the final purchases and work. From v47, check recorder labor separately from bundled drives, delivery-only instructions, shared packs and exact models in pendingProducts. From v46, check catalog selling units and the final device order. For a missed shopping list, return items only with a citation from ordered, without a request index. Test separate rack switches, power and uplinks at each location, including retained devices. Verify an explicit wiring-only order separately from a phased full installation. Whole timestamped turns repeated verbatim in the recorder notes can point back to the matching transcript. Confirm distinct wording and later revisions remain in the notes. Rehearsal reviewRanges point to possible recaps and never authorize items. Test an agreed display with an uncertain tier separately from an optional TV or canceled purchase. Check report.designReview for capacity issues and corrections on the final design. Check report.laborMinutes for installation and programming. Shared Araknis Wi-Fi setup is included once in programming. New devices carry their own time without a controller surcharge. Check confirmed routes against seller evidence and named rooms. Tested existing wire and proven grouped runs should not repeat settled wiring questions. Verify deviceLabor unit minutes, extra programming, new cable counts and hard surfaces such as stucco or plaster and lath. Compare report.version, laborTasks, completeness, lines and review across readings. Check private report.timeChecks, including sequential staffing blocks, against installer statements. staffingEstimate reports assigned people and estimated person-hours only when duration was not agreed. laborEvidence accepts numbered references only, never prices or hour values. Verify one agreed total on existing equipment, separate sealed stock and priced work, and pending model checks. Check report.crew, split visits, customer-owned installations and included time. Check proposal.lines for optional and selected flags. Exclude unselected options from base hours, fees and payments. Distinguish one-time laborBasis total on cable from units of stock. Compare the approved rooms, models, quantities, owner equipment, moves, setup, site tasks and accessories. Check each confirmed source and its cable separately. Check routes[].accessDetail and the labor basis for confirmed open joists or crawl space access. Compare reused runs and delegated wiring against new pulls, and bulk stock against cut lengths. Verify hands-on phone training, site access, camera alerts and other commitments in the scope and labor. Distinguish the streaming player from its holder. Reconcile retained video inputs, connection tests and any supervised practice against existing labor. A shorter review does not clear technical holds. No CRM lookup, live records, notifications, catalog edits, provider enrollment, or retained test data. Use proposals_sandbox_estimate for a saved consultation. ' + estimateReviewChecks,
  input,
  async handler({ transcript, recorderSummary, readings = [] }, { db }) {
    const reason = quoteWithdrawalReason(transcript);
    if (reason) return { synthetic: true, paidRunStarted: false, saved: false, status: 'withdrawn', reason };
    let index = 0;
    let requested: string | undefined;
    const missing = new Error('Awaiting a reading');
    const parsed = readings.map(value => {
      try { return JSON.parse(value) as unknown; }
      catch { throw badRequest('Provide one valid JSON object per reading.'); }
    });
    const info = { synthetic: true, paidRunStarted: false, saved: false, taxJurisdiction: 'unconfirmed' };
    try {
      const { report, content, plan } = await db.transaction(tx => estimate(tx, {
        id: randomUUID(), apiKey: '', transcript, recorderSummary, blind: true,
        recordedAt: null, match: { customerId: null, name: null, site: '', reason: 'Synthetic rehearsal' },
        excludeQuoteId: null, deadline: Date.now() + 150_000,
        fetch: async () => { throw new Error('Paid requests are disabled in rehearsals.'); },
        rehearsal: request => {
          if (index < parsed.length) return parsed[index++];
          requested ??= request;
          throw missing;
        },
      }), { isolationLevel: 'repeatable read', accessMode: 'read only' });
      // Corrections are optional in normal drafting. Surface their actual
      // prompt here even if a failed correction leaves a partial report.
      if (requested) return { ...info, status: 'reading_required', pass: index + 1, request: JSON.parse(requested) };
      if (index !== parsed.length) throw badRequest('Only provide requested readings for this transcript.');
      if (report.revisions?.some(r => r.notes.some(n => n.includes('Invalid synthetic response'))))
        throw badRequest('The correction does not match its requested schema.');
      return {
        ...info, status: 'review', passes: index, report,
        review: plan.openQuestions, routes: plan.prewire ?? [],
        proposal: {
          schedule: allocatePayments(report.totalCents, content.paymentSchedule),
          plans: content.supportPlans,
          lines: content.lines.map(({ name, sku, manufacturer, model, kind, quantity, priceCents, laborHours, deviceLabor, laborType,
            location, system, taxable, imageUrl, ruleKey, description, feePercent, clientSupplied, laborBasis, optional, selected }) => ({
            name, sku, manufacturer, model, kind, quantity, priceCents, laborHours,
            ...(deviceLabor && { deviceLabor }), ...(laborType === 'Programming' && { laborType }),
            location, system, taxable, imageUrl, ruleKey, description, feePercent, clientSupplied, ...(laborBasis && { laborBasis }), ...(optional && { optional, selected }),
          })),
        },
      };
    } catch (error) {
      if (error === missing && requested)
        return { ...info, status: 'reading_required', pass: index + 1, request: JSON.parse(requested) };
      if (error instanceof HttpError) throw error;
      if (error instanceof OpenAIDraftError) throw badRequest(error.message);
      throw badRequest('Rehearsal could not complete. Verify the synthetic material and current catalog.');
    }
  },
});
