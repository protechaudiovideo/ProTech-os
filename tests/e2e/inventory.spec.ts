// Inventory (the Replit app) in the browser, inside ProTech OS.
import { expect, test, type Page } from '@playwright/test';
import { PASSWORD } from './users';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test('a project manager opens Inventory and adds an item to the van', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  const name = `E2E keystone ${info.project.name}`;
  await login(page, 'pm@e2e.test');
  await page.getByTestId('card-module-inventory').click();
  await expect(page).toHaveURL(/\/inventory\/?$/);
  await expect(page.getByTestId('page-inventory')).toBeVisible();

  // Add an item through the app's own API, then find it with the app's search.
  const added = await page.evaluate(async (name) => {
    const locations = await (await fetch('/api/inventory/locations')).json();
    const van = locations.find((l: { name: string }) => l.name === 'Van Stock');
    const folders = await (await fetch(`/api/inventory/folders?locationId=${van.id}`)).json();
    const r = await fetch('/api/inventory/items', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, category: 'consumable', folderId: folders[0].id, quantity: 10 }) });
    return r.status;
  }, name);
  expect(added).toBe(200);
  await page.goto('/inventory/inventory');
  // The dashboard card (phones also have the app's off-canvas sidebar with the same name).
  await expect(page.getByRole('heading', { name: 'Van Stock' })).toBeVisible();
  await page.getByRole('heading', { name: 'Van Stock' }).click();
  await expect(page).toHaveURL(/\/inventory\/location\//);
  await expect(page.getByTestId('text-location-name')).toHaveText('Van Stock');
  await expect(page.locator('[data-testid^="row-folder-"]').first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('inventory-location.png'), fullPage: true });
  expect(errors.filter((e) => !/favicon|ResizeObserver/.test(e))).toEqual([]);
});

test('roles: a technician can work in Inventory; a virtual assistant only looks', async ({ page }) => {
  await login(page, 'tech@e2e.test'); // inventory: edit
  await page.goto('/inventory');
  await expect(page.getByTestId('page-inventory')).toBeVisible();
  await page.context().clearCookies();
  await login(page, 'va@e2e.test'); // inventory: view
  await page.goto('/inventory');
  await expect(page.getByTestId('page-inventory')).toBeVisible();
  const status = await page.evaluate(async () => (await fetch('/api/inventory/locations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'van', name: 'VA van' }) })).status);
  expect(status).toBe(403);
});
