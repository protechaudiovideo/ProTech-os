// Account Balances in the browser (docs/features/account-balances.md), desktop and phone. The e2e server's readers
// read the local fake distributor sites (tests/fake-portals, served at /__fake-portals by the e2e server), so
// Refresh All, Run now and Validate run end to end in a real headless browser on the server; no real site is
// reached and paying is switched off (D-33).
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';
import { currentPaymentCycle } from '../../shared/balances/approved';

async function fake(page: Page, body: object) {
  const res = await page.request.post('/__fake-portals/__control', { data: body });
  expect(res.status()).toBe(200);
}
async function fakeState(page: Page) {
  return (await page.request.get('/__fake-portals/__state')).json() as Promise<{ submissions: unknown[] }>;
}

/** Run one site now and wait for it to finish (the server's own run, as the Run now button starts it). */
async function runNow(page: Page, site: string) {
  const res = await page.request.post(`/api/balances/sites/${site}/run`, { data: { trigger: 'manual' }, headers: { Origin: new URL(page.url()).origin } });
  expect(res.status()).toBe(200);
}

async function refreshAll(page: Page) {
  await page.getByTestId('button-refresh-all').click();
  await expect(page.getByTestId('button-refresh-all')).toHaveText(/Refresh all/i, { timeout: 60_000 });
}

test.describe.configure({ timeout: 120_000 });

test.beforeEach(async ({ page }) => {
  await fake(page, { reset: true });
});

test('dashboard: Refresh All reads the three sites; total, cards, credit memos (BAL-001 – BAL-004)', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.getByTestId('card-module-balances').click();
  await expect(page).toHaveURL(/\/balances$/);
  await expect(page.getByRole('heading', { name: 'Account Balances' })).toBeVisible(); // renamed (D-41)
  await refreshAll(page);
  await expect(page.getByTestId('balance-snapav')).toHaveText('$12,345.67');
  await expect(page.getByTestId('available-snapav')).toHaveText('$37,654.33');
  await expect(page.getByTestId('limit-snapav')).toHaveText('$50,000.00');
  await expect(page.getByTestId('balance-snapone')).toHaveText('$3,472.15');
  await expect(page.getByTestId('limit-snapone')).toHaveText('$35,000.00');
  await expect(page.getByTestId('balance-origin')).toHaveText('$3,850.00');
  await expect(page.getByTestId('text-total')).toHaveText('$19,667.82');
  await expect(page.getByTestId('text-total-label')).toHaveText('Total balance due (all accounts)');
  await expect(page.getByTestId('text-loaded-count')).toHaveText('3 of 3 accounts loaded');
  await expect(page.getByTestId('text-last-updated')).toContainText('Last updated: less than a minute ago');
  // BAL-003: Origin's credit memos, applied before the card.
  await expect(page.getByTestId('memos-origin')).toContainText('Credit memos (3)');
  await expect(page.getByTestId('memos-origin')).toContainText('#70001');
  await expect(page.getByTestId('memos-origin')).toContainText('Applied before your card is charged.');
  await expect(page.getByTestId('link-invoices-snapav')).toHaveText(/View invoices \(4 open\)/);
  await expect(page.getByTestId('link-invoices-snapone')).toHaveText(/View invoices \(4 open\)/);
});

test('a site that was never checked says so instead of loading bars that never finish (D-41)', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  // The e2e database may already hold runs from other tests, so the dashboard is shown as it is before any run.
  await page.route('**/api/balances', async (route) => {
    const response = await route.fetch();
    const view = await response.json();
    view.lastUpdated = null;
    view.sites = view.sites.map((site: object) => ({
      ...site, status: 'pending', data: null, fetchedAt: null, lastAttemptAt: null, running: false, paying: false, queued: false,
      reason: null, reasonLabel: null, reasonHelp: null, message: null, hold: null, lastRun: null,
    }));
    await route.fulfill({ status: response.status(), json: view });
  });
  await page.goto('/balances');
  for (const site of ['snapav', 'snapone', 'origin']) {
    await expect(page.getByTestId(`not-checked-${site}`)).toContainText('Not checked yet');
    await expect(page.getByTestId(`not-checked-${site}`)).toContainText('Press Run now to check this account.');
    await expect(page.getByTestId(`fetched-${site}`)).toHaveText('Not checked yet');
  }
  await expect(page.getByTestId('text-total')).toHaveText('No accounts checked yet');
  await expect(page.getByTestId('text-total-label')).toHaveText('Total balance due');
  await expect(page.getByText(/see card errors/i)).toHaveCount(0);
});

test('a failing site keeps its last good numbers, shows its reason and the diagnostic; Run now (manage)', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/balances');
  await refreshAll(page);
  await expect(page.getByTestId('balance-snapone')).toHaveText('$3,472.15');
  await fake(page, { site: 'snapone', scenario: 'changed' });
  await page.getByTestId('button-run-now-snapone').click();
  await expect(page.getByTestId('reason-label-snapone')).toHaveText('Page changed', { timeout: 30_000 });
  await expect(page.getByTestId('stale-snapone')).toContainText('Showing the last good numbers, from');
  await expect(page.getByTestId('balance-snapone')).toHaveText('$3,472.15');
  await expect(page.getByTestId('text-total')).toHaveText('$19,667.82');
  await expect(page.getByTestId('text-total-label')).toHaveText('Total balance due (includes last good numbers — see card errors)');
  await expect(page.getByTestId('text-loaded-count')).toHaveText('2 of 3 accounts loaded');
  await page.getByTestId('last-run-snapone').locator('summary').click();
  await expect(page.getByTestId('diag-step-snapone')).toHaveText('read invoices');
  await expect(page.getByTestId('diag-selector-snapone')).toHaveText('invoice rows (INV-…)');
  // BAL-035: the invoices page says the refresh failed and still shows the last good list.
  await page.getByTestId('link-invoices-snapone').click();
  await expect(page.getByTestId('invoices-error')).toContainText('The latest refresh of this account failed.');
  await expect(page.getByTestId('invoices-error')).toContainText('Showing the last good list, from');
  await expect(page.getByTestId('text-invoice-count')).toHaveText('4 invoices');
  await page.goto('/balances');
  // A site that is down says so, with what happens next.
  await fake(page, { site: 'origin', scenario: 'down' });
  await page.getByTestId('button-run-now-origin').click();
  await expect(page.getByTestId('reason-label-origin')).toHaveText('Site unavailable or timed out', { timeout: 30_000 });
  await expect(page.getByTestId('reason-message-origin')).toContainText('503');
  await expect(page.getByTestId('reason-origin')).toContainText('It will retry automatically.');
  await expect(page.getByTestId('text-loaded-count')).toHaveText('1 of 3 accounts loaded');
});

test('invoices page: sorted by due date, past due marked, totals (BAL-034, BAL-035)', async ({ page }, info) => {
  const phone = info.project.name === 'phone';
  await login(page, 'admin@e2e.test');
  await page.goto('/balances');
  await refreshAll(page);
  await page.getByTestId('link-invoices-snapav').click();
  await expect(page).toHaveURL(/\/balances\/invoices\/snapav$/);
  await expect(page.getByTestId('text-site-name')).toHaveText('Snap AV');
  await expect(page.getByTestId('text-total-open')).toHaveText('$12,845.67');
  await expect(page.getByTestId('text-invoice-count')).toHaveText('4 invoices');
  if (phone) {
    const cards = page.getByTestId('invoice-card-list').locator('li');
    await expect(cards).toHaveCount(4);
    await expect(cards.first()).toContainText('IN 1001');
    await expect(cards.first()).toContainText('Past due');
    await expect(cards.first()).toContainText('Smith Theater');
    await page.getByTestId('mobile-sort-balance').click();
    await expect(cards.first()).toContainText('IN 1003');
    await expect(page.getByTestId('invoice-table')).toBeHidden();
  } else {
    const rows = page.getByTestId('invoice-table').locator('tbody tr');
    await expect(rows).toHaveCount(4);
    await expect(rows.first()).toContainText('IN 1001');
    await expect(page.getByTestId('invoice-row-IN 1001')).toContainText('Past due');
    await expect(page.getByTestId('invoice-row-IN 1002')).not.toContainText('Past due');
    await page.getByTestId('sort-balance').click();
    await expect(rows.first()).toContainText('IN 1003');
    await page.getByTestId('sort-balance').click();
    await expect(rows.first()).toContainText('IN 1004');
  }
  await page.goto('/balances/invoices/nowhere');
  await expect(page.getByText('Account not found')).toBeVisible();
});

test('pay dialog: paying is off, SOP pre-selection, Validate runs on the site without submitting (BAL-036, BAL-038)', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/balances');
  await refreshAll(page);
  await page.goto('/balances/invoices/snapav');
  await page.getByTestId('open-pay-dialog').click();
  const dialog = page.getByTestId('pay-invoices-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('pay-off-banner')).toContainText('Paying is switched off in ProTech OS');
  await expect(dialog.getByTestId('badge-dry-run')).toBeVisible();
  // Due through the 15th of next month: 1001 (past due), 1002, 1004 (due on the 15th); not 1003.
  await expect(dialog.getByTestId('invoice-checkbox-IN 1001')).toBeChecked();
  await expect(dialog.getByTestId('invoice-checkbox-IN 1002')).toBeChecked();
  await expect(dialog.getByTestId('invoice-checkbox-IN 1004')).toBeChecked();
  await expect(dialog.getByTestId('invoice-checkbox-IN 1003')).not.toBeChecked();
  await expect(dialog.getByTestId('pay-total')).toHaveText('$12,345.67');
  await expect(dialog.getByTestId('pay-submit')).toBeDisabled();
  await dialog.getByTestId('card-radio-5454').check();
  await dialog.getByTestId('cvv-input').fill('123');
  await expect(dialog.getByTestId('pay-submit')).toHaveText('Validate $12,345.67');
  await dialog.getByTestId('pay-submit').click();
  await expect(dialog.getByTestId('pay-success-text')).toHaveText('Dry run complete — would have paid $12,345.67.', { timeout: 60_000 });
  expect((await fakeState(page)).submissions).toHaveLength(0);
  await dialog.getByTestId('pay-cancel').click();
  await expect(dialog).toBeHidden();
});

test('pay dialog: over $25,000 stops until Ben confirms (SOP)', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await fake(page, { site: 'snapav', scenario: 'big' });
  await page.goto('/balances');
  await runNow(page, 'snapav');
  await page.goto('/balances/invoices/snapav');
  await expect(page.getByTestId('text-total-open')).toHaveText('$29,900.00', { timeout: 30_000 });
  await page.getByTestId('open-pay-dialog').click();
  const dialog = page.getByTestId('pay-invoices-dialog');
  await expect(dialog.getByTestId('over-limit-stop')).toContainText('Over $25,000: Ben must confirm this payment run.');
  await dialog.getByTestId('card-radio-5454').check();
  await dialog.getByTestId('cvv-input').fill('123');
  await expect(dialog.getByTestId('pay-submit')).toBeDisabled();
  await dialog.getByTestId('confirm-over-limit').check();
  await expect(dialog.getByTestId('pay-submit')).toBeEnabled();
  await dialog.getByTestId('invoice-checkbox-IN 1004').uncheck();
  await expect(dialog.getByTestId('over-limit-stop')).toBeHidden();
  await dialog.getByTestId('pay-cancel').click();
});

test('pay dialog: Origin credit covers the invoice, no card needed (BAL-037)', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/balances');
  await runNow(page, 'origin');
  await page.goto('/balances/invoices/origin');
  await page.getByTestId('open-pay-dialog').click();
  const dialog = page.getByTestId('pay-invoices-dialog');
  await expect(dialog.getByTestId('invoice-checkbox-5001')).toBeChecked();
  await expect(dialog.getByTestId('invoice-checkbox-5002')).toBeChecked();
  await expect(dialog.getByTestId('invoice-checkbox-5004')).not.toBeChecked();
  await expect(dialog.getByTestId('credit-partial-note')).toContainText('Account credit of $650.00 will be applied first');
  await dialog.getByTestId('invoice-checkbox-5001').uncheck();
  await dialog.getByTestId('invoice-checkbox-5002').uncheck();
  await dialog.getByTestId('invoice-checkbox-5004').check();
  await expect(dialog.getByTestId('credit-covers-all-banner')).toContainText('$0.00 will be charged to your card.');
  await expect(dialog.getByTestId('cvv-input')).toHaveCount(0);
  await expect(dialog.getByTestId('pay-total')).toHaveText('$0.00');
  await dialog.getByTestId('pay-submit').click();
  await expect(dialog.getByTestId('pay-credit-applied')).toHaveText('Account credit of $120.00 would cover the full balance — your card would not be charged.', { timeout: 60_000 });
  expect((await fakeState(page)).submissions).toHaveLength(0);
});

test('only Admin opens Account Balances (A-BAL-01)', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await expect(page.getByTestId('card-module-balances')).toHaveCount(0);
  const res = await page.request.get('/api/balances');
  expect(res.status()).toBe(403);
  await page.goto('/balances');
  await expect(page.getByTestId('balances-app')).toHaveCount(0);
});

/** Mock the boundary to exercise the approved run without asking a vendor to validate a card. */
async function mockRun(page: Page, paymentsLive = false) {
  const runDate = currentPaymentCycle();
  const end = new Date(runDate + 'T12:00:00Z');
  end.setUTCMonth(end.getUTCMonth() + 1, 15);
  const throughDate = end.toISOString().slice(0, 10);
  const stamp = new Date(Date.now() - 5000).toISOString();
  const run = {
    id: '7ca59aa9-4b82-4d22-9580-37ac74638a41', status: 'approved', runDate, throughDate, createdAt: stamp, overStop: false, warnings: [],
    lines: [
      { siteId: 'origin', vendor: 'Origin Acoustics', kind: 'invoice', reference: 'A1', amountCents: 510000, dueDate: throughDate, held: false },
      { siteId: 'origin', vendor: 'Origin Acoustics', kind: 'credit', reference: 'C1', amountCents: 20000, dueDate: null, held: false },
    ],
  };
  const site = {
    id: 'origin', name: 'Origin Acoustics', status: 'ok', fetchedAt: stamp, payBlocked: [] as string[], configured: true,
    data: {
      balanceDueCents: 520000,
      invoices: [
        { invoiceNumber: 'A1', amountCents: 510000, balanceCents: 510000, dueDate: throughDate },
        { invoiceNumber: 'A2', amountCents: 10000, balanceCents: 10000, dueDate: '2099-12-31' },
      ],
      creditMemos: [{ memoNumber: 'C1', remainingCents: 20000, originalCents: 20000 }],
      paymentMethods: ['0003', '4640'].map((last4) => ({ brand: 'Visa', last4, rawValue: 'saved-' + last4, label: 'Visa ' + last4 })),
    },
  };
  await page.route('**/api/balances', (route) => route.fulfill({ json: { sites: [site], paymentsLive, confirmOverCents: 2500000 } }));
  await page.route('**/api/purchasing/payment-runs', (route) => route.fulfill({ json: { items: [run] } }));
  return { site, run, url: '/balances/invoices/origin?run=' + run.id };
}

test('approved run locks invoice selection, verifies the net charge and requires a saved card choice', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const { url, run } = await mockRun(page);
  await page.route('**/api/balances/sites/origin/pay', async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({
      paymentRunId: run.id, invoiceNumbers: ['A1'], expectedTotalCents: 510000, expectedChargeCents: 490000,
      walletRawValue: 'saved-4640', dryRun: true,
    });
    await route.fulfill({ json: { status: 'ok', dryRun: true, totalChargedCents: 490000, creditAppliedCents: 20000 } });
  });
  await page.goto(url);
  await expect(page.getByTestId('payment-run-review')).toContainText('•••• 4640');
  await page.getByTestId('open-pay-dialog').click();
  await expect(page.getByTestId('run-charge-comparison')).toContainText('$4,900.00');
  await expect(page.getByTestId('invoice-checkbox-A1')).toBeChecked();
  await expect(page.getByTestId('invoice-checkbox-A1')).toBeDisabled();
  await expect(page.getByTestId('invoice-checkbox-A2')).not.toBeChecked();
  await expect(page.getByTestId('invoice-checkbox-A2')).toBeDisabled();
  await expect(page.getByTestId('card-radio-0003')).toHaveCount(0);
  await expect(page.getByTestId('card-radio-4640')).not.toBeChecked();
  await expect(page.getByTestId('cvv-input')).toBeDisabled();
  await page.getByTestId('card-radio-4640').check();
  await expect(page.getByTestId('pay-submit')).toBeDisabled();
  await page.getByTestId('cvv-input').fill('123');
  await page.getByTestId('pay-submit').click();
  await expect(page.getByTestId('pay-success-text')).toContainText('$4,900.00');
  await expect(page.getByTestId('cvv-input')).toHaveValue('');
});

test('assisted live checkout requires verification of external payments, including credit-only payments', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const { site, run, url } = await mockRun(page, true);
  // Only render the live controls. Keep submission local to the browser mock.
  site.data.creditMemos[0].remainingCents = site.data.creditMemos[0].originalCents = run.lines[1].amountCents = 510000;
  site.data.paymentMethods = [];
  await page.route('**/api/balances/sites/origin/pay', async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({
      externalPaymentChecked: true, paymentRunId: run.id, expectedChargeCents: 0, walletRawValue: '', cvv: '', dryRun: false,
    });
    await route.fulfill({ json: { status: 'ok', dryRun: false, totalChargedCents: 0, creditAppliedCents: 510000, cardCharged: false } });
  });
  await page.goto(url);
  await page.getByTestId('open-pay-dialog').click();
  await expect(page.getByTestId('cvv-input')).toHaveCount(0);
  await expect(page.getByTestId('pay-submit')).toBeDisabled();
  await page.getByTestId('external-payment-checked').check();
  await page.getByTestId('pay-submit').click();
  await expect(page.getByTestId('pay-credit-applied')).toContainText('$5,100.00');
});

test('an invalid payment link never falls back to manual checkout', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const { site, run, url } = await mockRun(page);
  const blocked = async (reason: RegExp, target = url) => {
    await page.goto(target);
    await expect(page.getByTestId('payment-run-review')).toContainText(reason);
    await expect(page.getByTestId('open-pay-dialog')).toBeDisabled();
  };
  await blocked(/latest approved/, url + '-old');
  run.status = 'proposed';
  await blocked(/latest approved/);
  run.status = 'approved';
  run.lines[0].held = true;
  await blocked(/on hold/);
  run.lines[0].held = false;
  site.data.creditMemos[0].remainingCents -= 1;
  await blocked(/changed/);
  site.data.creditMemos[0].remainingCents += 1;
  site.data.paymentMethods.pop();
  await blocked(/single saved card/);
  site.fetchedAt = new Date(Date.now() - 5 * 3600000).toISOString();
  await blocked(/refresh/i);
});
