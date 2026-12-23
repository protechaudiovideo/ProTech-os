import { expect, test, type Page } from '@playwright/test';
import { login } from './login';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';

// Isolate schedules across devices and keep the shared Theater job untouched.
async function newJob() {
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  try {
    const { rows } = await db.query<{ id: string }>(`
      with fixture as (insert into core.customers (display_name, email)
        values ('Synthetic Residence', 'billing@example.test') returning id)
      insert into core.projects (customer_id, name, dtools_stage, price_cents)
      select id, 'Theater installation', 'Install', 5000000 from fixture returning id
    `);
    return rows[0]!;
  } finally { await db.end(); }
}

test('construction terms, work dates and milestone checks on a job', async ({ page, isMobile }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 1000 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const shot = async (page: Page, name: string, testId: string) => {
    const area = page.getByTestId(testId);
    await expect(area).toBeVisible();
    await area.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.BILLING_SHOTS) {
      await page.screenshot({ path: `${process.env.BILLING_SHOTS}/${info.project.name}-${name}.png`, animations: 'disabled' });
    }
  };
  await login(page, 'admin@e2e.test');
  const { id } = await newJob();
  await page.goto('/admin/business-rules');
  await shot(page, 'rules', 'card-rule-paymentTerms');
  await page.goto('/proposals/quotes');
  await page.getByRole('button', { name: 'New proposal', exact: true }).click();
  await shot(page, 'blank', 'button-new-for-customer');
  await page.getByTestId('button-new-for-customer').click();
  await page.getByTestId('input-customer-search').fill('Smith Residence');
  await page.getByRole('option', { name: /Smith Residence/ }).first().click();
  await page.getByTestId('input-proposal-name').fill('Home theater');
  await page.getByTestId('select-new-terms').selectOption('newConstruction');
  await shot(page, 'proposal', 'select-new-terms');
  await page.getByTestId('button-create-customer-proposal').click();
  await expect(page).toHaveURL(/\/proposals\/quotes\/[^/?]+\?tab=quoting/);
  await page.goto(page.url().replace('tab=quoting', 'tab=protech'));
  await expect(page.getByTestId('select-terms')).toHaveValue('newConstruction');
  await shot(page, 'pricing', 'select-terms');
  await page.goto(`/projects/${id}?tab=closeout`);
  await expect(page.getByTestId('closeout-step-installed')).toBeVisible();
  await shot(page, 'closeout', 'card-installation-evidence');
  await page.getByTestId('button-record-work').click();
  await page.locator('#work-event').selectOption('prewire_return');
  await page.locator('#work-note').fill('Two cable runs remain above the theater.');
  await page.getByRole('button', { name: 'Save work' }).click();
  await expect(page.getByTestId('card-installation-evidence')).toContainText('Return needed');
  await page.goto(`/projects/${id}?tab=invoices`);
  await expect(page.getByTestId('tab-invoices')).toBeVisible();
  if (await page.getByTestId('button-change-terms').isVisible()) await page.getByTestId('button-change-terms').click();
  await page.getByTestId('select-invoice-terms').selectOption('newConstruction');
  await shot(page, 'invoice-setup', 'card-invoice-setup');
  await page.getByTestId('button-save-schedule').click();
  await shot(page, 'checks', 'card-milestone-2');
  await expect(page.getByTestId('text-milestone-amount-2')).toHaveText('$15,000.00');
  await expect(page.getByTestId('text-milestone-amount-4')).toHaveText('$5,000.00');
  await expect(page.getByTestId('button-issue-invoice-2')).toBeDisabled();
  await expect(page.getByTestId('button-issue-invoice-3')).toBeDisabled();
  await expect(page.getByTestId('button-issue-invoice-4')).toBeDisabled();
  await page.getByTestId('button-new-invoice').click();
  await shot(page, 'manual-invoice', 'select-new-invoice-kind');
  await expect(page.getByTestId('select-new-invoice-kind').locator('option')).toHaveText(['Service', 'Invoice']);
  expect(errors).toEqual([]);
});

test('office records a payment promise without contacting a client', async ({ page, isMobile }, info) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 1000 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const { id } = await newJob();
  const issue = await page.request.post('/api/money/invoices', {
    headers: { Origin: new URL(page.url()).origin },
    data: { jobId: id, kind: 'service', label: 'Service visit', amountCents: 25000, send: 'none' },
  });
  expect(issue.status()).toBe(201);
  const invoice = await issue.json();
  await page.goto(`/invoices/${invoice.id}`);
  await page.getByTestId('button-mark-sent').click();
  await expect(page.getByTestId('text-send-state')).toContainText('Sent');
  await page.reload();
  await expect(page.getByTestId('text-send-state')).toContainText('Sent');
  if (process.env.BILLING_SHOTS) {
    await page.screenshot({ path: `${process.env.BILLING_SHOTS}/${info.project.name}-reminders.png`, animations: 'disabled' });
  }
  await page.getByRole('button', { name: 'Pause reminders' }).click();
  await page.locator('#reminder-reason').selectOption('promise');
  await page.locator('#reminder-date').fill('2032-01-01');
  await page.getByRole('button', { name: 'Save reminders' }).click();
  await expect(page.getByTestId('follow-up')).toContainText('Paused through Jan 1, 2032');
  await page.reload();
  await expect(page.getByTestId('follow-up')).toContainText('Paused through Jan 1, 2032');
});
