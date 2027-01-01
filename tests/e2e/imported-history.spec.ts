// Imported history and the catalog in the browser, desktop and phone. Quotes copied over before D-Tools was dropped
// (D-43) are read-only history in Proposals, and "Revise" makes an editable ProTech OS version; the product catalog
// is edited in ProTech OS. D-51 removed the D-Tools move-out page and its tests; the imported quote is written
// straight into the e2e database.
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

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

test('an imported quote is read-only history; Revise makes an editable ProTech OS version', async ({ page, isMobile }, info) => {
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
  await expect(page.getByText('Imported quote', { exact: true })).toBeVisible();
  // D-51: no D-Tools badge or wording on the quote.
  await expect(page.getByText('From D-Tools', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await page.getByTestId('button-revise-imported').click();
  await expect(page).toHaveURL(/\/proposals\/quotes\/(?!qt_e2e)[^/?]+\?tab=quoting/);
  await expect(page.getByText('Imported quote', { exact: true })).toHaveCount(0);
  if (isMobile) await page.getByRole('button', { name: 'More proposal actions' }).click();
  await expect(page.getByText('Create proposal', { exact: true })).toBeVisible();
  if (isMobile) await noSidewaysScroll(page);
});

test('the catalog is edited here: managers add and change products; technicians see no cost', async ({ page, isMobile }, info) => {
  const name = `Keystone jack ${info.project.name}-${Date.now().toString(36)}`;
  await login(page, 'admin@e2e.test');
  await page.goto('/products');
  await page.getByTestId('button-new-product').click();
  await page.getByTestId('input-product-name').fill(name);
  await page.getByTestId('input-product-brand').fill('Leviton');
  await page.getByTestId('input-product-productUrl').fill('https://example.org/products/keystone');
  await page.getByTestId('input-product-unitCostCents').fill('2.50');
  await page.getByTestId('input-product-unitPriceCents').fill('9');
  await page.getByTestId('input-product-laborHours').fill('0.25');
  await page.getByTestId('button-save-product').click();
  await Promise.all([
    page.waitForResponse(response => new URL(response.url()).searchParams.get('q') === name && response.url().includes('/api/crm/products')),
    page.getByTestId('input-product-search').fill(name),
  ]);
  const row = page.locator('[data-testid^="row-product-"]', { hasText: name });
  await expect(row).toBeVisible();
  await expect(row).toContainText('$9');
  const supplier = row.getByRole('combobox', { name: 'Supplier for ' + name });
  await supplier.click();
  await page.getByRole('listbox').getByRole('option', { name: 'ADI', exact: true }).click();
  await expect(supplier).toHaveValue('ADI');
  await expect(supplier).toBeEnabled();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await row.getByRole('button', { name: 'Edit ' + name, exact: true }).click();
  await expect(page.getByTestId('input-product-supplier')).toHaveValue('ADI');
  await page.getByTestId('input-product-unitPriceCents').fill('12');
  await page.getByTestId('button-save-product').click();
  await expect(row).toContainText('$12');
  if (isMobile) await noSidewaysScroll(page);

  await page.context().clearCookies();
  await login(page, 'tech@e2e.test');
  await page.goto('/products');
  await Promise.all([
    page.waitForResponse(response => new URL(response.url()).searchParams.get('q') === name && response.url().includes('/api/crm/products')),
    page.getByTestId('input-product-search').fill(name),
  ]);
  await expect(page.locator('[data-testid^="row-product-"]', { hasText: name })).toBeVisible();
  await expect(page.getByTestId('button-new-product')).toHaveCount(0);
  await expect(page.getByText('$2.50')).toHaveCount(0);
  await expect(row.getByRole('combobox')).toHaveCount(0);
  await expect(row.getByText('ADI').first()).toBeAttached();
  await expect(row.getByRole('link')).toHaveAttribute('href', 'https://example.org/products/keystone');
  const list = await page.evaluate(async (q) => (await fetch(`/api/crm/products?q=${encodeURIComponent(q)}`)).json(), name);
  expect(list.items[0].unitCostCents).toBeNull();
});

test('rack metadata leaves supplier actions and keyboard-focused product fields clear', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  const product = {
    id: 'rack-item', name: 'Source receiver', displayName: 'Receiver', brand: 'Denon', model: 'AVR-X6800H', partNumber: 'AVR-X6800H',
    category: 'Audio', rackUnits: 4, depthIn: 18, watts: 690, weightLb: 38, isActive: true,
    imageUrl: '/rack-art/avr-s970h.webp', unitPriceCents: 639900, supplier: 'ADI',
  };
  await page.route('**/api/crm/products?*', route => route.fulfill({
    json: { items: [product], page: 1, pageSize: 30, total: 1, canEdit: true },
  }));
  await page.goto('/products');
  const row = page.getByTestId('row-product-rack-item');
  await expect(row.getByText('Receiver', { exact: true })).toBeVisible();
  await expect(row.getByText('AVR-X6800H', { exact: true })).toBeVisible();
  const supplier = row.getByRole('combobox', { name: 'Supplier for Receiver' });
  for (const width of isMobile ? [320, 393] : [820, 1440]) {
    await page.setViewportSize({ width, height: isMobile ? 568 : 720 });
    await expect(supplier).toBeVisible();
    await expect.poll(() => supplier.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const parent = el.parentElement!.getBoundingClientRect();
      return bounds.width > 0 && bounds.right <= parent.right + 1 && bounds.left >= parent.left - 1;
    })).toBe(true);
  }
  await row.getByRole('button', { name: 'Edit Receiver' }).click();
  await expect(page.getByTestId('input-product-name')).toBeFocused();
  for (const field of ['brand', 'model', 'partNumber', 'category', 'supplier', 'productUrl', 'msrpCents', 'unitPriceCents']) {
    await page.keyboard.press('Tab');
    const input = page.getByTestId('input-product-' + field);
    await expect(input).toBeFocused();
    await expect.poll(() => input.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      return document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2) === el;
    })).toBe(true);
  }
});
