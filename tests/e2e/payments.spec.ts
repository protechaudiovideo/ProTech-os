// Payments in the browser (docs/features/payments.md, PAY-xxx), on desktop and phone: the client's pay page paying by
// card (with the card fee shown first) and by bank (processing, then cleared), the receipt and the printable invoice;
// the Payments page (totals, filters, a payment's details and a partial refund); the job's Invoices tab (new invoice,
// a check recorded by hand); and who never sees money. Stripe is the fake inside the e2e server (PAYMENTS_FAKE_STRIPE):
// no network, no money. Each run makes its own invoices, so the desktop and phone runs share the database.
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';

async function logout(page: Page) {
  await page.request.post('/api/auth/logout', { headers: { Origin: new URL(page.url()).origin } });
  await page.context().clearCookies();
}

async function noSideScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

const origin = (page: Page) => ({ Origin: new URL(page.url()).origin });

// An imported job now requires a separate archive review. Use a new native
// job for ordinary checkout and test the legacy hold in job-archive-invoices.
async function nativeJobId() {
  const client = new pg.Client({ connectionString: E2E_DB });
  await client.connect();
  try {
    const fixture = await client.query<{ id: string }>(`
      with customer as (
        insert into core.customers (display_name, email)
        values ('Checkout household', 'checkout@example.test') returning id
      )
      insert into core.projects(customer_id, name, status)
      select id, 'Checkout room', 'active' from customer returning id
    `);
    return fixture.rows[0]!.id;
  } finally {
    await client.end();
  }
}

/** A signed-in administrator makes an invoice through the office payment flow. */
async function newInvoice(page: Page, label: string, amountCents: number) {
  const jobId = await nativeJobId();
  const res = await page.request.post('/api/money/invoices', { headers: origin(page), data: { jobId, kind: 'service', label, amountCents, send: 'none' } });
  expect(res.status(), await res.text()).toBe(201);
  const inv = await res.json() as { id: string; number: string; payUrl: string };
  return { ...inv, path: inv.payUrl.replace(/^https?:\/\/[^/]+/, ''), jobId };
}

async function cardFee(page: Page, on: boolean) {
  const cur = (await (await page.request.get('/api/money/payments/settings')).json()).settings;
  const { livePayments: _l, ...rest } = cur;
  const res = await page.request.put('/api/money/payments/settings', { headers: origin(page), data: { ...rest, cardFeeEnabled: on, cardFeePercent: 3 } });
  expect(res.ok()).toBe(true);
}

test('a client pays an invoice by card: the card fee is shown first, then the receipt and the printable invoice', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  await cardFee(page, true);
  const inv = await newInvoice(page, `Service visit (card, ${info.project.name})`, 25_000);
  await logout(page);

  await page.goto(inv.path);
  await expect(page.getByTestId('text-invoice-number')).toHaveText(inv.number);
  await expect(page.getByTestId('text-amount-due')).toHaveText('$250.00');
  await expect(page.getByTestId('text-test-mode')).toBeVisible();
  await expect(page.getByTestId('button-pay-card')).toContainText('3% card processing fee ($7.50)');
  await expect(page.getByTestId('button-pay-ach')).toContainText('No fee');
  await noSideScroll(page);
  await page.getByTestId('button-pay-card').click();
  await expect(page.getByTestId('text-pay-total')).toHaveText('$257.50');
  await page.getByTestId('button-submit-payment').click();
  await expect(page.getByTestId('text-receipt-title')).toHaveText('Payment received');
  await expect(page.getByTestId('text-receipt-amount')).toHaveText('$257.50');
  await expect(page.getByTestId('text-receipt-balance')).toHaveText('$0.00');
  await noSideScroll(page);
  await page.getByTestId('link-back-invoice').click();
  await expect(page.getByTestId('status-invoice')).toHaveText('Paid');
  await expect(page.getByTestId('card-pay')).toHaveCount(0);
  await expect(page.getByTestId('list-public-payments')).toContainText('Visa ending 4242');

  await page.goto(`${inv.path}/invoice`);
  await expect(page.getByTestId('printable-invoice')).toContainText(inv.number);
  await expect(page.getByTestId('text-print-balance')).toHaveText('$0.00');
  await noSideScroll(page);

  await login(page, 'admin@e2e.test');
  await cardFee(page, false);
});

test('a client pays by bank (ACH): it shows processing until the bank payment clears, then paid; a declined card can be retried', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  await cardFee(page, false);
  const inv = await newInvoice(page, `Service visit (bank, ${info.project.name})`, 48_000);
  const declined = await newInvoice(page, `Service visit (declined, ${info.project.name})`, 9_900);
  await logout(page);

  await page.goto(inv.path);
  await page.getByTestId('button-pay-ach').click();
  await expect(page.getByTestId('text-pay-total')).toHaveText('$480.00');
  await page.getByTestId('button-submit-payment').click();
  await expect(page.getByTestId('card-pay-outcome')).toContainText('processing');
  await page.reload();
  await expect(page.getByTestId('text-processing')).toContainText('$480.00 is processing');
  await expect(page.getByTestId('card-pay')).toHaveCount(0);
  await noSideScroll(page);

  // The bank payment clears (Stripe's part, played by the fake): the invoice is paid.
  await login(page, 'admin@e2e.test');
  const list = await (await page.request.get(`/api/money/payments?invoiceId=${inv.id}`)).json() as { rows: Array<{ providerRef: string; status: string }> };
  expect(list.rows[0]!.status).toBe('pending');
  const token = inv.path.split('/pay/')[1];
  const settled = await page.request.post(`/api/public/pay/${token}/fake/settle`, { headers: origin(page), data: { intentId: list.rows[0]!.providerRef } });
  expect(settled.ok(), await settled.text()).toBe(true);
  await logout(page);
  await page.goto(inv.path);
  await expect(page.getByTestId('status-invoice')).toHaveText('Paid');
  await expect(page.getByTestId('list-public-payments')).toContainText('STRIPE TEST BANK ending 6789');

  await page.goto(declined.path);
  await page.getByTestId('button-pay-card').click();
  await page.getByTestId('button-fake-decline').click();
  await expect(page.getByTestId('text-pay-error')).toContainText('declined');
  await expect(page.getByTestId('button-pay-card')).toBeVisible();
  await expect(page.getByTestId('status-invoice')).toHaveText('Due');
});

test('the Payments page: totals, filters, a payment’s details and a partial refund by an admin', async ({ page, isMobile }, info) => {
  await login(page, 'admin@e2e.test');
  await cardFee(page, false);
  const inv = await newInvoice(page, `Refund me (${info.project.name})`, 30_000);
  const token = inv.path.split('/pay/')[1];
  const intent = await (await page.request.post(`/api/public/pay/${token}/intent`, { headers: origin(page), data: { method: 'card' } })).json() as { intentId: string };
  await page.request.post(`/api/public/pay/${token}/fake/confirm`, { headers: origin(page), data: { intentId: intent.intentId, outcome: 'succeeded' } });

  await page.goto('/payments');
  await expect(page.getByTestId('text-page-title')).toHaveText('Payments');
  if (!isMobile) await expect(page.getByTestId('nav-payments')).toBeVisible();
  await expect(page.getByTestId('stat-gross')).not.toHaveText('$0.00');
  await page.getByTestId('input-payment-search').fill(inv.number);
  const row = isMobile ? page.locator('[data-testid^="card-payment-"]') : page.locator('[data-testid^="row-payment-"]');
  await expect(row).toHaveCount(1);
  await expect(page.getByTestId('stat-gross')).toHaveText('$300.00');
  await expect(page.getByTestId('stat-fees')).toHaveText('$9.00'); // the fake charges 2.9% + 30¢
  await expect(page.getByTestId('button-export-csv')).toHaveAttribute('href', new RegExp(`/api/money/payments\\.csv\\?q=${inv.number}`));
  await noSideScroll(page);
  await row.first().click();
  await expect(page.getByRole('dialog')).toContainText('Visa ending 4242');
  await page.getByTestId('button-refund').click();
  await page.getByTestId('input-refund-amount').fill('100');
  await expect(page.getByTestId('button-confirm-refund')).toBeDisabled();
  await page.getByTestId('checkbox-refund-confirm').click();
  await page.getByTestId('button-confirm-refund').click();
  await expect(page.getByTestId('payment-detail')).toContainText('Partly refunded');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('stat-refunded')).toHaveText('$100.00');

  await page.getByTestId('select-payment-method-filter').selectOption('check');
  await page.getByTestId('input-payment-search').fill('');
  await expect(page.getByTestId('section-payment-settings')).toBeVisible();
  await expect(page.getByTestId('text-stripe-mode')).toHaveText('Test mode');
  await noSideScroll(page);
});

test('the job’s Invoices tab: a new invoice, a check recorded by hand, and the balance', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  const jobId = await nativeJobId();
  await page.goto(`/projects/${jobId}?tab=invoices`);
  await expect(page.getByTestId('card-billing')).toBeVisible();
  await page.getByTestId('button-new-invoice').click();
  const label = `Friday service call ${info.project.name} ${Date.now()}`;
  await page.getByTestId('input-new-invoice-label').fill(label);
  await page.getByTestId('input-new-invoice-amount').fill('187.50');
  await page.getByTestId('button-create-invoice').click();
  const row = page.locator('[data-testid^="row-invoice-"]', { hasText: label });
  await expect(row).toBeVisible();
  await expect(row).toContainText('$187.50');
  await noSideScroll(page);
  await row.locator('[data-testid^="button-record-payment-"]').click();
  await expect(page.getByTestId('input-payment-amount')).toHaveValue('187.50');
  await page.getByTestId('input-payment-ref').fill('1043');
  await page.getByTestId('button-save-payment').click();
  await expect(row).toContainText('Paid');
  await expect(page.getByTestId('list-billing-payments')).toContainText('Check 1043');
  await row.locator('[data-testid^="link-invoice-"]').click();
  await expect(page.getByTestId('text-invoice-title')).toContainText('Invoice INV-');
  await expect(page.getByTestId('text-invoice-balance')).toHaveText('$0.00');
  await noSideScroll(page);
});

test('project managers and technicians never see payments; the server refuses them too', async ({ page, isMobile }) => {
  for (const email of ['pm@e2e.test', 'tech@e2e.test']) {
    await login(page, email);
    if (!isMobile) await expect(page.getByTestId('nav-payments')).toHaveCount(0);
    for (const url of ['/api/money/payments', '/api/money/invoices', '/api/money/payments/settings']) expect((await page.request.get(url)).status(), url).toBe(403);
    await page.goto('/payments');
    await expect(page.getByTestId('text-not-found')).toBeVisible();
    await expect(page.getByTestId('payment-filters')).toHaveCount(0);
    await logout(page);
  }
});
