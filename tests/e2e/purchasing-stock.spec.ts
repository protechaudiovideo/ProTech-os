import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

async function openClient(page: Page, list: string) {
  await page.goto('/purchasing');
  const search = page.getByLabel('Search clients');
  const open = page.getByRole('button', { name: 'Cedar Residence', exact: true });
  await expect(search.or(open).first()).toBeVisible();
  if (await search.isVisible()) await search.fill('Cedar Residence');
  await open.click();
  const card = page.getByTestId('card-job-' + list);
  await expect(card.getByText(/Elite Core panel · Stage/)).toBeVisible();
  return card;
}

test('To order separates free inventory from panels that need a stock check', async ({ page, isMobile, browser }, info) => {
  const url = new URL(E2E_DB);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !url.pathname.endsWith('_e2e')) {
    throw new Error('Purchasing stock fixtures require a local E2E database.');
  }
  const db = new pg.Client({ connectionString: E2E_DB });
  const client = randomUUID(), job = randomUUID(), list = randomUUID(), warehouse = randomUUID();
  await db.connect();
  const { rows: [previous] } = await db.query("select enabled from projects.feature_settings where id='inventory_app'");
  try {
    await db.query("insert into projects.feature_settings(id,enabled) values('inventory_app',true) on conflict(id) do update set enabled=true");
    await db.query("insert into core.customers (id, display_name) values ($1, 'Cedar Residence')", [client]);
    await db.query(`insert into core.projects (id, customer_id, name, dtools_stage)
      values ($1, $2, 'Media room', 'Deposit Paid')`, [job, client]);
    await db.query(`insert into projects.projects (id, core_project_id, name, client_name, project_date)
      values ($1, $2, 'Media room', 'Cedar Residence', current_date + 20)`, [list, job]);
    await db.query(`insert into projects.items (project_id, item_name, model_part_sku, qty_required, item_type, vendor) values
      ($1, 'Display adapter', ' ', 1, 'Equipment', null),
      ($1, 'Cable ties', null, 4, 'Sundries', 'Home Depot'),
      ($1, 'Elite Core panel · Wall', 'CED-W', 3, 'Equipment', null),
      ($1, 'Elite Core panel · Stage', 'CED-S', 2, 'Equipment', null),
      ($1, 'Elite Core panel · Rack', 'CED-R', 2, 'Equipment', null)`, [list]);
    await db.query("insert into inventory.locations (id, name) values ($1, 'Audio warehouse')", [warehouse]);
    await db.query(`with shelf as (
        insert into inventory.folders (location_id, name) values ($1, 'Panels') returning id
      ) insert into inventory.items (folder_id, name, barcode, quantity, category)
      select shelf.id, p.name, p.barcode, p.qty, 'equipment' from shelf cross join
      (values ('Wall panel', 'CED-W', 1), ('Rack panel', 'CED-R', 2), ('Stage plate', null, 2)) p(name, barcode, qty)`, [warehouse]);
    await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 940 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await login(page, 'admin@e2e.test');
    const loaded = page.waitForResponse(r => r.url().endsWith('/api/purchasing/to-order'));
    const card = await openClient(page, list);
    const jobData = (await (await loaded).json()).jobs.find((j: { projectId: string }) => j.projectId === list);
    const request = jobData.requests.find((r: { itemName: string }) => r.itemName === 'Display adapter');
    const vendor = card.getByLabel('Vendor for Display adapter');
    await expect(vendor).toBeVisible();
    const proof = async (state: string) => {
      if (!process.env.PURCHASING_STOCK_PROOF) return;
      await page.evaluate(() => document.fonts.ready);
      if (state !== 'vendor-form') await card.evaluate((el, phone) => el.scrollIntoView({ block: phone ? 'start' : 'center' }), isMobile);
      await page.screenshot({
        path: process.env.PURCHASING_STOCK_PROOF + '/' + state + '-' + info.project.name + '.png', animations: 'disabled', scale: 'css',
      });
    };
    await proof('stock');
    const checks = card.getByTestId('stock-checks');
    await expect(checks.getByRole('heading', { name: 'Check stock' })).toBeVisible();
    await expect(checks.getByRole('listitem').filter({ hasText: 'Stage' })).toContainText('0 free · 2 short');
    await expect(checks.getByRole('listitem').filter({ hasText: 'Wall' })).toContainText('1 free · 2 short');
    const pulls = card.getByTestId('stock-pulls');
    await expect(pulls.getByRole('heading', { name: 'From inventory' })).toBeVisible();
    await expect(pulls.getByRole('listitem')).toHaveCount(1);
    await expect(pulls.getByRole('listitem')).toContainText('Rack');
    await expect(pulls.getByRole('listitem')).toContainText('2 free');
    await expect(card.getByRole('checkbox')).toHaveCount(2);
    const model = card.getByRole('link', { name: /Model \/ Part # \/ SKU/ });
    await expect(model).toHaveAttribute('href', '/jobs/projects/' + list);
    await expect(vendor.locator('option:checked')).toHaveText('Choose a vendor');
    await expect(card.getByLabel('Vendor for Cable ties').locator('option:checked')).toHaveText('Home Depot');
    const staging = card.getByRole('link', { name: 'Receiving and staging' });
    await expect(staging).toHaveAttribute('href', '/inventory/staging?projectId=' + list);
    if (isMobile) {
      expect((await model.boundingBox())!.height).toBe(34);
      expect((await staging.boundingBox())!.height).toBe(34);
      expect((await vendor.boundingBox())!.height).toBe(36);
      await expect(vendor).toHaveCSS('font-size', '14px');
    }

    const writes: unknown[] = [];
    page.on('request', r => {
      if (r.method() === 'PATCH' && r.url().endsWith('/api/purchasing/requests/' + request.id)) writes.push(r.postDataJSON());
    });
    const dialog = page.getByRole('dialog', { name: 'Other vendor' });
    const name = dialog.getByLabel('Vendor name');
    const save = dialog.getByRole('button', { name: 'Save vendor' });
    if (isMobile) {
      // The vendor trigger opens a kit list. Only the editable name field opens a keyboard.
      await vendor.tap();
      const options = page.locator('[data-choice-panel]');
      await expect(options).toBeVisible();
      await expect(options.locator('[role=option]:focus')).toBeVisible();
      expect(await page.evaluate(() => visualViewport?.scale)).toBe(1);
      await options.getByRole('option', { name: 'Other vendor…' }).tap();
      await name.tap();
      await expect(name).toBeFocused();
      await expect(name).toHaveCSS('font-size', '16px');
      expect(await page.evaluate(() => visualViewport?.scale)).toBe(1);
    } else {
      await vendor.selectOption({ label: 'Other vendor…' });
    }
    await expect(dialog).toContainText('1 × Display adapter');
    await expect(save).toBeDisabled();
    for (const bad of ['   ', 'TBD', 'Other vendor', 'x'.repeat(121), 'https://example.invalid', 'example.com', 'Password', 'Card number']) {
      await name.fill(bad);
      await expect(save).toBeDisabled();
      await expect(name).toHaveAttribute('aria-invalid', 'true');
    }
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(vendor).toHaveValue('');
    expect(writes).toHaveLength(0);
    const supplier = 'Maple Creek Audio';
    await vendor.selectOption({ label: 'Other vendor…' });
    await name.fill('  ' + supplier + '  ');
    await expect(save).toBeEnabled();
    if (isMobile) {
      const saveHeight = (await save.boundingBox())!.height;
      expect(saveHeight).toBeGreaterThanOrEqual(40);
      expect(saveHeight).toBeLessThanOrEqual(42);
    }
    await proof('vendor-form');
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(vendor).toHaveValue(supplier);
    expect(request.requestVersion).toEqual(expect.any(String));
    expect(writes).toEqual([{ vendor: supplier, expectedVendor: null, expectedRequestVersion: request.requestVersion }]);
    await openClient(page, list);
    await expect(vendor).toHaveValue(supplier);
    await proof('vendor-saved');
    expect((await db.query('select id, quantity, vendor from purchasing.requests where project_id=$1 order by quantity', [list])).rows)
      .toEqual([{ id: request.id, quantity: 1, vendor: supplier }, { id: expect.any(String), quantity: 4, vendor: 'Home Depot' }]);
    await vendor.selectOption('Best Buy');
    await expect(vendor).toHaveValue('Best Buy');
    await vendor.selectOption('');
    await expect(vendor).toHaveValue('');
    expect(writes).toHaveLength(3);
    expect(writes[2]).toMatchObject({ vendor: null, expectedVendor: 'Best Buy', expectedRequestVersion: expect.any(String) });
    await vendor.selectOption({ label: 'Other vendor…' });
    await name.fill(supplier);
    await db.query("update purchasing.requests set vendor='Best Buy', updated_at=now() where id=$1", [request.id]);
    const conflict = page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().endsWith('/requests/' + request.id));
    await save.click();
    expect((await conflict).status()).toBe(409);
    await expect(dialog).toContainText('This request changed');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(vendor).toHaveValue('Best Buy');
    await vendor.selectOption('');
    await expect(vendor).toHaveValue('');
    // A regular shortage can be partially covered even when the job still needs a purchase.
    await db.query(`insert into inventory.items (folder_id, name, quantity, category)
      select id, 'Cable ties', 1, 'equipment' from inventory.folders where location_id=$1 and name='Panels'`, [warehouse]);
    await openClient(page, list);
    const ties = card.getByRole('listitem').filter({ hasText: '3 × Cable ties' });
    await expect(ties).toContainText('1 free in stock. Reserve in Inventory.');
    await proof('partial');
    await page.emulateMedia({ colorScheme: 'dark' });
    for (const width of isMobile ? [393, 320] : [1440, 820]) {
      await page.setViewportSize({ width, height: 852 });
      expect(await card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    }
    await staging.click();
    await expect(page.getByLabel('Materials list')).toHaveValue(list);
    // A Purchasing viewer without the source modules still sees what needs checking.
    const viewer = await browser.newContext();
    const { rows: overrides } = await db.query(`insert into core.user_permission_overrides(user_id,module,level)
      select id, module, access::core.access_level from core.users
      cross join (values ('projects','none'),('inventory','none'),('purchasing','view')) m(module, access)
      where email='va@e2e.test' on conflict do nothing returning user_id, module`);
    try {
      const limited = await viewer.newPage();
      await login(limited, 'va@e2e.test');
      const readOnly = await openClient(limited, list);
      await expect(readOnly.getByTestId('stock-checks')).toContainText('0 free · 2 short');
      await expect(readOnly).toContainText('Vendor needed');
      await expect(readOnly).toContainText('Ask the project manager');
      await expect(readOnly.getByRole('link')).toHaveCount(0);
    } finally {
      await viewer.close();
      for (const row of overrides) await db.query('delete from core.user_permission_overrides where user_id=$1 and module=$2', [row.user_id, row.module]);
    }
  } finally {
    try {
      if (previous) await db.query("update projects.feature_settings set enabled=$1 where id='inventory_app'", [previous.enabled]);
      else await db.query("delete from projects.feature_settings where id='inventory_app'");
      await db.query('delete from purchasing.requests where project_id=$1', [list]);
      await db.query('delete from inventory.locations where id=$1', [warehouse]);
      await db.query('delete from projects.projects where id=$1', [list]);
      await db.query('delete from core.projects where id=$1', [job]);
      await db.query('delete from core.customers where id=$1', [client]);
    } finally { await db.end(); }
  }
});
