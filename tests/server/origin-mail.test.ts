import { describe, expect, it } from 'vitest';
import { originDocument, originSearch, parseOrigin } from '../../server/balances/origin-mail';
import type { PartnerMail } from '../../server/balances/partner-mail';

const invoice = `Origin Acoustics
Invoice
#123456
12/17/2026
Bill To TOTAL $270.90
Due Date: 1/16/2027
Acct. No. Date Due Date Terms PO # Sales Order Shipping
Method Tracking
CU1000 12/17/2026 1/16/2027 Net 30 111111 Sales Order
#848484 FedEx
Subtotal $301.00
Charges $0.00
Discount $-30.10
Tax Total (%)
Total $270.90
Amount Due $270.90
Click Here to Pay Now
Origin Acoustics Invoice #123456 12/17/2026`;
const sample: PartnerMail = { id: 'test', subject: 'Origin Acoustics: CU1000 Example Business - Invoice #123456',
  from: 'billing@originacoustics.com', body: '', pdfs: [invoice], date: '2026-12-18T00:30:00Z' };
const parse = (subject: string, ...pdfs: string[]) => parseOrigin({ ...sample, subject, pdfs });
const authorization = 'Origin Acoustics Return Authorization #11122 12/31/2026 Bill To TOTAL $270.90 Account Number PO # CU1000 Total $270.90';

describe('Origin Acoustics email ledger', () => {
  it('reads the amount due independently of original total and does not duplicate page headers', () => {
    expect(parseOrigin(sample)).toMatchObject([{
      kind: 'invoice', date: '2026-12-17', cents: 27090, key: '123456', account: expect.stringMatching(/^[a-f0-9]{64}$/),
      invoice: { invoiceNumber: '123456', issueDate: '2026-12-17', dueDate: '2027-01-16', amountCents: 27090, balanceCents: 27090, reference: 'SO-848484' },
    }]);
    expect(parse(sample.subject, invoice.replace('Amount Due $270.90', 'Amount Due $0.00'))).toMatchObject([{
      kind: 'invoice', cents: 0, invoice: { amountCents: 27090, balanceCents: 0 },
    }]);
    expect(JSON.stringify(parseOrigin(sample))).not.toContain('CU1000');
  });

  it('does not post mismatched, ambiguous, or incomplete documents', () => {
    for (const bad of [invoice.replace('CU1000', 'CU2000'), invoice.replace('#123456', '#123457'),
      invoice.replace('Due Date: 1/16/2027', 'Due Date: 1/18/2027'), invoice.replaceAll('12/17/2026', '2/30/2026'),
      invoice.replace('Amount Due $270.90', 'Amount Due $999.99'), invoice.replace('Amount Due', 'Amount Paid'), '']) {
      expect(parse(sample.subject, bad)).toMatchObject([{ kind: 'review', cents: 0 }]);
    }
    expect(parseOrigin({ ...sample, from: 'billing@originacoustics.com.example.org' })).toEqual([]);
    expect(parse('Re: ' + sample.subject, invoice)).toEqual([]);
    expect(parse('Origin Acoustics: Sales Order #123456', invoice)).toEqual([]);
  });

  it('keeps two return authorizations separate and nonfinancial until a numbered memo posts', () => {
    expect(originSearch).toContain('subject:RA ');
    expect(originDocument.test('RA #11123 & 11122')).toBe(true);
    const ra = parse('RA #11123 & 11122', authorization, authorization.replace('11122', '11123'));
    expect(ra).toMatchObject([
      { kind: 'rma', key: 'RA-11122', rmaNumber: '11122', cents: 0 },
      { kind: 'rma', key: 'RA-11123', rmaNumber: '11123', cents: 0 },
    ]);
    expect(parse('RA #11123 & 11122', authorization, '')).toMatchObject([{ kind: 'rma' }, { kind: 'review' }]);
    const memo = 'Origin Acoustics Credit Memo #99887 1/5/2027 Bill To TOTAL ($270.90) Account Number Applied To CU1000 Return Authorization #11122 Discount Total Total ($270.90)';
    expect(parse('Origin Acoustics: Credit Memo #99887', memo)).toMatchObject([{
      kind: 'credit', key: '99887', rmaNumber: '11122', cents: 27090, account: ra[0]!.account,
    }]);
    expect(parse('Origin Acoustics: Credit Memo #99887', memo.replace('Total ($270.90)', 'Total $270.90'))).toMatchObject([{ kind: 'review' }]);
  });

  it('records a direct cash sale as already paid without paying down other open invoices', () => {
    const cash = 'Origin Acoustics Cash Sale Acct. No. CU1000 Date 1/1/2027 Sale # 123456 Subtotal Shipping Cost (FedEx Ground) Amount Paid 1,234.56 0.00 $1,234.56';
    expect(parse('Origin Acoustics :: Cash Sale #123456', cash)).toMatchObject([{
      kind: 'invoice', key: 'CS-123456', cents: 0, invoice: { amountCents: 123456, balanceCents: 0 },
    }]);
  });

  it('requires a posted payment, amount, account and identifier', () => {
    const receipt = 'Payment ID PX000111 Payment date 1/16/2027 CU1000 Amount paid $270.90 Invoice #123456';
    const subject = 'Origin Acoustics: Payment Confirmation';
    const [payment] = parseOrigin({ ...sample, subject, body: receipt, pdfs: [] });
    expect(payment).toMatchObject({ kind: 'payment', key: expect.stringMatching(/^receipt:[a-f0-9]{64}$/), cents: 27090, invoiceNumbers: ['123456'] });
    expect(parse(subject, receipt)).toEqual([payment]);
    expect(parse(subject + ' - Failed', receipt)).toMatchObject([{ kind: 'review' }]);
    for (const missing of ['pending ' + receipt, 'declined ' + receipt, receipt.replace('CU1000', ''), receipt.replace('Payment ID PX000111', '')]) {
      expect(parse(subject, missing)).toMatchObject([{ kind: 'review', cents: 0 }]);
    }
  });

  it('accepts only statements that reconcile to the open invoice column', () => {
    const subject = 'Origin Acoustics Statement';
    const statement = 'Origin Acoustics, LLC Statement Acct. No. CU1000 Date 1/1/2027 Bill To Amount Due $50.00 Amount Encl. Terms Net 30 Deposit Bal. $0.00 Date 12/17/2026 Due Date 1/16/2027 Description Invoice #123456 PO # 001 Orig Inv Amt 270.90 Open Inv Amt 50.00 Balance 50.00 Current 50.00 Amount Due $50.00';
    expect(parse(subject, statement)).toMatchObject([{
      kind: 'statement', date: '2027-01-01', cents: 5000, invoices: [{ invoiceNumber: '123456', amountCents: 27090, balanceCents: 5000 }],
    }]);
    expect(parse(subject, statement.replace('Open Inv Amt 50.00', 'Open Inv Amt 40.00'))).toMatchObject([{ kind: 'review' }]);
  });
});
