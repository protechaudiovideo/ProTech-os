// Keep company mail out of browser tests. Exercise the production-shaped views and distinguish both actions.
import { expect, test } from '@playwright/test';
import type { BalancesView, VendorCredentialsView } from '../../shared/balances/types';
import { login } from './login';

test('Partner Store distinguishes daily email evidence from manual ledger refreshes', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  let syncs = 0;
  let refreshes = 0;
  await page.route('**/api/balances', async route => {
    const view = await (await route.fetch()).json() as BalancesView;
    const site = view.sites.find(s => s.id === 'snapone')!;
    site.status = 'ok';
    site.partnerLedger = {
      statementDate: '2026-12-01', latestDocumentDate: '2026-12-15', lastSyncAt: new Date().toISOString(),
      lastPaymentDate: syncs ? '2026-12-16' : null, invoiceCount: 1, paymentCount: syncs ? 1 : 0,
      orders: [
        { orderNumber: 'SO-0123', date: '2026-12-11', totalCents: 10000, invoiceNumbers: ['INV-1234'], needsReview: false },
        { orderNumber: 'SO-0124', date: '2026-12-13', totalCents: 12100, invoiceNumbers: [], needsReview: true },
      ],
      warnings: syncs ? [] : ['Check this month’s autopay.'], syncError: syncs ? null : 'Reconnect Gmail.',
    };
    site.data = {
      balanceDueCents: syncs ? 9000 : 10000, creditLimitCents: 50000, availableCreditCents: 40000,
      invoices: [{ invoiceNumber: 'INV-1234', issueDate: '2026-12-15', dueDate: null, amountCents: 10000, balanceCents: 10000, reference: null }],
      paymentMethods: [], creditMemos: syncs ? [{ memoNumber: 'SCN-1', originalCents: 1000, remainingCents: null }] : [],
    };
    await route.fulfill({ json: view });
  });
  await page.route('**/api/balances/sites/snapone/run', async route => {
    expect(route.request().postDataJSON()).toEqual({ trigger: 'manual' });
    refreshes++;
    await route.fulfill({ json: { status: 'ok', detail: 'Read saved ledger.', run: null } });
  });
  await page.route('**/api/balances/partner-store/sync', async route => {
    expect(route.request().method()).toBe('POST');
    syncs++;
    await route.fulfill({ json: { status: 'ok', detail: 'Gmail checked.' } });
  });
  await page.goto('/balances');
  const row = page.getByTestId('card-site-snapone');
  await expect(row).toContainText('Daily Gmail scan');
  await expect(row).toContainText('Estimated balance');
  await expect(row).toContainText('Last synced');
  await expect(row).toContainText('Statement dated Dec 1, 2026');
  await expect(row).toContainText('Latest document dated Dec 15, 2026');
  await expect(row).toContainText('No payment confirmation found');
  await expect(row).toContainText('Check this month’s autopay.');
  await expect(row).toContainText('Reconnect Gmail.');
  await expect(page.getByTestId('card-total')).toContainText('Includes the Partner Store email estimate');
  await expect(row.getByText('Vendor Credentials')).toHaveCount(0);
  await row.getByRole('button', { name: 'Refresh ledger' }).click();
  await expect(row).toContainText('Read saved ledger.');
  expect(refreshes).toBe(1);
  expect(syncs).toBe(0);
  await row.getByRole('button', { name: 'Sync Gmail' }).click();
  await expect(row).toContainText('Last confirmed payment on Dec 16, 2026.');
  await expect(row).not.toContainText('Reconnect Gmail.');
  await expect(row.getByTestId('balance-snapone')).toHaveText('$90.00');
  expect(syncs).toBe(1);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(row.getByTestId('link-invoices-snapone')).toContainText('1 invoice · 2 orders');
  await row.getByTestId('link-invoices-snapone').click();
  await expect(page.getByTestId('text-total-open')).toHaveText('$90.00');
  await expect(page.getByText(/in invoices less \$10.00 in credits/)).toBeVisible();
  await expect(page.getByTestId('open-pay-dialog')).toHaveCount(0);
  const orders = page.getByTestId('order-confirmations');
  await orders.getByText('Order confirmations (2)').click();
  await expect(orders.getByText(/Only invoiced purchases/)).toBeVisible();
  const first = orders.locator('tbody tr').first();
  await expect(first).toContainText('SO-0124');
  await expect(first).toContainText('Needs review');
  await expect(first).toContainText('$121.00');
  await expect(orders.locator('tbody tr').last()).toContainText('INV-1234');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('Partner Store shows first sync and does not ask for a portal login', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.route('**/api/balances', async route => {
    const view = await (await route.fetch()).json() as BalancesView;
    const site = view.sites.find(s => s.id === 'snapone')!;
    site.status = 'pending';
    site.configured = false;
    site.data = null;
    site.partnerLedger = {
      statementDate: null, latestDocumentDate: null, lastSyncAt: null, lastPaymentDate: null,
      warnings: [], syncError: null, invoiceCount: 0, paymentCount: 0,
    };
    await route.fulfill({ json: view });
  });
  await page.route('**/api/balances/credentials', async route => {
    const view = await (await route.fetch()).json() as VendorCredentialsView;
    const site = view.sites.find(s => s.id === 'snapone')!;
    site.source = 'gmail';
    site.configured = false;
    await route.fulfill({ json: view });
  });
  await page.goto('/balances');
  const row = page.getByTestId('card-site-snapone');
  await expect(row).toContainText('No balance estimate yet');
  await expect(row.getByRole('button', { name: 'Sync Gmail' })).toBeVisible();
  await expect(row).not.toContainText('vendor login');
  await page.goto('/admin/vendor-credentials?section=snapone');
  const account = page.getByTestId('credential-snapone');
  await expect(account).toContainText('Daily Gmail scan', { ignoreCase: true });
  await expect(account.getByRole('link', { name: 'Gmail settings' })).toBeVisible();
  await expect(account.getByRole('button')).toHaveCount(0);
  await expect(page.getByTestId('edit-credentials-snapav')).toBeVisible();
  await expect(page.getByTestId('edit-credentials-origin')).toBeVisible();
});

test('admin must match the net portal balance before recording a reconciliation', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.clock.setFixedTime(new Date('2026-12-17T17:00:00Z'));
  let recorded = false;
  await page.route('**/api/balances', async route => {
    const view = await (await route.fetch()).json() as BalancesView;
    const site = view.sites.find(s => s.id === 'snapone')!;
    site.status = 'ok';
    site.partnerLedger = {
      statementDate: '2026-12-01', latestDocumentDate: '2026-12-15', lastSyncAt: '2026-12-17T16:00:00Z',
      lastPaymentDate: null, invoiceCount: recorded ? 0 : 1, paymentCount: 0, warnings: [], syncError: null,
      portalCheck: recorded ? { date: '2026-12-17', count: 1, settledCents: 10000 } : undefined,
    };
    site.data = { balanceDueCents: recorded ? 0 : 10000, creditLimitCents: 50000, availableCreditCents: 40000,
      invoices: recorded ? [] : [{ invoiceNumber: 'INV-1234', issueDate: '2026-11-16', dueDate: '2026-12-16', amountCents: 10000, balanceCents: 10000, reference: null }],
      paymentMethods: [], creditMemos: [] };
    await route.fulfill({ json: view });
  });
  await page.route('**/api/balances/partner-store/reconcile', async route => {
    expect(route.request().postDataJSON()).toEqual({ statementDate: '2026-12-01', cycle: '2026-12-16', invoiceNumbers: ['INV-1234'], settledCents: 10000, netCents: 0 });
    recorded = true;
    await route.fulfill({ json: { status: 'ok' } });
  });
  await page.goto('/balances/invoices/snapone');
  await page.getByText('Reconcile with Partner Store').click();
  const field = page.getByLabel('Portal balance after unused credits');
  const save = page.getByRole('button', { name: 'Record settled invoices' });
  await field.fill('0.01');
  await expect(save).toBeDisabled();
  await field.fill('0.00');
  await save.click();
  await expect(page.getByText(/Reconciled with the portal on Dec 17/)).toBeVisible();
  await expect(page.getByTestId('text-total-open')).toHaveText('$0.00');
});
