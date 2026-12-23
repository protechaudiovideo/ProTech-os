import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { customers, invoices, invoiceSchedules, moneySettings, projects } from '@shared/schema';
import { DEFAULT_PAYMENT_SETTINGS } from '@shared/payments';
import { localDate } from '../../server/lifecycle/store';
import { issue } from '../../server/money/invoices';
import { createMilestoneSchedule } from '../../server/money/milestones';
import { publicInvoiceView } from '../../server/money/pay-routes';
import { getPaymentSettings, savePaymentSettings } from '../../server/money/payment-settings';
import { db, resetDb } from './helpers';

const previous = 'Payment is due by the date shown. Pay online by card or by bank transfer (ACH), or by check made out to ProTech Audio & Video. Thank you for your business.';
const custom = 'Follow our separate written payment agreement.';
beforeEach(resetDb);

async function fixture() {
  const [buyer] = await db.insert(customers).values({ displayName: 'Synthetic residence' }).returning();
  const [job] = await db.insert(projects).values({ name: 'Installation', customerId: buyer!.id, priceCents: 100000 }).returning();
  const standalone = async () => (await issue(db, { sourceKey: randomUUID(), kind: 'other', amountCents: 50000,
    label: 'Installation', jobId: null, customerId: buyer!.id, dispatch: false })).invoice;
  const schedule = () => createMilestoneSchedule(db, job!.id, { terms: 'standard', userId: null, acceptedOn: localDate() });
  const deposit = async (id: string) => (await issue(db, { sourceKey: 'milestone:' + id, kind: 'deposit', amountCents: 50000,
    milestoneId: id, label: 'Deposit', jobId: job!.id, customerId: buyer!.id, dispatch: false })).invoice;
  return { jobId: job!.id, standalone, schedule, deposit };
}

it('offers bank transfer first and card for new requests without advertising checks even when online payment is off', async () => {
  const { standalone } = await fixture();
  await db.insert(moneySettings).values({ key: 'payments', value: { ...DEFAULT_PAYMENT_SETTINGS, terms: previous, emailInvoices: true } });
  const settings = await getPaymentSettings(db);
  expect(settings.emailInvoices).toBe(true);
  expect(settings.terms).toMatch(/bank transfer .*ACH.*card/i);
  const fresh = await standalone();
  const page = await publicInvoiceView(db, fresh);
  expect(page.invoice.terms).toBe(settings.terms);
  expect(page.invoice.terms + (page.pay.reason ?? '')).not.toMatch(/check/i);
  expect(page.pay.available).toBe(false);
  expect(page.pay.reason).toMatch(/contact/i);
  const [stored] = await db.select().from(moneySettings).where(eq(moneySettings.key, 'payments'));
  expect(stored!.value).toMatchObject({ terms: previous, emailInvoices: true });
});

it('freezes custom wording for each new schedule and standalone invoice when the default later changes', async () => {
  const { standalone, schedule, deposit } = await fixture();
  await savePaymentSettings(db, { terms: custom }, null);
  const first = await standalone();
  const { milestones } = await schedule();
  const later = 'Updated office instructions.';
  await savePaymentSettings(db, { terms: later }, null);
  const down = await deposit(milestones[0]!.id);
  expect((await publicInvoiceView(db, first)).invoice.terms).toBe(custom);
  expect((await publicInvoiceView(db, down)).invoice.terms).toBe(custom);
  expect((await publicInvoiceView(db, await standalone())).invoice.terms).toBe(later);
});

it.each([previous, custom])('keeps earlier issued invoices and the existing signed schedule on their original wording', async terms => {
  const { jobId, standalone, schedule, deposit } = await fixture();
  const first = await standalone();
  const { milestones } = await schedule();
  // Before the migration these rows had no snapshot. The historical default is kept separately.
  const [existing] = await db.update(invoices).set({ paymentTerms: null }).where(eq(invoices.id, first.id)).returning();
  await db.update(invoiceSchedules).set({ paymentTerms: null }).where(eq(invoiceSchedules.jobId, jobId));
  await db.insert(moneySettings).values({ key: 'payment-instructions-v1', value: { terms } })
    .onConflictDoUpdate({ target: moneySettings.key, set: { value: { terms } } });
  await savePaymentSettings(db, { terms: 'New office instructions.' }, null);
  expect((await publicInvoiceView(db, existing!)).invoice.terms).toBe(terms);
  const down = await deposit(milestones[0]!.id);
  expect((await publicInvoiceView(db, down)).invoice.terms).toBe(terms);
  expect((await db.select().from(invoices).where(eq(invoices.id, first.id)))[0]).toEqual(existing);
});

it('upgrades a database with custom payment settings and issued invoices without changing their text or values', async () => {
  const migration = readFileSync('migrations/0102_invoice_instructions.sql', 'utf8').replaceAll('core.', 'pg_temp.');
  await db.transaction(async tx => {
    await tx.execute(sql`create temporary table money_settings (key text primary key, value jsonb) on commit drop;
      create temporary table invoices (amount_cents bigint) on commit drop;
      create temporary table invoice_schedules (total_cents bigint) on commit drop;
      insert into pg_temp.invoices values (50000);
      insert into pg_temp.invoice_schedules values (100000)`);
    await tx.execute(sql`insert into pg_temp.money_settings values ('payments',${JSON.stringify({ terms: custom, emailInvoices: true })}::jsonb)`);
    await tx.execute(sql.raw(migration));
    expect((await tx.execute(sql`select key,value from pg_temp.money_settings order by key`)).rows).toEqual([
      { key: 'payment-instructions-v1', value: { terms: custom } },
      { key: 'payments', value: { terms: custom, emailInvoices: true } },
    ]);
    expect((await tx.execute(sql`select * from pg_temp.invoices`)).rows).toEqual([{ amount_cents: '50000', payment_terms: null }]);
    expect((await tx.execute(sql`select * from pg_temp.invoice_schedules`)).rows).toEqual([{ total_cents: '100000', payment_terms: null }]);
  });
});
