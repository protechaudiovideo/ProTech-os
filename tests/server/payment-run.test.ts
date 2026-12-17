import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { balancePayments, balanceSites, paymentRuns } from '@shared/schema';
import { currentPaymentCycle } from '@shared/balances/approved';
import type { PayRequest } from '@shared/balances/types';
import { paymentRefreshSlot } from '../../server/balances/jobs';
import { checkApprovedRun } from '../../server/balances/approved-run';
import { createUser, db, loggedIn, resetDb } from './helpers';

describe('Approved vendor checkout', () => {
  it('prepares balances before the monthly proposal, keeping the New York cycle across UTC boundaries', () => {
    expect(currentPaymentCycle(Date.parse('2027-01-16T04:59:59Z'))).toBe('2026-12-16');
    expect(currentPaymentCycle(Date.parse('2027-01-16T05:00:00Z'))).toBe('2027-01-16');
    expect(currentPaymentCycle(Date.parse('2027-07-16T04:00:00Z'))).toBe('2027-07-16');
    expect(paymentRefreshSlot('snapav', new Date('2027-01-16T11:32:00Z'))).toBe(true);
    expect(paymentRefreshSlot('origin', new Date('2027-01-16T11:42:00Z'))).toBe(true);
    expect(paymentRefreshSlot('snapone', new Date('2027-01-16T11:42:00Z'))).toBe(false);
    expect(paymentRefreshSlot('snapav', new Date('2027-01-15T11:32:00Z'))).toBe(false);
  });

  it('rechecks the latest approval, vendor, card, invoice set, amount, external payment check and age', async () => {
    await resetDb();
    await createUser({ email: 'admin@protech.test', role: 'admin' });
    const admin = await loggedIn('admin@protech.test');
    const url = '/api/purchasing/payment-runs';
    const data = { balanceDueCents: 500000, invoices: [
      { invoiceNumber: 'A', dueDate: currentPaymentCycle(), balanceCents: 500000 },
    ], creditMemos: [], paymentMethods: [
      { rawValue: 'test-key', label: 'Visa 0003', last4: '0003' },
      { rawValue: 'other', label: 'Visa 4640', last4: '4640' },
    ] };
    await db.insert(balanceSites).values({ id: 'snapav', lastStatus: 'ok', data, fetchedAt: new Date() });
    const propose = async () => (await admin.post(url + '/propose').send({ cycle: 'current', vendor: 'snapav' }).expect(201)).body.id;
    const id = await propose();
    const req: PayRequest = { paymentRunId: id, invoiceNumbers: ['A'], expectedTotalCents: 500000, expectedChargeCents: 500000,
      walletRawValue: 'test-key', cardLabel: 'Visa 0003', cvv: '', dryRun: false, externalPaymentChecked: true };
    const check = (change: Partial<PayRequest> = {}) => checkApprovedRun(db, 'snapav', { ...req, ...change });
    await expect(check()).rejects.toThrow(/Approve/);
    await admin.post(url + '/' + id + '/approve').expect(200);
    await expect(check()).resolves.toBeUndefined();
    await expect(check({ invoiceNumbers: ['B'] })).rejects.toThrow(/invoices/);
    await expect(check({ expectedChargeCents: 499999 })).rejects.toThrow(/amounts/);
    await expect(check({ walletRawValue: 'other', cardLabel: 'Visa 4640' })).rejects.toThrow(/saved card/);
    await expect(check({ externalPaymentChecked: false })).rejects.toThrow(/elsewhere/);
    await expect(checkApprovedRun(db, 'origin', req)).rejects.toThrow(/Excluded/);
    await db.update(balanceSites).set({ lastStatus: 'error' }).where(eq(balanceSites.id, 'snapav'));
    await expect(check()).rejects.toThrow(/did not succeed/);
    await db.update(paymentRuns).set({ createdAt: new Date(Date.now() - 5 * 3600000) }).where(eq(paymentRuns.id, id));
    await expect(check()).rejects.toThrow(/expired/);
    await propose();
    await expect(check()).rejects.toThrow(/replaced/);
    expect(await db.select().from(balancePayments)).toHaveLength(0);
  });
});
