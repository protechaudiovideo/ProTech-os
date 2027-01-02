import { test, expect } from '@playwright/test';
import type { BalancesView, VendorCredentialsView } from '../../shared/balances/types';
import { login } from './login';

test('distributor email ledgers separate refresh, mailbox sync and Excel export', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const operations: string[] = [];
  await page.route('**/api/balances', async route => {
    const view = await (await route.fetch()).json() as BalancesView;
    for (const site of view.sites) {
      const origin = site.id === 'origin';
      const ledger = {
        statementDate: null, latestDocumentDate: null, lastSyncAt: new Date().toISOString(),
        lastPaymentDate: null, invoiceCount: 1, paymentCount: 0, warnings: [],
        syncError: origin ? 'Reconnect Gmail.' : null, rmaCount: 2,
      };
      site.partnerLedger = ledger;
      site.data = {
        balanceDueCents: origin ? null : 10000, creditLimitCents: null, availableCreditCents: null,
        invoices: [{ invoiceNumber: 'INV-42', issueDate: null, dueDate: null, amountCents: 10000, balanceCents: 10000, reference: 'SO-42' }],
        paymentMethods: [], creditMemos: [],
      };
    }
    await route.fulfill({ json: view });
  });
  await page.route('**/api/balances/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/balances/credentials') {
      const view = await (await route.fetch()).json() as VendorCredentialsView;
      for (const site of view.sites) Object.assign(site, { source: 'gmail', configured: true });
      return route.fulfill({ json: view });
    }
    if (route.request().method() !== 'POST') return route.continue();
    operations.push(path);
    await route.fulfill({ json: { status: 'ok', detail: 'Ledger updated.' } });
  });
  await page.goto('/balances');
  await expect(page.getByText('Estimated balance · 2 of 3 distributors')).toBeVisible();
  await expect(page.getByText('$200.00')).toBeVisible();
  await expect(page.getByText(/Gmail sync failed/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Download Excel' })).toHaveAttribute('href', '/api/balances/distributors.xlsx');
  for (const id of ['snapav', 'snapone', 'origin']) {
    const row = page.getByTestId('card-site-' + id);
    await expect(row).toContainText('2 RMAs');
    await row.getByRole('button', { name: 'Sync Gmail' }).click();
    await expect(row.getByRole('status')).toContainText('Ledger updated.');
    await row.getByRole('button', { name: 'Refresh ledger' }).click();
    await expect.poll(() => operations.at(-1)).toBe('/api/balances/sites/' + id + '/run');
    expect(operations.splice(0)).toEqual(['/api/balances/mail/' + id + '/sync', '/api/balances/sites/' + id + '/run']);
  }
  await page.goto('/admin/vendor-credentials');
  await expect(page.getByText(/Daily Gmail scan/)).toHaveCount(3);
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await page.getByTestId('credential-snapav').getByRole('link', { name: 'View invoices' }).click();
  await expect(page).toHaveURL(/\/balances\/invoices\/snapav/);
  await expect(page.getByTestId('invoice-row-INV-42')).toContainText('SO-42');
  await expect(page.getByRole('button', { name: /pay invoices/i })).toHaveCount(0);
  await expect(page.getByText(/Reconcile with Partner Store/)).toHaveCount(0);
});

test('mail ledgers use the shell gutters and keep large order totals together at 125% text', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  if (isMobile) await page.setViewportSize({ width: 402, height: 874 });
  await page.route('**/api/balances', async route => {
    const view = await (await route.fetch()).json() as BalancesView;
    for (const site of view.sites) {
      site.status = 'ok';
      site.partnerLedger = {
        statementDate: null, latestDocumentDate: null, lastSyncAt: new Date().toISOString(),
        lastPaymentDate: null, invoiceCount: 1, paymentCount: 0, warnings: [], syncError: null,
        orders: [{ orderNumber: 'SO-1234832132', date: '2026-12-11', totalCents: 123456789, invoiceNumbers: ['IN 451200'], needsReview: false }],
      };
      site.data = {
        balanceDueCents: 123456789, creditLimitCents: null, availableCreditCents: null,
        invoices: [{ invoiceNumber: 'IN 451200', issueDate: '2026-12-11', dueDate: '2027-01-10', amountCents: 123456789, balanceCents: 123456789, reference: 'RMA 12533857' }],
        paymentMethods: [], creditMemos: [],
      };
    }
    await route.fulfill({ json: view });
  });
  await page.goto('/balances');
  const gutter = await page.locator('[data-shell-main]').evaluate(el => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft));
  const total = page.getByTestId('text-total-open');
  await page.getByTestId('link-invoices-snapav').click();
  const title = page.getByTestId('text-site-name');
  await expect(title).toBeVisible();
  if (isMobile) expect(Math.abs((await title.boundingBox())!.x - gutter)).toBeLessThanOrEqual(1);
  await expect(total).toHaveText('$1,234,567.89');
  await expect.poll(async () => (await total.boundingBox())!.x > (await title.boundingBox())!.x).toBe(true);
  await page.goto('/balances/invoices/snapone');
  const orders = page.getByTestId('order-confirmations');
  await orders.locator('summary').click();
  await page.evaluate(() => { document.documentElement.style.fontSize = '125%'; });
  const amount = orders.getByRole('cell', { name: '$1,234,567.89' });
  await expect(amount).toBeVisible();
  expect(await amount.evaluate(cell => {
    const range = document.createRange();
    range.selectNodeContents(cell);
    return range.getClientRects().length;
  })).toBe(1);
  expect(await orders.evaluate(el => el.querySelector('table')!.scrollWidth <= el.clientWidth)).toBe(true);
});
