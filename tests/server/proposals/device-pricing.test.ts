import { describe, expect, it } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import { allocatePayments, calculateQuote, usesDeviceLabor, validateQuoteContent } from '@shared/proposals/calc';
import { catalogLabor, deviceHours, summarizeCrew } from '@shared/proposals/crew-plan';
import { applyPricingRules } from '@shared/proposals/pricing-rules';
import { quoteContentSchema, quoteLineSchema, type QuoteLine } from '@shared/proposals/schemas';

function part(installMinutes: number, programmingMinutes: number, patch: Partial<QuoteLine> = {}) {
  const deviceLabor = { installMinutes, programmingMinutes };
  return quoteLineSchema.parse({
    id: 'part', name: 'Controller', quantity: 1, laborHours: deviceHours(deviceLabor), deviceLabor, ...patch,
  });
}

const content = (...lines: QuoteLine[]) => quoteContentSchema.parse({
  title: 'System', laborRateCents: 29500, laborCostCents: 9000, lines,
  paymentSchedule: [{ id: 'deposit', label: 'Deposit', basisPoints: 5000 }, { id: 'balance', label: 'Balance', basisPoints: 5000 }],
});

describe('device labor in minutes', () => {
  it('uses the selected installation rate and $150 programming without rounding hours before pricing', () => {
    const item = part(30, 240, { priceCents: 50000, costCents: 20000 });
    const c = content(item);
    expect(calculateQuote(c)).toMatchObject({
      hours: 4.5, attachedLaborCents: 74750, subtotalCents: 124750, costCents: 60500,
      lines: { part: { installMinutes: 30, programmingMinutes: 240, laborCents: 74750 } },
    });
    expect(calculateQuote({ ...c, laborRateCents: 25000 }).laborCents).toBe(72500);
    expect(calculateQuote(content(part(0, 10))).laborCents).toBe(2500);
    expect(calculateQuote(content(part(10, 0))).laborCents).toBe(4917);
    expect(calculateQuote(content(part(0, 0))).laborCents).toBe(0);
  });

  it('charges the same grouped amounts for the same work split across rooms or combined', () => {
    const six = content(part(5, 5, { quantity: 6 }));
    const separate = content(...Array.from({ length: 6 }, (_, i) => part(5, 5, { id: 'd' + i })));
    for (const c of [six, separate]) {
      const t = calculateQuote(c);
      expect(t).toMatchObject({ hours: 1, laborCents: 22250, costCents: 9000 });
      expect(summarizeCrew(c, t)).toMatchObject({ deviceHours: 1, quotedHours: 1, otherHours: 0 });
    }
    const partial = calculateQuote(content(part(30, 20, { quantity: 1.25 })));
    expect(partial.lines.part).toMatchObject({ installMinutes: 37.5, programmingMinutes: 25, laborCostCents: 9375 });
    expect(partial.laborCents).toBe(24688);
  });

  it('applies labor tax and discounts to included taxable work only', () => {
    const a = part(30, 30);
    const b = part(0, 60, { id: 'b', taxable: false, laborCostCents: 4500 });
    const opt = part(60, 60, { id: 'opt', optional: true, selected: false });
    const c = { ...content(a, b, opt), laborTaxBps: 1000, discountBps: 1000 };
    const t = calculateQuote(c);
    expect(t).toMatchObject({
      hours: 2, laborCents: 37250, taxableLaborCents: 22250, laborTaxBaseCents: 20025, laborTaxCents: 2003,
      totalCents: 35528, attachedLaborCostCents: 13500,
    });
    expect(t.lines.opt).toMatchObject({ included: false, laborCents: 44500 });
    expect(t.lines.b.laborCostCents).toBe(4500);
    expect(allocatePayments(t.totalCents, c.paymentSchedule).map(m => m.amountCents)).toEqual([17764, 17764]);
  });

  it('combines single-rate legacy and split minutes in one rounding group, excluding reserve', () => {
    const c = {
      ...content(part(1, 10), part(0, 0, { id: 'legacy', laborHours: 0.01, deviceLabor: undefined })),
      laborRateCents: 29537,
      crewPlan: { access: 0.01, integration: 0, returnVisit: 0, instruction: 0, reserve: 3 },
    };
    const t = calculateQuote(c);
    const without = calculateQuote({ ...c, crewPlan: undefined });
    expect(t.laborCents).toBe(Math.round(29537 * (1 / 60 + 0.02)) + 2500);
    expect(summarizeCrew(c, t)).toMatchObject({
      deviceHours: 0.19, quotedHours: 0.2, otherHours: 0, scheduledHours: 3.2, extraCents: t.laborCents - without.laborCents,
    });
  });

  it('uses the lower programming amount when recomputing PM and mobilization without duplicating charges', () => {
    let n = 0;
    const apply = (c: ReturnType<typeof content>) => applyPricingRules(c, DEFAULT_BUSINESS_RULES, {
      crew: 'with_alman', newId: () => 'line' + ++n,
    }).content;
    const once = apply(content(part(30, 30, { priceCents: 10000 })));
    for (const c of [once, apply(once)]) {
      expect(c.lines.find(l => l.ruleKey === 'pm')?.priceCents).toBe(1290);
      expect(c.lines.find(l => l.ruleKey === 'mobilization')?.priceCents).toBe(2893);
      expect(validateQuoteContent(c).totals).toMatchObject({ laborCents: 22250, totalCents: 36433 });
    }
  });

  it('respects explicit overrides, standalone labor, wire and quoted historical amounts', () => {
    const original = part(30, 30);
    const overrides: [Partial<QuoteLine>, number][] = [
      [{ deviceLabor: undefined }, 29500], [{ laborHours: 2 }, 59000], [{ laborHours: 0 }, 0],
      [{ laborRateCents: 21000 }, 21000], [{ laborRateCents: 0 }, 0], [{ kind: 'allowance' }, 29500],
      [{ name: 'Cat6 riser cable 1000 ft', laborBasis: 'total', quantity: 6 }, 29500],
      [{ name: 'Cat6 riser cable 1000 ft', quantity: 2 }, 59000], [{ kind: 'labor', priceCents: 10000 }, 10000],
    ];
    for (const [patch, cents] of overrides) {
      const line = { ...original, ...patch };
      expect(usesDeviceLabor(line)).toBe(false);
      const t = calculateQuote(content(line));
      expect(t.laborCents).toBe(cents);
      expect(t.lines.part).not.toHaveProperty('programmingMinutes');
    }
  });

  it('adds hub programming once, including cross-room endpoints, and respects a fixed split', () => {
    const hub = part(30, 30, { name: 'UniFi Dream Machine', quantity: 2, location: 'Rack' });
    const endpoints = part(30, 0, { id: 'aps', name: 'UniFi access point', quantity: 9, location: 'Loft' });
    const c = content(hub, endpoints);
    const t = calculateQuote(c);
    expect(t.lines.part).toMatchObject({ installMinutes: 60, programmingMinutes: 90, hubMinutes: 30, laborCents: 52000 });
    expect(calculateQuote(content(hub), c.lines).lines.part).toEqual(t.lines.part);
    expect(calculateQuote(content(hub, { ...endpoints, optional: true, selected: false })).lines.part.laborCents).toBe(44500);
    expect(calculateQuote(content({ ...hub, deviceLabor: { ...hub.deviceLabor!, fixed: true } }, endpoints))
      .lines.part.laborCents).toBe(44500);
    expect(calculateQuote(content({ ...hub, deviceLabor: undefined }, endpoints)).lines.part.laborCents).toBe(59000);
  });

  it('persists validated snapshots and excludes invalid minutes, rate injection and bulk defaults', () => {
    const p = part(6000, 6000);
    expect(quoteLineSchema.parse(p)).toEqual(p);
    for (const invalid of [{ installMinutes: 0.51 }, { programmingMinutes: -1 }, { programmingMinutes: 6001 },
      { installMinutes: undefined }, { rateCents: 1 }, { fixed: 2 }]) {
      expect(quoteLineSchema.safeParse({ ...p, deviceLabor: { ...p.deviceLabor, ...invalid } }).success).toBe(false);
    }
    expect(catalogLabor({ name: 'Cat6 riser cable 1000 ft', sku: 'Cat6' }, 2)).toEqual({ laborHours: 0, laborBasis: 'total' });
    expect(catalogLabor({ name: 'Demo', sku: 'demo' }, 0.17)).toMatchObject({
      laborHours: 0.17, deviceLabor: { installMinutes: 10, programmingMinutes: 0 },
    });
  });
});

describe('catalog programming on new selections', () => {
  function add(sku: string, quantity: number, stored: number, manufacturer = 'UniFi') {
    const p = { name: sku, manufacturer, sku };
    return quoteLineSchema.parse({ ...p, id: sku, quantity, ...catalogLabor(p, stored) });
  }
  it('bills the Dream Machine and endpoints at their exact minutes without another allowance', () => {
    const lines = [add('UDM-Pro', 1, 1), add('U7-Pro', 6, .5), add('USL-Entry', 4, .25), add('UVC-G6-Bullet-B', 5, 1)];
    const t = calculateQuote(content(...lines));
    expect(t.lines['UDM-Pro']).toMatchObject({ installMinutes: 15, programmingMinutes: 45 });
    expect(t.lines['U7-Pro'].programmingMinutes).toBe(90);
    expect(t.lines['USL-Entry'].programmingMinutes).toBe(60);
    expect(t.lines['UVC-G6-Bullet-B'].programmingMinutes).toBe(100);
    expect(t.laborCents).toBe(555 * 29500 / 60 + 295 * 15000 / 60);
    // No extra controller billing when adding a current line to a legacy draft.
    const old = part(15, 45, { name: 'UniFi Dream Machine' });
    expect(calculateQuote(content(old, lines[1])).lines.part.programmingMinutes).toBe(45);
  });
  it('sets up Araknis Wi-Fi only once across rooms, and honors selection and manual overrides', () => {
    const a = add('AN-520-AP-I', 1, .5, 'Araknis Networks');
    const b = { ...add('AN-320-AP-I', 5, .5, 'Araknis Networks'), location: 'Upstairs' };
    expect(calculateQuote(content(a)).laborCents).toBe(18500);
    const both = content(a,b);
    expect(calculateQuote(both).laborCents).toBe(92250);
    expect(calculateQuote(content(b), both.lines).laborCents).toBe(73750);
    expect(calculateQuote(content({ ...a, optional: true, selected: false },b)).laborCents).toBe(77500);
    expect(calculateQuote(content({ ...a, deviceLabor: { ...a.deviceLabor!, fixed: true } })).laborCents).toBe(14750);
    expect(calculateQuote(content({ ...a, laborHours: 0 })).laborCents).toBe(0);
  });
});
