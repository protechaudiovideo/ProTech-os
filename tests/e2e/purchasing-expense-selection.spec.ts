import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('Business expenses prepares only the checked open requests after a vendor edit', async ({ page, isMobile }, info) => {
  const url = new URL(E2E_DB);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !url.pathname.endsWith('_e2e'))
    throw new Error('Business expense fixtures require a local E2E database.');
  const db = new pg.Client({ connectionString: E2E_DB });
  const labels = randomUUID(), cart = randomUUID(), flag = randomUUID(), closed = randomUUID();
  const ids = [labels, cart, flag, closed];
  await db.connect();
  try {
    await db.query(`insert into purchasing.requests
      (id, source, item_name, quantity, unit_cost_cents, is_sundry, vendor, status, created_at) values
      ($1, 'manual', 'Shipping labels', 2, 1250, true, 'Home Depot', 'open', now() - interval '3 minutes'),
      ($2, 'manual', 'Equipment cart', 1, null, false, null, 'open', now() - interval '2 minutes'),
      ($3, 'technician', 'Tool bag', 1, 1850, true, 'Home Depot', 'flagged', now() - interval '1 minute'),
      ($4, 'manual', 'Old clipboard', 1, 600, true, 'Home Depot', 'cancelled', now())`, ids);
    await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 940 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await login(page, 'admin@e2e.test');
    await page.goto('/purchasing');
    await page.getByRole('button', { name: 'Business expenses', exact: true }).click();
    const card = page.getByTestId('card-business-expenses');
    const pick = card.getByTestId('check-request-' + labels);
    const skip = card.getByTestId('check-request-' + cart);
    const prepare = card.getByTestId('button-prepare-business');
    await expect(pick).toBeChecked();
    await expect(skip).toBeChecked();
    await expect(card.getByTestId('row-request-' + closed)).toHaveCount(0);
    await expect(card.getByTestId('button-take-on-' + flag)).toBeVisible();
    await expect(card.getByTestId('check-request-' + flag)).toHaveCount(0);
    const count = await card.getByRole('checkbox').count();
    await skip.click();
    if (process.env.EXPENSE_SELECTION_PROOF) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: process.env.EXPENSE_SELECTION_PROOF + '/expenses-' + info.project.name + '.png',
        animations: 'disabled', scale: 'css' });
    }
    await expect(skip).not.toBeChecked();
    await expect(card).toContainText(`${count - 1} of ${count} selected`);
    for (const box of await card.getByRole('checkbox').all()) if (await box.isChecked()) await box.click();
    await expect(card).toContainText(`0 of ${count} selected`);
    await expect(prepare).toBeDisabled();
    await pick.click();
    const vendor = card.getByTestId('select-vendor-' + labels);
    await vendor.selectOption('Best Buy');
    await expect(vendor).toHaveValue('Best Buy');
    await expect(pick).toBeChecked();
    await expect(skip).not.toBeChecked();
    await expect(card).toContainText(`1 of ${count} selected`);
    await expect(prepare).toBeEnabled();
    if (isMobile) {
      const prepareHeight = (await prepare.boundingBox())!.height;
      expect(prepareHeight).toBeGreaterThanOrEqual(36);
      expect(prepareHeight).toBeLessThanOrEqual(40);
    }
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: isMobile ? 320 : 820, height: 852 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    const response = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/api/purchasing/orders/prepare'));
    await prepare.click();
    const prepared = await response;
    expect(prepared.request().postDataJSON()).toEqual({ requestIds: [labels] });
    expect(prepared.status()).toBe(201);
    const { orders } = await prepared.json();
    expect(orders).toMatchObject([{ vendor: 'Best Buy' }]);
    await expect(page).toHaveURL('/purchasing/orders/' + orders[0].id);
    const rows = await db.query('select id, status from purchasing.requests where id = any($1::uuid[])', [ids]);
    expect(Object.fromEntries(rows.rows.map(r => [r.id, r.status]))).toEqual({
      [labels]: 'on_order', [cart]: 'open', [flag]: 'flagged', [closed]: 'cancelled',
    });
  } finally {
    try {
      await db.query('delete from purchasing.orders where id in (select order_id from purchasing.requests where id = any($1::uuid[]))', [ids]);
      await db.query('delete from purchasing.requests where id = any($1::uuid[])', [ids]);
    } finally { await db.end(); }
  }
});
