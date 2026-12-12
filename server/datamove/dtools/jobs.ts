// The D-Tools move-out worker (D-43): every minute, continue a running move-out for about 50 s. With nothing
// running it does one query and returns. Bots can read the status (read-only).
import { z } from 'zod';
import { registerJob } from '../../platform/jobs';
import { registerTool } from '../../platform/mcp';
import { forbidden } from '../../lib/http';
import { dtools } from '../../integrations/dtools';
import { moveOverview, needsReview, tickWithLease, TICK_BUDGET_MS } from './move';
import { buildImportedQuote, describeReading, QUOTE_READINGS } from './quote-content';
import { quoteDetail } from './shapes';

registerJob({
  name: 'dtools-move',
  schedule: '* * * * *',
  leaseSeconds: 120,
  async run({ db }) {
    return (await tickWithLease(db, { budgetMs: TICK_BUDGET_MS })).message;
  },
});

registerTool({
  name: 'dtools_move_status', module: 'crm', prefix: 'dtools', access: 'read',
  description: 'Status of the D-Tools move-out (D-Tools → ProTech OS): whether D-Tools is cut over, the latest run with counts per kind (read, created, updated, skipped, needs review), and what still needs Ben. Read-only; no prices.',
  input: { reviewLimit: z.number().int().min(0).max(100).default(20) },
  async handler({ reviewLimit }, { db }) {
    const o = await moveOverview(db);
    const run = o.run && { mode: o.run.mode, status: o.run.status, step: o.run.stepLabel, counts: o.run.counts, error: o.run.error, startedAt: o.run.startedAt, finishedAt: o.run.finishedAt };
    return {
      configured: o.configured, cutOver: o.cutover.active, cutAt: o.cutover.cutAt, run, totals: o.totals,
      needsReview: { count: o.review.items.length, customersToPick: o.review.customersToPick, items: o.review.items.slice(0, reviewLimit).map((i) => ({ kind: i.kind, label: i.label, note: i.note })) },
    };
  },
});

// For finding why a D-Tools quote's rebuilt total differs (DTM-026): the quote as D-Tools sends it now (numbers
// only: no descriptions or images) next to ProTech OS's rebuild under each reading. Admins only (it shows costs),
// read-only: one GET per quote to D-Tools, nothing written.
registerTool({
  name: 'dtools_move_quote_check', module: 'crm', prefix: 'dtools', access: 'read',
  description: 'Admins only. For D-Tools quotes the move-out flagged because the rebuilt total differs: D-Tools\' numbers for the quote (price, labor types, discounts, adjustments, taxes, and each line\'s quantity, prices, labor, discount and option flags) next to the ProTech OS rebuild under each reading. Read-only; includes costs.',
  input: {
    limit: z.number().int().min(1).max(20).default(5),
    offset: z.number().int().min(0).default(0),
    dtoolsQuoteIds: z.array(z.string().min(1).max(80)).max(20).optional(),
  },
  async handler({ limit, offset, dtoolsQuoteIds }, { db, principal }) {
    if (!principal.isAdmin) throw forbidden('Only an admin can read D-Tools quote numbers.');
    const flagged = (await needsReview(db, 500)).filter((r) => r.kind === 'quote' && /D-Tools total/.test(r.note ?? ''));
    const pick = dtoolsQuoteIds?.length ? dtoolsQuoteIds.map((id) => flagged.find((f) => f.dtoolsId === id) ?? { dtoolsId: id, label: id, note: null }) : flagged.slice(offset, offset + limit);
    const quotes = [];
    for (const f of pick) {
      const raw = await dtools.quote(f.dtoolsId) as Record<string, unknown>;
      const parsed = quoteDetail.safeParse(raw);
      const items = Array.isArray(raw.items) ? raw.items as Array<Record<string, unknown>> : [];
      const keep = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([k, v]) => !/description|scopeOfWork|termsAndConditions|imageUrl|barcode|^files$|planViews/i.test(k) && (typeof v !== 'string' || v.length <= 120)));
      quotes.push({
        dtoolsId: f.dtoolsId, label: f.label, note: f.note,
        dtools: { ...keep(Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'items'))), items: items.map(keep) },
        rebuilt: parsed.success ? QUOTE_READINGS.map((r) => {
          const t = buildImportedQuote(parsed.data, { opportunityName: '', reading: r }).totals;
          return { reading: describeReading(r), totalCents: t.totalCents, netCents: t.netCents, equipmentCents: t.equipmentCents, laborCents: t.laborCents, hours: t.hours, adjustmentCents: t.adjustmentCents, taxCents: t.totalCents - t.netCents };
        }) : null,
      });
    }
    return { flaggedCount: flagged.length, quotes };
  },
});
