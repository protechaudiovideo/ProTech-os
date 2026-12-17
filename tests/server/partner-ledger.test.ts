import { describe, expect, it } from 'vitest';
import { parsePartnerMail, reconcilePartnerLedger } from '../../server/balances/partner-ledger';

const statement = `snaponepartnerstore.com
Account statement
1 of 2
12/01/2026
Page
Date
555-000-0000
Total account balance 1,000.00
Account number
Account terms
Credit limit
Credit available
S123456
Net 30 Days
30,000.00
29,000.00
Total balance due
Past due balance
1,000.00
400.00
Date Invoice Description Due Amount Balance
Opening balance 0.00
10/20/2026 INV-0977958 11/19/2026 400.00 400.00
-- 1 of 2 --
11/3/2026 INV-0988890 12/3/2026 600.00 1,000.00`;

const invoice = `Invoice Page 1 of 1
Invoice number INV-1021691
Invoice date 12/14/2026
Due date 1/13/2027
Account number S123456
Sales order number SO-1347777
Method of payment On Account
Invoice total 79.91
Applied payment 0.00
Thank you for your continued business. Invoice balance 79.91`;

const credit = `Credit memo Page 1 of 1
Credit memo number SCN-113643
Credit memo date 12/15/2026
RMA number RMA-117275
Account number S123456
Method of payment On Account
Total -49.99`;

const payment = 'Receipt number AR-9933 Payment date 12/16/2026 Amount paid $400.00 INV-0977958';

function parse(pdf: string, id = 'mail', subject = 'Invoice', date = '2026-12-16') {
  return parsePartnerMail({ id, subject: 'Snap One Partner Store ' + subject,
    from: 'sender@example.test', date: date + 'T14:00:00Z', body: '', pdfs: [pdf] });
}

const start = parse(statement, 'one', 'Account Statement');
const billed = parse(invoice, 'two');
const paid = parse(payment, 'three', 'RECEIPT');
const credited = parse(credit, 'four');

describe('Partner Store email ledger', () => {
  it('reads statement columns in PDF order and uses line amounts instead of running balances', () => {
    const result = reconcilePartnerLedger(start);
    expect(result).toMatchObject({ statementDate: '2026-12-01', warnings: [], invoiceCount: 2 });
    expect(result.data).toMatchObject({ balanceDueCents: 100000, availableCreditCents: 2900000, creditLimitCents: 3000000 });
    expect(result.data.invoices.map(i => i.balanceCents)).toEqual([40000, 60000]);
    expect(JSON.stringify(start)).not.toContain('S123456');
  });

  it('posts credits, payments, and invoices once, including across repeated emails and scans', () => {
    const entries = [...paid, ...credited, ...start, ...billed, ...parse(invoice, 'resend'), ...parse(payment, 'another', 'Receipt')];
    const result = reconcilePartnerLedger([...entries, ...entries]);
    expect(result).toEqual(reconcilePartnerLedger([...entries].reverse()));
    expect(result).toMatchObject({ paymentCount: 1, lastPaymentDate: '2026-12-16', invoiceCount: 2 });
    expect(result.data).toMatchObject({ balanceDueCents: 62992, creditMemos: [{ memoNumber: 'SCN-113643', originalCents: 4999 }] });
    expect(result.data.invoices[1]).toMatchObject({ invoiceNumber: 'INV-1021691', dueDate: '2027-01-13', reference: 'SO-1347777' });
  });

  it('excludes sales orders and does not treat a paid-in-full invoice as a new liability', () => {
    expect(parse('Order total 101.45', 'order', 'Order Confirmation')).toEqual([]);
    const card = parse(invoice.replace('payment 0.00', 'payment -79.91').replace('balance 79.91', 'balance 0.00'));
    expect(reconcilePartnerLedger([...start, ...card])).toMatchObject({ invoiceCount: 2, warnings: [], data: { balanceDueCents: 100000 } });
  });

  it('does not double-count a receipt when payment is already reflected on its invoice', () => {
    const card = parse(invoice.replace('payment 0.00', 'payment 79.91').replace('balance 79.91', 'balance 0.00'));
    const receipt = parse(payment.replace('400.00', '79.91').replace('0977958', '1021691'), 'pay', 'Receipt');
    const result = reconcilePartnerLedger([...start, ...card, ...receipt]);
    expect(result.data.balanceDueCents).toBe(100000);
    expect(result.warnings[0]).toContain('already be applied');
  });

  it('does not estimate a starting balance from partial invoice history', () => {
    expect(reconcilePartnerLedger([...billed, ...paid]).data.balanceDueCents).toBeNull();
    const bad = parse(statement.replace('balance 1,000.00', 'balance 1,000.01'));
    expect(reconcilePartnerLedger(bad).data.balanceDueCents).toBeNull();
  });

  it('carries forward only activity after the newest statement cutoff', () => {
    const latest = parse(statement.replace('12/01/2026', '01/01/2027'), 'latest', 'Account Statement', '2027-01-02');
    const result = reconcilePartnerLedger([...latest, ...billed, ...credited, ...start, ...paid]);
    expect(result).toMatchObject({ statementDate: '2027-01-01', paymentCount: 0, data: { balanceDueCents: 100000 } });
  });

  it('warns on conflicting amounts, mismatched accounts, invalid dates and same-day ambiguity', () => {
    for (const copy of [
      parse(invoice.replaceAll('79.91', '88.00')),
      parse(invoice.replace('S123456', 'S234567')),
      parse(invoice.replace('12/14/2026', '11/31/2026')),
      parse(invoice.replace('12/14/2026', '12/01/2026')),
    ]) {
      const result = reconcilePartnerLedger([...start, ...(copy[0]?.cents === 8800 ? billed : []), ...copy]);
      expect(result.warnings.length).toBeGreaterThan(0);
      expect(result.data.balanceDueCents).toBe(100000);
    }
  });

  it('never deducts an inferred payment for scheduled, declined, or image-only receipts', () => {
    for (const text of ['Scheduled ' + payment, 'Payment declined ' + payment, 'Thank you for your payment', '']) {
      const result = reconcilePartnerLedger([...start, ...parse(text, 'receipt', 'Receipt')]);
      expect(result).toMatchObject({ paymentCount: 0, lastPaymentDate: null, data: { balanceDueCents: 100000 } });
      expect(result.warnings[0]).toMatch(/receipt/);
    }
    expect(reconcilePartnerLedger([...start, ...parse('', 'old', 'Receipt', '2026-11-16')]).warnings).toEqual([]);
  });

  it('subtracts confirmed payments without guessing which invoices were closed', () => {
    const result = reconcilePartnerLedger([...start, ...parse(payment.replace('INV-0977958', ''), 'receipt', 'Receipt')]);
    expect(result.data).toMatchObject({ balanceDueCents: 60000, invoices: [] });
    expect(result.warnings[0]).toMatch(/invoices/);
  });
});
