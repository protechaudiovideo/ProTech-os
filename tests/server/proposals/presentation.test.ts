import { describe, it, expect } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import { calculateQuote } from '@shared/proposals/calc';
import { choicesView, priceChoices } from '@shared/proposals/client-choices';
import { buildCustomerDocument, investmentSummary, systemRows } from '@shared/proposals/document';
import { PROTECH_PRESENTATION } from '@shared/proposals/presentation';
import { quoteContentSchema, type Presentation, type QuoteContent } from '@shared/proposals/schemas';

function quote(opts: Partial<Presentation> = {}) {
  return quoteContentSchema.parse({
    title: 'Two rooms', presentation: { ...PROTECH_PRESENTATION, ...opts },
    discountBps: 1000, taxBps: 625,
    lines: [
      { id: 'a', name: 'Speaker', system: 'Audio', location: 'Den', quantity: 2, priceCents: 401,
        manufacturer: 'Brand', model: 'S1', description: 'In ceiling', imageUrl: 'https://example.org/s.jpg' },
      { id: 'b', name: 'Display', system: 'Video', location: 'Den', quantity: 1, priceCents: 1001 },
      { id: 'c', name: 'Speaker', system: 'Audio', location: 'Kitchen', quantity: 1, priceCents: 301 },
      { id: 'd', name: 'Cable', system: 'Audio', location: 'Den', quantity: 1, priceCents: 0 },
      { id: 'e', name: 'Sub', system: 'Audio', location: 'Den', optional: true, selected: false, quantity: 1.25, priceCents: 999, model: 'Sub6' },
      { id: 'f', name: 'Labor', kind: 'labor', quantity: 1, priceCents: 5000 },
      { id: 'g', name: 'Mount', kind: 'allowance', location: 'Kitchen', quantity: 1, priceCents: 510 },
    ],
    paymentSchedule: [{ id: 'full', label: 'Full', basisPoints: 10000 }],
  });
}
function doc(content: QuoteContent) {
  return buildCustomerDocument({
    content, number: 'Q-1001', version: 1, expiresOn: '2027-02-28', projectName: 'Two rooms',
    company: { name: 'Co', email: '', phone: '', address: '', logoUrl: '', accentColor: '', tagline: '', website: '' },
    client: { name: 'Client', contact: '', email: '', phone: '', address: '' },
  });
}

describe('Proposal presentation', () => {
  it('counts included equipment once by room and system and never supplies raw prices for hidden equipment', () => {
    const c = quote();
    Object.assign(c.presentation, { otherPrivateField: 'must not survive' });
    const d = doc(c);
    expect(d.presentation).not.toHaveProperty('otherPrivateField');
    expect(d.groups.map(g => [g.label, g.subtotalCents])).toEqual([['Den', 1803], ['Kitchen', 301]]);
    expect(systemRows(d.groups[0],true).map(g => [g.label, g.amount, g.items.length])).toEqual([['Audio',802,2],['Video',1001,1]]);
    expect(systemRows(d.groups[1],true)[0].amount).toBe(301);
    expect(d.groups[0].items[0].quantity).toBe(2);
    expect(JSON.stringify(d.groups)).not.toMatch(/unitPriceCents|extendedCents|costCents|laborHours/);
    expect(d.options[0].extendedCents).toBe(1249);
    expect(investmentSummary(d).map(r=>r.amountCents)).toEqual([2104,5000,510]);
    expect(d.totals.discountCents).toBe(761);
    expect(d.totals.discountBps).toBeUndefined();
  });
  it('recalculates nested groups after upgrades and preserves the initial proposal', () => {
    const c = quote();
    const selections = choicesView(c);
    expect(selections.options[0].priceCents).toBe(1249);
    const withSub = priceChoices(c, { ...selections.current, options: ['o4'] }, DEFAULT_BUSINESS_RULES);
    expect(withSub.groups?.[0].subtotalCents).toBe(3052);
    expect(withSub.groups?.[0].systemTotals?.[0].subtotalCents).toBe(2051);
    expect(withSub.paymentSchedule[0].amountCents).toBe(withSub.totals.totalCents);
    expect(withSub.groups?.[0].items[0].extendedCents).toBeUndefined();
    expect(doc(c).groups[0].subtotalCents).toBe(1803);
  });
  it('honors independent switches even after selecting a hidden option', () => {
    const c = quote({ showItemPrices: true, showExtendedPrices:false, showOptionalPrices:false, showModelNumbers:false,
      showImages:false, showDescriptions:false, showSystemTotals:false, showGroupTotals:false, separateLabor:false });
    const d = doc(c);
    expect(d.groups[0].items[0]).toMatchObject({ imageUrl:'', model:'', description:'', unitPriceCents:401 });
    expect(d.groups[0].items[0].extendedCents).toBeUndefined();
    expect(d.groups[0].systemTotals).toBeUndefined();
    expect(d.groups[0].subtotalCents).toBeUndefined();
    expect(choicesView(c).options[0]).toMatchObject({ priceCents:null, model:'' });
    const withSub = priceChoices(c, { options: ['o4'], plan:null }, DEFAULT_BUSINESS_RULES);
    expect(JSON.stringify(withSub.groups?.[0].items.find(i=>i.optional))).not.toMatch(/unitPriceCents|extendedCents/);
    expect(investmentSummary(d).map(r=>r.amountCents)).toEqual([7104,510]);
    const ext = doc(quote({showItemPrices:true,showUnitPrices:false})).groups[0].items;
    expect(ext[0].unitPriceCents).toBeUndefined();
    expect(ext[0].extendedCents).toBe(802);
    expect(ext[2].extendedCents).toBe(0);
  });
  it('keeps taxes, payment schedule and final totals unchanged when hiding the discount', () => {
    const c = quote({showDiscount:false});
    const d = doc(c);
    const t = calculateQuote(c);
    expect(d.totals).not.toHaveProperty('discountBps');
    expect(d.totals).not.toHaveProperty('discountCents');
    expect(investmentSummary(d).map(r => r.amountCents)).toEqual([t.netCents, null]);
    expect(d.totals.totalCents).toBe(t.totalCents);
    expect(d.paymentSchedule).toEqual(doc(quote()).paymentSchedule);
    expect(doc(quote({discountAsPercent:true})).totals.discountBps).toBe(1000);
  });
  it('keeps historical three-field presentations flat with the original allowance and pricing shape', () => {
    const c = quote();
    c.presentation = {groupBy:'location',showItemPrices:true,showLaborHours:true};
    const d = doc(c);
    expect(d.presentation).toEqual(c.presentation);
    expect(d.groups[1].subtotalCents).toBe(811);
    expect(d).not.toHaveProperty('allowances');
    expect(d.groups[1]).not.toHaveProperty('systemTotals');
    expect(d.options[0]).toMatchObject({unitPriceCents:999,extendedCents:1249});
    expect(d.totals.discountBps).toBe(1000);
  });
});
