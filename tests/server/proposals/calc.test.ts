import { describe, expect, it } from 'vitest';
import { allocatePayments, calculateQuote, validatePaymentSchedule, validateQuoteContent } from '@shared/proposals/calc';
import { buildCustomerDocument, canonicalJson } from '@shared/proposals/document';
import { extendCents, laborHundredths, mulDivRound, parseUsdToCents, percentToBps } from '@shared/proposals/money';
import { isSafeImageUrl, quoteContentSchema, quoteLineSchema, type QuoteContent, type QuoteLine } from '@shared/proposals/schemas';
import { isValidDateOnly, addDays, formatDateOnly } from '@shared/proposals/dates';

const line = (over: Partial<QuoteLine> & { id: string }): QuoteLine =>
  quoteLineSchema.parse({ name: 'Item', quantity: 1, ...over });

function content(over: Partial<QuoteContent> = {}): QuoteContent {
  return quoteContentSchema.parse({
    title: 'TEST',
    paymentSchedule: [
      { id: 'deposit', label: 'Deposit', basisPoints: 5000 },
      { id: 'installation', label: 'Installation', basisPoints: 4000 },
      { id: 'final', label: 'Final', basisPoints: 1000 },
    ],
    ...over,
  });
}

describe('integer money helpers', () => {
  it('rounds 1.25 × 999 cents to 1,249 cents', () => {
    expect(extendCents(1.25, 999)).toBe(1249);
  });
  it('rounds half up exactly where floats would drift', () => {
    expect(extendCents(1.005, 100)).toBe(101); // float: 1.005*100 = 100.49999…
    expect(mulDivRound(1, 1, 2)).toBe(1);
    expect(mulDivRound(-1, 1, 2)).toBe(0);
    expect(extendCents(10_000, 100_000_000)).toBe(1_000_000_000_000);
  });
  it('computes rounded hundredths of an hour', () => {
    expect(laborHundredths(3, 0.333)).toBe(100); // 0.999 h → 1.00 h
    expect(laborHundredths(0.5, 1.25)).toBe(63); // 0.625 h → 0.63 h
  });
  it('parses USD and percents', () => {
    expect(parseUsdToCents('$1,234.50')).toBe(123_450);
    expect(parseUsdToCents('')).toBeNull();
    expect(() => parseUsdToCents('-5')).toThrow();
    expect(parseUsdToCents('-5', { allowNegative: true })).toBe(-500);
    expect(() => parseUsdToCents('1.234')).toThrow();
    expect(() => parseUsdToCents('12abc')).toThrow();
    expect(percentToBps('8.25')).toBe(825);
    expect(() => percentToBps('8.125')).toThrow();
  });
  it('validates date-only values without timezone shifts', () => {
    expect(isValidDateOnly('2026-02-29')).toBe(false);
    expect(isValidDateOnly('2028-02-29')).toBe(true);
    expect(isValidDateOnly('2026-13-01')).toBe(false);
    expect(addDays('2026-11-18', 30)).toBe('2026-12-18');
    expect(formatDateOnly('2026-01-01')).toBe('Jan 1, 2026');
  });
  it('allows only HTTPS or same-origin asset image URLs', () => {
    expect(isSafeImageUrl('https://example.com/a.png')).toBe(true);
    expect(isSafeImageUrl('/api/assets/as_abc123')).toBe(true);
    expect(isSafeImageUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeImageUrl('data:image/png;base64,AAAA')).toBe(false);
    expect(isSafeImageUrl('//evil.example/x.png')).toBe(false);
    expect(isSafeImageUrl('http://example.com/a.png')).toBe(false);
    expect(isSafeImageUrl('https://user:pw@example.com/a.png')).toBe(false);
    expect(isSafeImageUrl('/api/assets/../secrets')).toBe(false);
  });
});

describe('calculateQuote', () => {
  it('groups attached labor by effective sell/cost rate and handles standalone labor', () => {
    const c = content({
      laborRateCents: 12_500,
      laborCostCents: 6_500,
      lines: [
        line({ id: 'a', quantity: 2, priceCents: 50_000, costCents: 30_000, laborHours: 1.5 }), // 3.00 h @ default
        line({ id: 'b', quantity: 1, priceCents: 20_000, costCents: 10_000, laborHours: 0.333 }), // 0.33 h @ default
        line({ id: 'c', quantity: 1, priceCents: 10_000, costCents: 5_000, laborHours: 2, laborRateCents: 15_000, laborCostCents: 8_000 }), // 2.00 h @ override
        line({ id: 'd', kind: 'labor', quantity: 4, priceCents: 9_500, costCents: 5_000, taxable: false }), // standalone 4 h
      ],
    });
    const t = calculateQuote(c);
    expect(t.equipmentCents).toBe(130_000);
    // default group: 333 hundredths × $125 = 41,625; override group 200 × $150 = 30,000
    expect(t.attachedLaborCents).toBe(41_625 + 30_000);
    expect(t.standaloneLaborCents).toBe(38_000);
    expect(t.laborCents).toBe(41_625 + 30_000 + 38_000);
    expect(t.laborHundredths).toBe(300 + 33 + 200 + 400);
    // cost = lines (60,000 + 10,000 + 5,000 + 20,000) + attached labor cost (333×65=21,645 + 200×80=16,000)
    expect(t.costCents).toBe(95_000 + 21_645 + 16_000);
    expect(t.subtotalCents).toBe(t.equipmentCents + t.laborCents);
    expect(t.totalCents).toBe(t.netCents + t.taxCents);
  });

  it('excludes unselected optional lines from every total', () => {
    const c = content({
      lines: [
        line({ id: 'a', quantity: 1, priceCents: 10_000, costCents: 5_000, laborHours: 1 }),
        line({ id: 'opt', quantity: 1, priceCents: 99_900, costCents: 50_000, laborHours: 5, optional: true, selected: false }),
      ],
    });
    const t = calculateQuote(c);
    expect(t.equipmentCents).toBe(10_000);
    expect(t.laborHundredths).toBe(100);
    expect(t.costCents).toBe(5_000 + 6_500);
    expect(t.includedLineCount).toBe(1);
    expect(t.lines.opt.included).toBe(false);
  });

  it('applies discount proportionally, taxable adjustments at the equipment rate, separate labor tax', () => {
    const c = content({
      discountBps: 1_000,
      taxBps: 825,
      laborTaxBps: 500,
      adjustments: [
        { id: 'adj1', label: 'Trip charge', amountCents: 5_000, taxable: true },
        { id: 'adj2', label: 'Loyalty credit', amountCents: -2_000, taxable: false },
      ],
      lines: [
        line({ id: 'a', quantity: 1, priceCents: 100_000, laborHours: 2 }), // taxable equipment + taxable labor 2h
        line({ id: 'b', quantity: 1, priceCents: 40_000, laborHours: 0, taxable: false }),
      ],
    });
    const t = calculateQuote(c);
    expect(t.subtotalCents).toBe(140_000 + 25_000);
    expect(t.discountCents).toBe(16_500);
    expect(t.adjustmentCents).toBe(3_000);
    expect(t.netCents).toBe(165_000 - 16_500 + 3_000);
    expect(t.equipmentTaxBaseCents).toBe(90_000 + 5_000);
    expect(t.equipmentTaxCents).toBe(Math.round((95_000 * 825) / 10_000));
    expect(t.laborTaxBaseCents).toBe(22_500);
    expect(t.laborTaxCents).toBe(1_125);
    expect(t.totalCents).toBe(t.netCents + t.equipmentTaxCents + t.laborTaxCents);
  });

  it('handles zero and 100% discount without NaN', () => {
    expect(calculateQuote(content()).marginPercent).toBe(0);
    const t = calculateQuote(content({ discountBps: 10_000, taxBps: 800, lines: [line({ id: 'a', priceCents: 10_000 })] }));
    expect(t.netCents).toBe(0);
    expect(t.taxCents).toBe(0);
    expect(t.marginPercent).toBe(0);
    expect(Number.isFinite(t.marginPercent)).toBe(true);
  });

  it('counts allowances as equipment once with an informational subtotal', () => {
    const t = calculateQuote(content({ lines: [line({ id: 'a', kind: 'allowance', priceCents: 50_000 }), line({ id: 'b', priceCents: 10_000 })] }));
    expect(t.equipmentCents).toBe(60_000);
    expect(t.allowanceCents).toBe(50_000);
    expect(t.subtotalCents).toBe(60_000);
  });

  it('computes profit and margin', () => {
    const t = calculateQuote(content({ lines: [line({ id: 'a', priceCents: 10_000, costCents: 6_000 })] }));
    expect(t.profitCents).toBe(4_000);
    expect(t.marginPercent).toBeCloseTo(40);
  });
});

describe('content validation', () => {
  it('rejects exclusive option group conflicts and duplicate IDs', () => {
    const c = content({
      lines: [
        line({ id: 'x', optional: true, selected: true, optionGroup: 'TV size' }),
        line({ id: 'y', optional: true, selected: true, optionGroup: 'TV size' }),
      ],
    });
    expect(validateQuoteContent(c).issues.some((i) => i.message.includes('TV size'))).toBe(true);
    const dup = content({ lines: [line({ id: 'x' }), line({ id: 'x' })] });
    expect(validateQuoteContent(dup).issues.some((i) => i.message.includes('Duplicate line'))).toBe(true);
  });
  it('rejects negative net and invalid bounds', () => {
    const c = content({ adjustments: [{ id: 'a', label: 'Credit', amountCents: -1, taxable: false }] });
    expect(validateQuoteContent(c).issues.length).toBeGreaterThan(0);
    expect(() => quoteContentSchema.parse({ ...content(), lines: [{ id: 'q', name: 'x', quantity: -1 }] })).toThrow();
    expect(() => quoteContentSchema.parse({ ...content(), lines: [{ id: 'q', name: 'x', quantity: 1, laborHours: 1001 }] })).toThrow();
    expect(() => quoteContentSchema.parse({ ...content(), discountBps: 10_001 })).toThrow();
    expect(() => quoteContentSchema.parse({ ...content(), taxBps: 3_001 })).toThrow();
  });
});

describe('payment allocation', () => {
  it('allocates 50/40/10 and gives the remainder to the last milestone', () => {
    const s = allocatePayments(100_001, content().paymentSchedule);
    expect(s.map((m) => m.amountCents)).toEqual([50_001, 40_000, 10_000]);
    expect(s.reduce((a, m) => a + m.amountCents, 0)).toBe(100_001);
  });
  it('supports custom 20/80 and awkward cents', () => {
    const sched = [
      { id: 'a', label: 'A', basisPoints: 3333, due: '' },
      { id: 'b', label: 'B', basisPoints: 3333, due: '' },
      { id: 'c', label: 'C', basisPoints: 3334, due: '' },
    ];
    const s = allocatePayments(1_00, sched);
    expect(s.reduce((a, m) => a + m.amountCents, 0)).toBe(100);
    const t = allocatePayments(7_777_777, [
      { id: 'dep', label: 'Deposit', basisPoints: 2000, due: '' },
      { id: 'bal', label: 'Balance', basisPoints: 8000, due: '' },
    ]);
    expect(t.map((m) => m.amountCents)).toEqual([1_555_555, 6_222_222]);
  });
  it('blocks non-100% totals, legacy install/installation collisions, and reserved demo', () => {
    expect(validatePaymentSchedule([{ id: 'a', label: 'A', basisPoints: 9_000, due: '' }]).length).toBe(1);
    expect(
      validatePaymentSchedule([
        { id: 'install', label: 'Install', basisPoints: 5_000, due: '' },
        { id: 'installation', label: 'Installation', basisPoints: 5_000, due: '' },
      ]).some((i) => i.message.includes('duplicates')),
    ).toBe(true);
    expect(validatePaymentSchedule([{ id: 'demo', label: 'Demo', basisPoints: 10_000, due: '' }]).length).toBe(1);
  });
});

describe('customer document', () => {
  it('never includes costs, product IDs, line IDs or margins', () => {
    const c = content({ lines: [line({ id: 'secret-line-id', productId: 'pr_secretproduct', priceCents: 10_000, costCents: 7_777 })] });
    const doc = buildCustomerDocument({
      content: c,
      number: 'Q-1001',
      version: 1,
      expiresOn: '2026-12-18',
      projectName: 'TEST',
      company: { name: 'Co', email: '', phone: '', address: '', logoUrl: '', accentColor: '', tagline: '', website: '' },
      client: { name: 'Client', contact: '', email: '', phone: '', address: '' },
    });
    const json = canonicalJson(doc);
    expect(json).not.toContain('7777');
    expect(json).not.toContain('pr_secretproduct');
    expect(json).not.toContain('secret-line-id');
    expect(json).not.toMatch(/cost|margin|profit|tenant/i);
  });
  it('omits per-item prices and hours when presentation hides them', () => {
    const c = content({ presentation: { groupBy: 'system', showItemPrices: false, showLaborHours: false }, lines: [line({ id: 'a', priceCents: 10_000, laborHours: 1, system: 'Audio' })] });
    const doc = buildCustomerDocument({
      content: c,
      number: 'Q-1',
      version: 1,
      expiresOn: '2026-12-18',
      projectName: 'P',
      company: { name: 'Co', email: '', phone: '', address: '', logoUrl: '', accentColor: '', tagline: '', website: '' },
      client: { name: 'C', contact: '', email: '', phone: '', address: '' },
    });
    expect(doc.groups[0].label).toBe('Audio');
    expect(doc.groups[0].items[0].unitPriceCents).toBeUndefined();
    expect(doc.laborHours).toBeUndefined();
    expect(doc.totals.totalCents).toBe(10_000 + 12_500);
  });
});
