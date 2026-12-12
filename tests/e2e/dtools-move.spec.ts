// D-Tools move-out in the browser (D-43), desktop and phone: Admin → Data move → D-Tools move-out shows the last
// import with counts per step, the dry run's findings, what needs Ben, and the cut over with its undo. A D-Tools
// quote imported into Proposals is read-only history and "Revise" makes an editable ProTech OS version. The e2e
// server has no D-Tools key, so runs, records and an imported quote are written straight into its database.
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { PASSWORD } from './users';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

async function withDb<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: E2E_DB });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

const count = (read: number, created: number, updated = 0, skipped = 0, needsReview = 0) => ({ read, created, updated, skipped, needsReview });

test.beforeAll(async () => {
  await withDb(async (c) => {
    const have = await c.query("select 1 from datamove.dtools_runs where mode = 'import'");
    if (have.rowCount) return;
    await c.query(
      `insert into datamove.dtools_runs (mode, status, report, started_by_name, started_at, finished_at, ticks) values ('dry_run', 'done', $1, 'Ada Admin', now() - interval '1 hour', now() - interval '1 hour', 1)`,
      [JSON.stringify({
        totals: { customers: 412, products: 2950, projects: 380, equipment: 380, opportunities: 655, quotes: null },
        alreadyHere: { customers: 410, products: 2950, projects: 378, equipment: 12, opportunities: 0, quotes: 0 },
        fields: { quote: ['id', 'items', 'laborTypes', 'paymentTerms'] }, unknownFields: { opportunity: ['leadScore'] },
        notes: ['Labor times are seconds: seconds (item times add up to the labor types\' seconds).'], errors: [],
      })],
    );
    await c.query(
      `insert into datamove.dtools_runs (mode, status, counts, started_by_name, started_at, finished_at, ticks) values ('import', 'done', $1, 'Ada Admin', now() - interval '20 minutes', now() - interval '5 minutes', 14)`,
      [JSON.stringify({
        customers: count(412, 2, 0, 410), products: count(2950, 3, 2947), projects: count(380, 2, 0, 378), equipment: count(380, 366, 0, 14),
        opportunities: count(655, 650, 0, 0, 5), quotes: count(1210, 1180, 0, 0, 30),
      })],
    );
    await c.query(
      `insert into datamove.dtools_records (kind, dtools_id, label, status, note, review) values
        ('quote', 'e2e-q-1', 'Kitchen audio (quote 1050 v1)', 'needs_review', '1 line is not a catalog product in D-Tools (custom lines).', '{"reason":"lines_without_product"}'),
        ('opportunity', 'e2e-o-1', 'O-3003 Mystery job for Nobody Known', 'needs_review', 'No customer in ProTech OS matches the D-Tools client Nobody Known. Pick the customer in Customers → Review; the next run brings it over.', '{"reason":"no_customer"}')`,
    );
    await c.query(
      `insert into core.match_reviews (source, source_ref, label, reason, details, payload) values ('import:dtools-move', 'client:e2e-c-1', 'D-Tools client Nobody Known (opportunity Mystery job)', 'no_match', '{}', '{"events":[]}')
       on conflict do nothing`,
    );
  });
});

test('Admin → Data move → D-Tools move-out: progress, what needs Ben, and cut over with undo', async ({ page, isMobile }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/data-move');
  await page.getByTestId('tab-datamove-dtools').click();
  await expect(page).toHaveURL(/\/admin\/data-move\/dtools$/);
  await expect(page.getByTestId('text-page-title')).toHaveText('D-Tools move-out');
  await expect(page.getByTestId('tab-admin-data-move')).toHaveAttribute('aria-current', 'page');

  // No D-Tools key on this server: the runs start on the preview.
  await expect(page.getByTestId('text-dtools-connection')).toContainText('not set up on this server');
  await expect(page.getByTestId('button-dtools-import')).toBeDisabled();
  await expect(page.getByTestId('button-dtools-dry-run')).toBeDisabled();

  const run = page.getByTestId('card-dtools-import');
  await expect(run.getByTestId('text-import-run')).toContainText('Done');
  await expect(run.getByTestId('row-step-quotes')).toContainText('Quotes');
  await expect(run.getByTestId('text-counts-quotes')).toContainText('1180 new');
  await expect(run.getByTestId('text-counts-quotes')).toContainText('30 need you');
  await expect(run.getByTestId('text-counts-equipment')).toContainText('366 new');

  const dry = page.getByTestId('card-dtools-dry-run');
  await expect(dry.getByTestId('text-dry-products')).toContainText('2950');
  await expect(dry.getByTestId('list-dry-notes')).toContainText('Labor times are seconds');
  await expect(dry.getByTestId('text-dry-unknown')).toContainText('leadScore');

  const review = page.getByTestId('card-dtools-review');
  await expect(review.getByTestId('text-customers-to-pick')).toContainText('did not match a customer');
  await expect(review.getByTestId('row-review-quote-e2e-q-1')).toContainText('not a catalog product');
  await expect(review.getByTestId('row-review-opportunity-e2e-o-1')).toContainText('Nobody Known');
  if (isMobile) await noSidewaysScroll(page);

  // Cut over (with a confirm), then undo: nothing else changes.
  const cut = page.getByTestId('card-dtools-cut-over');
  await cut.getByTestId('button-cut-over').click();
  await page.getByTestId('button-cancel-cut-over').click();
  await expect(cut.getByTestId('button-cut-over')).toBeVisible();
  await cut.getByTestId('button-cut-over').click();
  await page.getByTestId('button-confirm-cut-over').click();
  await expect(cut.getByTestId('text-cut-over')).toContainText('by Ada Admin');
  await expect(page.getByTestId('badge-cut-over')).toBeVisible();
  // The CRM's D-Tools page says so too.
  await page.goto('/crm/d-tools');
  await expect(page.getByTestId('text-dtools-cut-over')).toContainText('cut over');
  await page.goto('/admin/data-move/dtools');
  await page.getByTestId('button-undo-cut-over').click();
  await page.getByTestId('button-confirm-cut-over').click();
  await expect(page.getByTestId('text-cut-over-undone')).toContainText('by Ada Admin');
  await expect(page.getByTestId('button-cut-over')).toBeEnabled();
  if (isMobile) await noSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test('only admins reach the D-Tools move-out', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  const res = await page.evaluate(async () => (await fetch('/api/admin/datamove/dtools')).status);
  expect(res).toBe(403);
});

test('an imported D-Tools quote is read-only; Revise makes an editable ProTech OS version', async ({ page, isMobile }, info) => {
  const run = `${info.project.name}-${Date.now().toString(36)}`;
  await login(page, 'admin@e2e.test');
  // The Proposals workspace exists once someone opens it.
  expect(await page.evaluate(async () => (await fetch('/api/proposals/workspace')).status)).toBe(200);
  const quoteId = `qt_e2e${run.replace(/[^a-z0-9]/gi, '')}`;
  await withDb(async (c) => {
    const now = new Date().toISOString();
    const clientId = `cl_e2e${run.replace(/[^a-z0-9]/gi, '')}`;
    const oppId = `op_e2e${run.replace(/[^a-z0-9]/gi, '')}`;
    await c.query(`insert into proposals.clients (id, tenant_id, name, rev, created_at, updated_at) values ($1, 'protech', $2, 1, $3, $3)`, [clientId, `Smith ${run}`, now]);
    await c.query(
      `insert into proposals.opportunities (id, tenant_id, client_id, name, stage, rev, created_at, updated_at, source, dtools_id) values ($1, 'protech', $2, $3, 'proposal', 1, $4, $4, 'dtools', $5)`,
      [oppId, clientId, `Kitchen audio ${run}`, now, `dt-o-${run}`],
    );
    const line = (id: string, name: string, extra: object) => ({
      id, productId: null, name, sku: '', quantity: 1, costCents: 10_000, priceCents: 20_000, laborHours: 0, location: 'Kitchen', system: 'Audio', phase: '', category: '', taxable: true,
      kind: 'equipment', description: '', optional: false, selected: true, optionGroup: '', laborType: '', laborRateCents: null, laborCostCents: null, imageUrl: '', manufacturer: '', model: '',
      ruleKey: '', msrpCents: null, ...extra,
    });
    const content = {
      title: `Kitchen audio ${run}`, lines: [line('ln_dt1', 'Custom bracket', { dtoolsCatalogId: null })], discountBps: 0, taxBps: 0, laborTaxBps: 0, laborRateCents: 12_500, laborCostCents: 6_500,
      laborRateName: '', summary: 'Imported from D-Tools: quote 1050 version 1 (Pending).', scope: '', terms: '', assumptions: '', exclusions: '', serviceTerms: '', revisionNote: '', adjustments: [],
      paymentSchedule: [{ id: 'dt1', label: 'Deposit', basisPoints: 10_000, due: '' }], presentation: { groupBy: 'location', showItemPrices: true, showLaborHours: true },
      supportPlans: [], coverImageUrl: '', crew: '', paymentTermsKey: '',
    };
    await c.query(
      `insert into proposals.quotes (id, tenant_id, opportunity_id, number, version, status, expires_on, content, total_cents, rev, created_at, updated_at, source, dtools_id)
       values ($1, 'protech', $2, $3, 1, 'presented', '', $4, 20000, 1, $5, $5, 'dtools', $6)`,
      [quoteId, oppId, `DT-${run}`.slice(0, 60), JSON.stringify(content), now, `dt-q-${run}`],
    );
    await c.query(`update proposals.tenants set revision = revision + 1 where id = 'protech'`);
  });

  await page.goto(`/proposals/quotes/${quoteId}`);
  await expect(page.getByText('Imported from D-Tools', { exact: true })).toBeVisible();
  await expect(page.getByText('From D-Tools', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await page.getByTestId('button-revise-imported').click();
  await expect(page).toHaveURL(/\/proposals\/quotes\/(?!qt_e2e)[^/?]+\?tab=quoting/);
  await expect(page.getByText('Imported from D-Tools', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Create proposal' })).toBeVisible();
  if (isMobile) await noSidewaysScroll(page);
});

test('after the move-out the catalog is edited here: managers add and change products; technicians see no cost', async ({ page, isMobile }, info) => {
  const name = `Keystone jack ${info.project.name}-${Date.now().toString(36)}`;
  await login(page, 'admin@e2e.test');
  await page.goto('/products');
  await page.getByTestId('button-new-product').click();
  await page.getByTestId('input-product-name').fill(name);
  await page.getByTestId('input-product-brand').fill('Leviton');
  await page.getByTestId('input-product-unitCostCents').fill('2.50');
  await page.getByTestId('input-product-unitPriceCents').fill('9');
  await page.getByTestId('input-product-laborHours').fill('0.25');
  await page.getByTestId('button-save-product').click();
  await page.getByTestId('input-product-search').fill(name);
  const row = page.locator('[data-testid^="row-product-"]', { hasText: name });
  await expect(row).toBeVisible();
  await expect(row).toContainText('$9');
  await row.getByText('Edit', { exact: true }).click();
  await page.getByTestId('input-product-unitPriceCents').fill('12');
  await page.getByTestId('button-save-product').click();
  await expect(row).toContainText('$12');
  if (isMobile) await noSidewaysScroll(page);

  await page.context().clearCookies();
  await login(page, 'tech@e2e.test');
  await page.goto('/products');
  await page.getByTestId('input-product-search').fill(name);
  await expect(page.locator('[data-testid^="row-product-"]', { hasText: name })).toBeVisible();
  await expect(page.getByTestId('button-new-product')).toHaveCount(0);
  await expect(page.getByText('$2.50')).toHaveCount(0);
  const list = await page.evaluate(async (q) => (await fetch(`/api/crm/products?q=${encodeURIComponent(q)}`)).json(), name);
  expect(list.items[0].unitCostCents).toBeNull();
});
