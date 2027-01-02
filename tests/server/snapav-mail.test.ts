import { describe, expect, it } from 'vitest';
import { parseSnapav, snapavDocument, snapavSearch } from '../../server/balances/snapav-mail';
import { reconcilePartnerLedger } from '../../server/balances/partner-ledger';
import type { PartnerMail } from '../../server/balances/partner-mail';

// Synthetic data in the column order emitted by pdf-parse, which differs from visual order.
const statement: PartnerMail = {
  id: 'start', date: '2027-01-02T00:05:00Z', from: 'snaponeaccounting@adiglobal.com',
  subject: 'Snap One Partner Account Statement - S121212 - Company', body: '',
  pdfs: ['Customer Statement\nAccount #\nReport Date:\nS121212\n01/01/2027\nCredit Limit:\nAccount Balance:\nAvailable Limit:\nNet 30 Payment Terms:\n$900.00 $0.00 $100.00 $1,000.00\nDue Date Amount Document Purchase Order No. Invoice Date Balance\n' +
    'IN 1234567 01/09/2027 $40.00 12/10/2026 $40.00\nRMA 01111111 IN 1234568 02/13/2027 $60.00 11/15/2026 $100.00\nTotal $100.00 $100.00\nSnap One - Account #S121212'],
};
const invoice: PartnerMail = {
  ...statement, id: 'new', from: 'orders@snapone.com', subject: 'Your Snap One Invoice #1234569',
  pdfs: ['INVOICE ACCOUNT # INVOICE # DUE DATE S121212 1234569 2027-02-01\nCUSTOMER PO # SHIP VIA INVOICE DATE TERMS DUE DATE\nRMA 01234567 FedEx Ground 2027-01-02 AR 2027-02-01\nSubtotal $48.00 Tax $2.00 Total Due $50.00\nACCOUNT # INVOICE # DUE DATE AMOUNT DUE AMOUNT PAID S121212 1234569 2027-02-01 $50.00'],
};
const receipt: PartnerMail = {
  ...statement, id: 'receipt', from: 'noreply@snapone.com', subject: 'Thank You For Your Payment', pdfs: [],
  body: 'We appreciate your invoice payment of $100.00. Method: Credit Card - $100.00 Applied Credit(s) - $0 Reference: ABC555 Date: Jan 16,2027 - 10:00 EST\nInvoice: IN 1234567 - Payment Amount: $40.00\nInvoice: IN 1234568 - Payment Amount: $60.00',
};
const rma: PartnerMail = {
  ...statement, id: 'rma', from: 'agent@adiglobal.com', subject: 'Snap One Defective RMA# - 01234567',
  pdfs: ['Snap One RMA/Call#: 01234567\nAccount Number: S121212 Date: 1/3/2027\nRMA Type: Defective'],
};
const memo: PartnerMail = {
  ...statement, id: 'memo', subject: 'Credit Memo - S121212 - Company - 123456',
  pdfs: ['01/04/2027\nCredit Memo #123456\nShip Via: RMA 01234567 FedEx Ground\nS121212 Account:\nTOTAL CREDIT Remarks Subtotal $48.00 Freight $0.00 $0.00 $50.00 Totals ($) Discounts $0.00'],
};

describe('Snap AV trade account mail', () => {
  it('only classifies matching Snap AV subjects and authenticated adapter sender addresses', () => {
    expect(snapavSearch).toContain('-subject:"Snap One Partner Store"');
    for (const mail of [statement, invoice, receipt, memo, rma]) expect(snapavDocument.test(mail.subject)).toBe(true);
    for (const subject of ['Snap One Partner Store Invoice', 'ADI Global Distribution LLC - Invoice# 1234569', 'Fwd: Your Snap One Invoice #1234569', 'Your SnapAV Order Confirmation']) {
      expect(parseSnapav({ ...invoice, subject })).toEqual([]);
    }
    expect(parseSnapav({ ...invoice, from: 'orders@snapone.com.example.com' })).toEqual([]);
    expect(parseSnapav({ ...invoice, subject: 'Your Snap One Invoice #1234567' })).toEqual([]);
    expect(parseSnapav({ ...memo, subject: 'Credit Memo - S343434 - Company - 123456' })).toEqual([]);
    expect(parseSnapav({ ...rma, subject: 'Snap One RMA# - 07654321' })).toEqual([]);
  });

  it('anchors on report date, checks both totals and preserves original due dates and amounts', () => {
    const entries = parseSnapav(statement);
    expect(entries).toMatchObject([{ kind: 'statement', date: '2027-01-01', cents: 10000, limitCents: 100000,
      invoices: [{ invoiceNumber: 'IN 1234567', balanceCents: 4000 }, { invoiceNumber: 'IN 1234568', dueDate: '2027-02-13', balanceCents: 6000, reference: 'RMA 01111111' }] }]);
    for (const token of ['$900.00', '$60.00', 'Total $100.00', '02/13/2027']) {
      expect(parseSnapav({ ...statement, pdfs: [statement.pdfs[0]!.replace(token, 'unreadable')] })).toEqual([]);
    }
    expect(JSON.stringify(entries)).not.toContain('S121212');
  });

  it('records card purchases outside trade credit and checks the payment stub', () => {
    const card = invoice.pdfs[0]!.replace(' AR ', ' CC ');
    expect(parseSnapav({ ...invoice, pdfs: [card] })).toMatchObject([{ kind: 'invoice', cents: 0,
      invoice: { amountCents: 5000, balanceCents: 0 } }]);
    expect(parseSnapav({ ...invoice, pdfs: [card.replace('Total Due $50.00', 'Total Due $60.00')] })).toEqual([]);
    expect(parseSnapav({ ...invoice, pdfs: [card.replace(' CC ', ' ')] })).toMatchObject([{ kind: 'invoice', cents: 5000 }]);
  });

  it('keeps replacement charges open until an actual memo and applies split receipts once', () => {
    const entries = [statement, invoice, rma].flatMap(parseSnapav);
    expect(entries[1]).toMatchObject({ kind: 'invoice', cents: 5000, rmaNumber: '01234567' });
    expect(entries[2]).toMatchObject({ kind: 'rma', cents: 0, rmaNumber: '01234567' });
    expect(reconcilePartnerLedger(entries, undefined, 'snapav').data.balanceDueCents).toBe(15000);
    expect(parseSnapav(memo)).toMatchObject([{ kind: 'credit', cents: 5000, key: 'CM 123456', rmaNumber: '01234567' }]);
    const paid = parseSnapav(receipt);
    expect(paid).toMatchObject([{ kind: 'payment', cents: 10000, date: '2027-01-16', invoiceNumbers: ['IN 1234567', 'IN 1234568'] }]);
    expect(JSON.stringify(paid)).not.toContain('ABC555');
    const result = reconcilePartnerLedger([...entries, ...[memo, receipt, { ...receipt, id: 'resent' }, memo].flatMap(parseSnapav)], undefined, 'snapav');
    expect(result).toMatchObject({ data: { balanceDueCents: 0 }, paymentCount: 1 });
  });

  it('excludes partial, failed, ambiguous or credit-funded confirmations from automatic deductions', () => {
    for (const body of [receipt.body + ' pending', receipt.body.replace('$60.00', '$59.99'), receipt.body.replace('$0 Reference', '$5 Reference'), receipt.body.replace('1234568', '1234567')]) {
      expect(parseSnapav({ ...receipt, body })).toEqual([]);
    }
    const wrong = parseSnapav({ ...receipt, body: receipt.body.replace('1234568', '9999999') });
    expect(reconcilePartnerLedger([...parseSnapav(statement), ...wrong], undefined, 'snapav').data.balanceDueCents).toBe(10000);
  });
});
