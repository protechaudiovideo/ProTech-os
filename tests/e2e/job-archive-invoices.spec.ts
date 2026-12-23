import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import pg from 'pg';
import config, { E2E_DB } from '../../playwright.config';
import { seal } from '../../server/lib/seal';
import { resetEnvCache } from '../../server/env';
import { login } from './login';

async function legacyJob() {
  const client = new pg.Client({ connectionString: E2E_DB });
  const local = Array.isArray(config.webServer) ? config.webServer[0] : config.webServer;
  const old = { ...process.env };
  await client.connect();
  try {
    Object.assign(process.env, { DATABASE_URL: E2E_DB, DATA_ENCRYPTION_KEY: local!.env!.DATA_ENCRYPTION_KEY });
    resetEnvCache();
    const customer = (await client.query("insert into core.customers(display_name) values ('Example household') returning id")).rows[0]!.id;
    const project = (await client.query("insert into core.projects(name,number,customer_id,dtools_id,price_cents) values ('Media room','P-402',$1,$2,1200000) returning id",
      [customer, randomUUID()])).rows[0]!.id;
    const accountNumber = randomUUID();
    const add = (kind: string, key: string, data: object) => client.query(
      "insert into core.dtools_archive(kind,source_key,customer_id,sealed) values ($1,$2,$3,$4)",
      [kind, key, customer, seal({ kind, key, data: { accountNumber, ...data } })]);
    await add('account', accountNumber, { customerId: customer });
    for (const [invoiceNumber, amountCents, date] of [['DT-501', 600000, '2026-03-12'], ['DT-578', 480000, '2026-05-28']])
      await add('invoice', randomUUID(), { projectNumber: 'P-402', invoiceNumber, amountCents, date, currency: 'USD', status: 'Paid' });
    return project as string;
  } finally {
    process.env = old;
    resetEnvCache();
    await client.end();
  }
}

test('the office reviews job history before manual billing without adding archive numbers to live totals', async ({ page, isMobile }, info) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 970 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const id = await legacyJob();
  await page.goto('/projects/' + id + '?tab=invoices');
  await expect(page.getByTestId('stat-billing-invoiced')).toContainText('$0');
  await expect(page.getByTestId('card-invoice-setup')).toBeVisible();
  const history = page.getByTestId('job-invoice-history');
  await expect(history).toContainText('DT-501');
  await expect(history).toContainText('$4,800');
  await expect(history).toContainText('Reconcile');
  await expect(history).not.toContainText('Paid');
  await expect(page.getByTestId('stat-billing-paid')).toContainText('$0');
  await expect(page.getByTestId('stat-billing-balance')).toContainText('$0');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  // Frame the same selected tab as the shorter pre-history screen.
  await page.evaluate(() => document.fonts.ready);
  if (isMobile) await page.getByTestId('tab-invoices').evaluate(e =>
    window.scrollBy({ top: e.getBoundingClientRect().top - 223, behavior: 'instant' }));
  const dir = process.env.PROTECH_ARCHIVE_PROOF_DIR;
  if (dir) await page.screenshot({ path: path.resolve(dir, 'after-' + info.project.name + '.png'), animations: 'disabled' });
  await page.getByTestId('button-new-invoice').click();
  await page.getByTestId('input-new-invoice-label').fill('Additional outdoor installation');
  await page.getByTestId('input-new-invoice-amount').fill('6000');
  await expect(page.getByRole('dialog')).toContainText('Possible duplicate');
  const issue = page.getByTestId('button-create-invoice');
  await expect(issue).toBeDisabled();
  await page.getByTestId('confirm-distinct-charge').click();
  await expect(issue).toBeEnabled();
  await page.getByTestId('input-new-invoice-amount').fill('125');
  await expect(issue).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByTestId('button-save-schedule').click();
  await expect(page.getByTestId('card-milestone-1')).toBeVisible();
  await expect(page.getByTestId('switch-auto-invoice')).toHaveCount(0);
  await page.getByTestId('button-issue-invoice-1').click();
  await expect(page.getByRole('dialog')).toContainText('Possible duplicate');
  await expect(page.getByRole('button', { name: 'Issue invoice', exact: true })).toBeDisabled();
  await page.getByTestId('confirm-distinct-charge').click();
  await expect(page.getByRole('button', { name: 'Issue invoice', exact: true })).toBeEnabled();
  if (dir) await page.screenshot({ path: path.resolve(dir, 'review-' + info.project.name + '.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('stat-billing-invoiced')).toContainText('$0');
});
