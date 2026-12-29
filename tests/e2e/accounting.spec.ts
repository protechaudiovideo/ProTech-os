// Finance → Accounting in the browser (docs/features/accounting.md ACC-080..ACC-086), desktop and phone: QuickBooks
// is off on the e2e server (no keys), so nothing can be written; the page shows why, the switch and options, the
// default mapping, the sync log with a plain error, a QuickBooks link and Retry, the review list, and the backfill
// dry run. Who sees it: admins (and Account Balances users), never project managers. Records are seeded straight into
// the e2e database so each run (desktop, then phone) starts from the same state.
import pg from 'pg';
import { expect, test, type Page } from '@playwright/test';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

async function noSideScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

const IDS = {
  failed: '00000000-0000-4000-8000-0000000000a1',
  sent: '00000000-0000-4000-8000-0000000000a2',
  waiting: '00000000-0000-4000-8000-0000000000a3',
  review: '00000000-0000-4000-8000-0000000000a4',
};

async function seed() {
  const c = new pg.Client({ connectionString: E2E_DB });
  await c.connect();
  try {
    // Other specs (payments, the client portal) queue real records in this database; the counts here are about the seeded ones.
    await c.query(`delete from core.accounting_records`);
    await c.query(`update core.accounting_settings set send_enabled = false where id = 'default'`);
    const rows: Array<[string, string, string, string, number | null, string, string | null, string | null, string | null, string | null, string | null, string | null]> = [
      [IDS.failed, 'e2e:invoice:1', 'invoice', 'Invoice 2041 (deposit) · Smith Residence · $12,750.00', 1_275_000, 'failed', null, 'QuickBooks refused it: Transaction date is in a closed period', null, null, null, null],
      [IDS.sent, 'e2e:invoice:2', 'invoice', 'Invoice 2040 (deposit) · Smith Residence · $5,000.00', 500_000, 'sent', null, null, 'Created in QuickBooks.', 'Invoice', '145', null],
      [IDS.waiting, 'e2e:payment:1', 'payment', 'Payment by ACH on invoice 2040 · Smith Residence · $5,000.00', 500_000, 'pending', 'Not cleared yet: sent to QuickBooks once the bank payment succeeds.', null, null, null, null, null],
      [IDS.review, 'e2e:customer:1', 'customer', 'Customer · Smith Residence', null, 'review', 'Several QuickBooks customers could be Smith Residence. Pick one, or create a new one.', null, null, null, null,
        JSON.stringify([{ qboId: '58', name: 'Smith Residence', email: 'jane@smith.example', phone: null, why: 'same name, same email' }, { qboId: '59', name: 'Smith Residence', email: null, phone: '(610) 555-0101', why: 'same name, same phone' }])],
    ];
    for (const [id, key, kind, summary, amount, status, waitingFor, lastError, detail, qboType, qboId, candidates] of rows) {
      await c.query(
        `insert into core.accounting_records (id, dedupe_key, kind, summary, amount_cents, status, waiting_for, last_error, detail, qbo_type, qbo_id, candidates, request_id, attempts, sent_at, last_error_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, gen_random_uuid()::text, $13, $14, $15)`,
        [id, key, kind, summary, amount, status, waitingFor, lastError, detail, qboType, qboId, candidates, status === 'failed' ? 3 : 0, status === 'sent' ? new Date() : null, lastError ? new Date() : null],
      );
    }
  } finally {
    await c.end();
  }
}

test('an admin sees why nothing is sent, switches sending, reads the log in plain words, retries, picks a customer and checks the backfill', async ({ page, isMobile }) => {
  await seed();
  await login(page, 'admin@e2e.test');
  if (!isMobile) await expect(page.getByTestId('nav-accounting')).toBeVisible();
  await page.goto('/accounting');
  await expect(page.getByTestId('text-page-title')).toHaveText('Accounting');
  await expect(page.getByTestId('text-qbo-connection')).toContainText('Off — add QBO_CLIENT_ID');
  await expect(page.getByTestId('stat-waiting')).toHaveText('1');
  await expect(page.getByTestId('stat-review')).toHaveText('1');
  await expect(page.getByTestId('stat-sent')).toHaveText('1');
  await expect(page.getByTestId('stat-failed')).toHaveText('1');
  await expect(page.getByTestId('text-sending')).toContainText('Off — everything waits here');
  await expect(page.getByTestId('text-mapping-defaults')).toContainText('Undeposited Funds');
  await expect(page.getByTestId('text-mapping-defaults')).toContainText('Merchant fees');
  await noSideScroll(page);

  // The switch: on, but held because QuickBooks is not connected (and sending is off for ProTech OS).
  await page.getByTestId('switch-send').click();
  await expect(page.getByTestId('text-sending')).toContainText('On, but held: QuickBooks is not connected');
  await page.getByTestId('switch-send').click();
  await expect(page.getByTestId('text-sending')).toContainText('Off');
  await page.getByTestId('select-line-mode').selectOption('milestone');
  await expect(page.getByTestId('select-line-mode')).toHaveValue('milestone');
  await page.getByTestId('select-line-mode').selectOption('category');
  await expect(page.getByTestId('select-line-mode')).toHaveValue('category');

  // The log: the failed one in plain words, the sent one with its QuickBooks link, Retry.
  await page.getByTestId('filter-failed').click();
  await expect(page.getByTestId(`note-${IDS.failed}`)).toHaveText('QuickBooks refused it: Transaction date is in a closed period');
  await expect(page.getByTestId(`status-${IDS.failed}`)).toHaveText('Failed');
  const retry = page.getByTestId(`button-retry-${IDS.failed}`);
  // Retry is a compact row action with the shared touch-screen minimum.
  await expect(retry).toBeVisible();
  expect((await retry.boundingBox())!.height).toBe(isMobile ? 34 : 32);
  await retry.click();
  await expect(page.getByTestId('stat-failed')).toHaveText('0');
  await page.getByTestId('filter-all').click();
  await expect(page.getByTestId(`status-${IDS.failed}`)).toHaveText('Waiting to send');
  await expect(page.getByTestId(`link-qbo-${IDS.sent}`)).toHaveAttribute('href', 'https://app.qbo.intuit.com/app/invoice?txnId=145');
  await expect(page.getByTestId(`note-${IDS.waiting}`)).toContainText('once the bank payment succeeds');
  await noSideScroll(page);

  // The review list: Ben picks the QuickBooks customer; it then waits to be sent like the rest.
  await expect(page.getByTestId('card-review')).toContainText('Smith Residence');
  await expect(page.getByTestId('button-pick-58')).toContainText('same name, same email');
  await page.getByTestId('button-pick-58').click();
  await expect(page.getByTestId('card-review')).toHaveCount(0);
  await expect(page.getByTestId('stat-review')).toHaveText('0');

  // Backfill: a dry run first.
  await page.getByTestId('button-backfill-preview').click();
  await expect(page.getByTestId('text-backfill-counts')).toContainText('new');
  await noSideScroll(page);
});

test('project managers never see accounting; the server refuses them', async ({ page, isMobile }) => {
  await login(page, 'pm@e2e.test');
  if (!isMobile) await expect(page.getByTestId('nav-accounting')).toHaveCount(0);
  expect((await page.request.get('/api/accounting')).status()).toBe(403);
  expect((await page.request.get('/api/accounting/records')).status()).toBe(403);
  await page.goto('/accounting');
  await expect(page.getByTestId('text-not-found')).toBeVisible();
});

test('proposal sandbox previews keep the search editable beside Refresh and the timestamp', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.route('**/api/proposals/quickbooks', route => route.fulfill({ json: {
    state: 'connected', configured: true, environment: 'sandbox', productionEnabled: false,
    missing: [], problems: [], capabilities: { reads: ['Customer'], writes: [] },
    connection: { companyName: 'Example', realmId: 'sandbox', connectedAt: new Date().toISOString(), status: 'connected' },
  } }));
  await page.route('**/api/proposals/quickbooks/data', route => route.fulfill({ json: {
    fetchedAt: new Date().toISOString(), rows: [{ id: '1', name: 'Maple Terrace', balanceCents: 0, currency: 'USD' }, { id: '2', name: 'Birch Lane', balanceCents: 0, currency: 'USD' }],
    page: 1, pageSize: 10, hasMore: false,
  } }));
  await page.goto('/proposals/accounting');
  const preview = page.getByRole('tabpanel', { name: /Customers/ });
  await expect(page.getByText('Birch Lane')).toBeVisible();
  const search = preview.getByLabel('Search loaded customers');
  await search.fill('Maple');
  await expect(page.getByText('Maple Terrace')).toBeVisible();
  await expect(page.getByText('Birch Lane')).toHaveCount(0);
  await expect.poll(() => search.evaluate(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await noSideScroll(page);
});
