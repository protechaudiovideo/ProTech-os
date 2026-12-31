import { describe, expect, it } from 'vitest';
import { PDFParse } from 'pdf-parse';
import { samplePlan } from '@shared/membership-sample';
import { support } from '@shared/support-contact';
import { membershipReceipt, type MembershipReceipt } from '../../server/service/membership-receipt';

const paid: MembershipReceipt = {
  plan: { ...samplePlan, name: 'Zoë Šimůnek <private@example.com>', property: 'Café Belle' },
  number: 172,
  invoice: 'in_Example172',
  amount: 179520,
  includedTax: 12435,
  paidAt: '2027-01-01T02:00:00Z',
  start: '2027-01-01',
  end: '2027-12-31',
};

async function readReceipt(data: MembershipReceipt) {
  const reader = new PDFParse({ data: await membershipReceipt(data) });
  try {
    const { text, total } = await reader.getText();
    expect(total).toBe(1);
    const { pages } = await reader.getInfo({ parsePageInfo: true });
    expect(pages[0].links.map((link) => link.url)).toEqual(['tel:' + support.number, 'mailto:' + support.email]);
    return text.replace(/\s+/g, ' ');
  } finally {
    await reader.destroy();
  }
}

describe('Priority membership receipt', () => {
  it('prints the actual paid amount, included tax, local payment date and inclusive period', async () => {
    const text = await readReceipt(paid);
    expect(text).toContain('Zoë Šimůnek');
    expect(text).toContain('Café Belle');
    expect(text).toContain('Annual membership');
    expect(text).toContain('Total paid $1,795.20');
    expect(text).toContain('Includes $124.35 in tax');
    expect(text).toContain('Payment date December 31, 2026');
    expect(text).toContain('Jan 1, 2027 to Dec 31, 2027');
    expect(text).toContain('Agreement #172');
    expect(text).toContain('Invoice reference in_Example172');
    expect(text).toContain(support.phone);
    expect(text).toContain(support.email);
    expect(text).not.toMatch(/private@example|\$1,825\.20|SAMPLE|service-access/i);
  });

  it('bounds long names and keeps the entire invoice ID while clearly labelling the no-charge example', async () => {
    const invoice = 'in_' + 'W'.repeat(252);
    const text = await readReceipt({
      ...paid,
      plan: {
        ...samplePlan,
        name: 'Renée'.repeat(200),
        property: 'A'.repeat(400),
        address: 'Broad Street '.repeat(60),
        cadence: 'monthly',
      },
      invoice,
      sample: true,
      amount: 100,
      includedTax: 0,
      end: '2027-01-31',
    });
    expect(text).toContain('SAMPLE / NO CHARGE');
    expect(text).toContain('Monthly membership');
    expect(text).toContain('Sample total $1.00');
    expect(text.replaceAll(' ', '')).toContain(invoice);
    expect(text).not.toMatch(/Total paid|in tax|PAID/);
  });

  it('rejects an invalid or unpaid receipt before rendering', async () => {
    for (const bad of [
      { amount: 0 },
      { amount: 100.5 },
      { includedTax: paid.amount + 1 },
      { start: '2028-01-01' },
      { paidAt: 'unknown' },
      { invoice: '' },
    ]) {
      await expect(membershipReceipt({ ...paid, ...bad })).rejects.toThrow();
    }
  });
});
