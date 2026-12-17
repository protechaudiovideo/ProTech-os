import { describe, expect, it } from 'vitest';
import { buildRunLines, PAYMENT_MAX_AGE_MS, paymentPlanMismatch, suggestedCardLast4, summarizePaymentRun } from './plan';
import type { SiteData, SiteId } from './types';

const cutoff = '2027-01-15';
function site(id: SiteId, due: number, credit = 0) {
  const data: SiteData = {
    balanceDueCents: due, creditLimitCents: null, availableCreditCents: null, paymentMethods: [],
    invoices: [{ invoiceNumber: '42', dueDate: cutoff, balanceCents: due, issueDate: null, amountCents: due, reference: null }],
    creditMemos: credit ? [{ memoNumber: 'CM', originalCents: credit, remainingCents: credit }] : [],
  };
  return { id, data, status: 'ok' as const, fetchedAt: new Date().toISOString() };
}

describe('Monthly vendor payments', () => {
  it('uses the net per vendor and leaves surplus credit with its issuer', () => {
    const run = buildRunLines([site('origin', 100, 900_000), site('snapav', 600_000), site('snapone', 1_000_000)], cutoff);
    expect(run).toMatchObject({ creditsCents: 100, invoicesCents: 600_100, totalCents: 600_000, warnings: [] });
    expect(summarizePaymentRun(run.lines, run.warnings)).toMatchObject([
      { siteId: 'snapav', invoiceNumbers: ['42'], totalCents: 600_000, suggestedCard: '0003', held: false },
      { siteId: 'origin', invoiceNumbers: ['42'], totalCents: 0, suggestedCard: null, held: false },
    ]);
    expect(run.lines.every((line) => line.siteId !== 'snapone')).toBe(true);
  });

  it('suggests cards only for valid positive charges and uses the post-credit $5,000 boundary', () => {
    expect([0, -1, NaN, 0.5, 499_999, 500_000, 500_001].map(suggestedCardLast4)).toEqual([null, null, null, null, '4640', '0003', '0003']);
    const run = buildRunLines([site('origin', 500_000, 1), site('snapav', 500_000)], cutoff);
    expect(summarizePaymentRun(run.lines).map((v) => v.suggestedCard)).toEqual(['0003', '4640']);
  });

  it('holds the entire run only above the combined $25,000 limit', () => {
    const atLimit = buildRunLines([site('origin', 1_200_000), site('snapav', 1_300_000)], cutoff);
    expect(atLimit.lines.every((line) => !line.held)).toBe(true);
    const above = buildRunLines([site('origin', 1_200_001), site('snapav', 1_300_000)], cutoff);
    expect(above.overStop).toBe(true);
    expect(above.lines.every((line) => line.held)).toBe(true);
    expect(paymentPlanMismatch(above.lines, site('origin', 1_200_001), cutoff)).toMatch(/hold/);
  });

  it('holds a failed, stale, incomplete, busy or payment-blocked vendor independently', () => {
    const good = site('snapav', 200);
    const normal = site('origin', 100);
    const incomplete = site('origin', 200);
    incomplete.data.invoices.push({ ...incomplete.data.invoices[0], invoiceNumber: '99', dueDate: null });
    const duplicate = site('origin', 200);
    duplicate.data.invoices.push({ ...duplicate.data.invoices[0] });
    const missing = site('origin', 100);
    missing.data.invoices = [];
    for (const other of [
      { ...normal, status: 'error' as const }, { ...normal, fetchedAt: null }, { ...normal, data: null },
      { ...normal, fetchedAt: new Date(Date.now() - PAYMENT_MAX_AGE_MS - 1).toISOString() },
      { ...normal, paying: true }, { ...normal, running: true }, { ...normal, queued: true },
      { ...normal, payBlocked: ['42'] }, incomplete, duplicate, missing,
    ]) {
      const built = buildRunLines([good, other], cutoff);
      expect(built.warnings.length).toBeGreaterThan(0);
      expect(summarizePaymentRun(built.lines, built.warnings)).toMatchObject([
        { siteId: 'snapav', held: false }, { siteId: 'origin', held: true, suggestedCard: null },
      ]);
      expect(paymentPlanMismatch(built.lines, good, cutoff)).toBeNull();
      expect(paymentPlanMismatch(built.lines, other, cutoff)).toBeTruthy();
    }
  });

  it('requires a reconciled balance even if the vendor omits credits', () => {
    const snap = site('snapav', 700_000);
    snap.data.balanceDueCents = 499_000;
    const origin = site('origin', 700_000, 201_000);
    origin.data.balanceDueCents = 499_000;
    const run = buildRunLines([snap, origin], cutoff);
    expect(run.warnings).toEqual([expect.stringContaining('Snap AV:')]);
    expect(summarizePaymentRun(run.lines, run.warnings)).toMatchObject([
      { siteId: 'snapav', held: true, suggestedCard: null },
      { siteId: 'origin', held: false, suggestedCard: '4640' },
    ]);
  });

  it('rechecks each invoice and credit, even when the proposed net stays the same', () => {
    const original = site('origin', 400, 100);
    const { lines } = buildRunLines([original], cutoff);
    expect(paymentPlanMismatch(lines, original, cutoff)).toBeNull();
    expect(paymentPlanMismatch(lines, site('origin', 500, 200), cutoff)).toMatch(/changed/);
    const replaced = site('origin', 400, 100);
    replaced.data.invoices[0].invoiceNumber = '43';
    expect(paymentPlanMismatch(lines, replaced, cutoff)).toMatch(/changed/);
    expect(paymentPlanMismatch(lines, { ...original, payBlocked: ['42'] }, cutoff)).toMatch(/previous payment/);
    expect(paymentPlanMismatch(lines, { ...original, status: 'error' }, cutoff)).toMatch(/did not succeed/);
  });
});
