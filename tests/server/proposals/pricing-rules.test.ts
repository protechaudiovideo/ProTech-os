import { describe, expect, it } from 'vitest';
import { DEFAULT_BUSINESS_RULES as rules } from '@shared/business-rules';
import { applyPricingRules, checkPricingRules, productLinePrice, unifiPrice } from '@shared/proposals/pricing-rules';
import { quoteContentSchema, type QuoteContent, type QuoteLine } from '@shared/proposals/schemas';

function quote(values: Partial<QuoteLine>): QuoteContent {
  return quoteContentSchema.parse({
    title: 'Network',
    paymentSchedule: [{ id: 'all', label: 'All', basisPoints: 10_000, due: 'On acceptance' }],
    lines: [{
      id: 'switch', name: 'Switch', manufacturer: 'Ubiquiti', quantity: 2,
      costCents: 30_000, msrpCents: 37_900, priceCents: 53_060, ruleKey: 'unifi_markup', ...values,
    }],
  });
}

const apply = (q: QuoteContent) => applyPricingRules(q, rules, { newId: (prefix) => prefix }).content;
const issues = (q: QuoteContent) => checkPricingRules(q, rules, { today: '2026-12-15', expiresOn: '2027-01-30' })
  .filter((i) => i.key.startsWith('unifi'));

describe('UniFi unit cost pricing', () => {
  it.each([
    { markupBps: undefined, expected: 42_000 },
    { markupBps: 0, expected: 30_000 },
    { markupBps: 1_250, expected: 33_750 },
  ])('uses cost on every apply, including markup override $markupBps', ({ markupBps, expected }) => {
    const original = quote({ markupBps });
    expect(issues(original)).toHaveLength(1);
    const once = apply(original);
    const twice = apply(once);
    for (const result of [once, twice]) {
      expect(result.lines.find((l) => l.id === 'switch')).toMatchObject({
        priceCents: expected, costCents: 30_000, msrpCents: 37_900, ruleKey: 'unifi_markup',
      });
      expect(issues(result)).toHaveLength(0);
    }
    expect(original.lines[0]!.priceCents).toBe(53_060);
  });

  it.each([30_661, 19_999, 0])('preserves a manually set price of %i cents', (priceCents) => {
    const input = quote({ costCents: 21_900, priceCents, priceOverride: true });
    expect(apply(input).lines[0]).toEqual(input.lines[0]);
    expect(issues(input)).toHaveLength(0);
  });

  it('leaves unknown-cost equipment unchanged and warns instead of marking up sell price or MSRP', () => {
    for (const cost of [null, undefined, 0, 1]) expect(unifiPrice(cost, 40)).toBeNull();
    const input = quote({ costCents: 0, ruleKey: '' });
    const result = apply(input);
    expect(result.lines[0]).toEqual(input.lines[0]);
    expect(issues(result)).toMatchObject([{ key: 'unifi_cost', blocking: false }]);
  });

  it.each(['UniFi Protect', 'UniFi Network Controller'])('keeps third-party %s drivers at their own price', (name) => {
    const driver = quote({ manufacturer: 'Cindev', name, ruleKey: '' });
    const line = driver.lines[0]!;
    expect(productLinePrice(line)).toBe(line.priceCents);
    expect(apply(driver).lines[0]).toEqual(line);
    expect(issues(driver)).toHaveLength(0);
    expect(productLinePrice({ ...line, manufacturer: '  ' })).toBe(42_000);
  });

  it('rounds the configured markup in cents and leaves unrelated equipment alone', () => {
    expect(unifiPrice(15_002, 25)).toBe(18_753);
    const input = quote({ manufacturer: 'Other', ruleKey: '' });
    expect(apply(input).lines[0]).toEqual(input.lines[0]);
    expect(issues(input)).toHaveLength(0);
  });
});

describe('Signed service terms',()=>{
  it('keeps verified terms on reprice, leaves defaults blank and blocks a partial policy',()=>{
    const q=apply(quote({}));
    const plan=q.supportPlans[0]!;
    expect(plan.policy).toBeUndefined();
    const failures=()=>checkPricingRules(q,rules,{today:'2026-12-15',expiresOn:'2027-01-30'})
      .filter(issue=>issue.key==='service_plan'&&issue.blocking);
    plan.policy={noticeDays:0};
    expect(failures()).toHaveLength(1);
    plan.policy={noticeDays:0,cancellation:'Request cancellation by email.',hours:'Weekday afternoons',reviewsPerYear:0};
    expect(failures()).toHaveLength(0);
    expect(apply(q).supportPlans[0]?.policy).toEqual(plan.policy);
    expect(()=>quoteContentSchema.parse({...q,supportPlans:[{...plan,policy:{noticeDays:-1}}]})).toThrow();
  });
});
