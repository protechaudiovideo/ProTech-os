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

// ---------------------------------------------------------------------------------------------------------
// Feature tests for the browser-only behaviour in docs/features/inventory.md (Feature → test map). Desktop
// only: they use the desktop lock button and action bar; the phone layout is covered by the tests above.
// Each test makes its own folder in Warehouse through the app's API, so runs do not see each other's items.
// ---------------------------------------------------------------------------------------------------------
const RUN = Date.now().toString(36);
type Json = Record<string, any>;

async function api(page: Page, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  return page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(`/api/inventory${path}`, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, { method, path, body });
}

/** A new folder in Warehouse, plus items in it; returns the folder page's URL. */
async function folderWith(page: Page, label: string, items: Json[]) {
  const locations = (await api(page, 'GET', '/locations')).body as Json[];
  const warehouse = locations.find((l) => l.name === 'Warehouse')!;
  const folder = (await api(page, 'POST', '/folders', { locationId: warehouse.id, name: `${label} ${RUN}` })).body as Json;
  const made: Json[] = [];
  for (const item of items) {
    const r = await api(page, 'POST', '/items', { folderId: folder.id, category: 'device', quantity: 0, ...item });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    made.push(r.body);
  }
  return { warehouse, folder, items: made, url: `/inventory/location/${warehouse.slug}/${folder.slug}` };
}

async function openFolder(page: Page, url: string, folderName: string) {
  await page.goto(url);
  await expect(page.getByTestId('text-folder-name')).toHaveText(folderName);
}

test('INV-008/009: an admin sets a 30-second lock; unlocking enables editing with a countdown, and the folder locks again by itself', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Desktop lock button; one run is enough.');
  test.setTimeout(120_000);
  await login(page, 'admin@e2e.test');
  const { warehouse, folder, items: [item] } = await folderWith(page, 'Lock test', [{ name: `Lock Amp ${RUN}`, quantity: 2 }]);
  try {
    await page.goto('/inventory/settings');
    await page.getByTestId('select-lock-timeout').click();
    const saved = page.waitForResponse((r) => r.url().endsWith('/api/inventory/settings') && r.request().method() === 'PATCH');
    await page.getByRole('option', { name: '30 seconds' }).click();
    expect((await saved).status()).toBe(200);

    // Move inside the app (a reload would start from the default 90 s again).
    // Plan 5.11: the locations are on the Inventory tab (the app's second sidebar became tabs).
    await page.getByTestId('nav-inventory').click();
    await page.getByTestId(`card-location-${warehouse.id}`).first().click();
    await page.getByTestId(`text-folder-card-name-${folder.id}`).click();
    await expect(page.getByTestId('text-folder-name')).toHaveText(folder.name);
    const qty = page.getByTestId(`text-qty-${item!.id}`);
    await expect(qty).toBeDisabled(); // the app starts locked

    const toggle = page.getByTestId('button-edit-mode-toggle-desktop');
    await toggle.click();
    await expect(qty).toBeEnabled();
    await expect(page.getByTestId('desktop-action-bar')).toBeVisible();
    await expect(toggle).toContainText(/\b(30|29|28|27|26|25)s\b/);

    await expect(qty).toBeDisabled({ timeout: 45_000 });
    await expect(page.getByTestId('desktop-action-bar')).toHaveCount(0);
  } finally {
    await api(page, 'PATCH', '/settings', { lockTimeoutSeconds: 90 });
  }
});

test('INV-010/026: steppers and tap-to-type while unlocked save after a pause and leave one merged audit entry when the lock comes back', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Desktop lock button; one run is enough.');
  await login(page, 'tech@e2e.test');
  const { folder, items: [item, zero], url } = await folderWith(page, 'Stepper test', [{ name: `Stepper Amp ${RUN}`, quantity: 10 }, { name: `Zero Amp ${RUN}`, quantity: 0 }]);
  await openFolder(page, url, folder.name);
  const patches: string[] = [];
  page.on('request', (r) => { if (r.method() === 'PATCH' && r.url().endsWith(`/api/inventory/items/${item!.id}`)) patches.push(r.postData() ?? ''); });

  await page.getByTestId('button-edit-mode-toggle-desktop').click();
  const plus = page.getByTestId(`button-qty-plus-${item!.id}`);
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/inventory/items/${item!.id}`));
  await plus.click();
  await plus.click();
  await plus.click();
  await expect(page.getByTestId(`text-qty-${item!.id}`)).toHaveText('13');
  await saved; // one save after the 1.5 s pause
  await page.waitForTimeout(500);
  expect(patches).toHaveLength(1);
  expect(JSON.parse(patches[0]!)).toMatchObject({ quantity: 13, skipAuditLog: true, deferAlerts: true });

  // Tap the number to type one.
  await page.getByTestId(`text-qty-${item!.id}`).click();
  await page.getByTestId(`input-qty-${item!.id}`).fill('7');
  const typed = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/inventory/items/${item!.id}`));
  await page.getByTestId(`input-qty-${item!.id}`).press('Enter');
  await typed;
  await expect(page.getByTestId(`text-qty-${item!.id}`)).toHaveText('7');

  // Never below zero.
  await page.getByTestId(`button-qty-minus-${zero!.id}`).click();
  await expect(page.getByTestId(`text-qty-${zero!.id}`)).toHaveText('0');

  const flushed = page.waitForResponse((r) => r.url().endsWith('/api/inventory/audit-logs/flush'));
  await page.getByTestId('button-edit-mode-toggle-desktop').click();
  expect((await flushed).status()).toBe(200);
  const logs = ((await api(page, 'GET', '/audit-logs?entityType=item')).body as Json[]).filter((l) => l.entityId === item!.id);
  expect(logs.map((l) => l.action).sort()).toEqual(['created', 'updated']);
  expect(logs.find((l) => l.action === 'updated')!.afterValues).toEqual({ quantity: 7 });
  expect((await api(page, 'GET', `/items/${item!.id}`)).body.quantity).toBe(7);
});

test('INV-027: tapping a sundry’s status badge while unlocked cycles it to the next status', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Desktop lock button; one run is enough.');
  await login(page, 'tech@e2e.test');
  const { folder, items: [tape], url } = await folderWith(page, 'Status test', [{ name: `Status Tape ${RUN}`, category: 'consumable', consumableStatus: 'good' }]);
  await openFolder(page, url, folder.name);
  const badge = page.getByTestId(`button-status-${tape!.id}`);
  await badge.click(); // locked: nothing happens
  await expect(badge).toHaveText('good');
  await page.getByTestId('button-edit-mode-toggle-desktop').click();
  await expect(page.getByTestId('button-edit-mode-toggle-desktop')).toHaveClass(/bg-sky-500/); // unlocked
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/inventory/items/${tape!.id}`));
  await badge.click();
  await saved;
  await expect(badge).toHaveText('mid');
  expect((await api(page, 'GET', `/items/${tape!.id}`)).body.consumableStatus).toBe('mid');
});

test('INV-021/041: A–Z or manual order per folder, remembered after a reload, and the search box filters the folder’s items', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'One run is enough.');
  await login(page, 'tech@e2e.test');
  const { folder, url } = await folderWith(page, 'Sort test', [
    { name: `Bravo Bracket ${RUN}`, sortOrder: 0 }, { name: `Alpha Anchor ${RUN}`, sortOrder: 1 }, { name: `Charlie Clip ${RUN}`, sortOrder: 2 },
  ]);
  await openFolder(page, url, folder.name);
  const names = page.locator('[data-testid^="text-name-"]');
  const sort = page.getByTestId('button-sort-toggle');
  await expect(sort).toContainText('Manual');
  await expect(names).toContainText([`Bravo Bracket ${RUN}`, `Alpha Anchor ${RUN}`, `Charlie Clip ${RUN}`]);
  await sort.click();
  await expect(sort).toContainText('A-Z');
  await expect(names).toContainText([`Alpha Anchor ${RUN}`, `Bravo Bracket ${RUN}`, `Charlie Clip ${RUN}`]);
  await page.reload();
  await expect(page.getByTestId('button-sort-toggle')).toContainText('A-Z');
  await expect(names).toContainText([`Alpha Anchor ${RUN}`, `Bravo Bracket ${RUN}`, `Charlie Clip ${RUN}`]);

  await page.getByTestId('input-folder-search').fill('brav');
  await expect(names).toHaveCount(1);
  await expect(names).toContainText([`Bravo Bracket ${RUN}`]);
  await page.getByTestId('button-clear-folder-search').click();
  await expect(names).toHaveCount(3);
  await page.getByTestId('button-sort-toggle').click(); // back to manual for this folder
  await expect(page.getByTestId('button-sort-toggle')).toContainText('Manual');
});

test('INV-030/031: while unlocked, tapping rows selects them; the selection bar offers move, delete and batch edit, and batch edit sets the quantity', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Desktop action bar; one run is enough.');
  await login(page, 'tech@e2e.test');
  const { folder, items: [a, b], url } = await folderWith(page, 'Select test', [{ name: `Select One ${RUN}`, quantity: 1 }, { name: `Select Two ${RUN}`, quantity: 2 }]);
  await openFolder(page, url, folder.name);
  await page.getByTestId('button-edit-mode-toggle-desktop').click();
  await expect(page.getByTestId('desktop-nav-move')).toContainText('Move (0)');
  await page.getByTestId(`text-name-${a!.id}`).click();
  await page.getByTestId(`text-name-${b!.id}`).click();
  await expect(page.getByTestId('desktop-nav-move')).toContainText('Move (2)');
  await expect(page.getByTestId('desktop-nav-delete')).toContainText('Delete (2)');
  await expect(page.getByText('2 items selected')).toBeVisible();

  await page.getByTestId('button-batch-edit').click();
  await page.getByTestId('radio-qty-set').click();
  await page.getByTestId('input-qty-value').fill('6');
  const applied = page.waitForResponse((r) => r.url().endsWith('/api/inventory/items/batch') && r.request().method() === 'POST');
  await page.getByTestId('button-batch-apply').click();
  expect((await applied).status()).toBe(200);
  await expect(page.getByTestId(`text-qty-${a!.id}`)).toHaveText('6');
  await expect(page.getByTestId(`text-qty-${b!.id}`)).toHaveText('6');
});

test('INV-024: adding an item from a folder page with the + button puts it in that folder', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Desktop add button; one run is enough.');
  await login(page, 'tech@e2e.test');
  const { folder, url } = await folderWith(page, 'Add test', []);
  await openFolder(page, url, folder.name);
  await page.getByTestId('button-edit-mode-toggle-desktop').click();
  await page.getByTestId('button-add-new-desktop').click();
  const name = `Added Router ${RUN.toUpperCase()}`; // the form capitalizes each word
  await page.getByTestId('input-item-name').fill(name);
  await page.getByTestId('input-quantity').fill('4');
  const created = page.waitForResponse((r) => r.url().endsWith('/api/inventory/items') && r.request().method() === 'POST');
  await page.getByTestId('button-save-item').click();
  const body = await (await created).json();
  expect(body).toMatchObject({ name, folderId: folder.id, quantity: 4, category: 'device' });
  await expect(page.getByTestId(`text-name-${body.id}`)).toHaveText(name);
});

test('INV-044/045: the Low Stock page lists low items with a restock suggestion, and Dismiss takes one off', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'The item list is the desktop layout; phones show per-location links.');
  await login(page, 'tech@e2e.test');
  const { items: [tape, amp] } = await folderWith(page, 'Low test', [
    { name: `Empty Tape ${RUN}`, category: 'consumable', consumableStatus: 'empty' }, { name: `Gone Amp ${RUN}`, category: 'device', quantity: 0 },
  ]);
  await page.goto('/inventory/low-stock');
  await expect(page.getByTestId('card-summary-total')).toBeVisible();
  await expect(page.getByTestId(`card-low-stock-item-${tape!.id}`)).toContainText('Urgent: Restock immediately');
  await expect(page.getByTestId(`card-low-stock-item-${amp!.id}`)).toContainText('No units available - check warehouse or order');
  await page.getByTestId(`button-dismiss-${amp!.id}`).click();
  await expect(page.getByTestId(`card-low-stock-item-${amp!.id}`)).toHaveCount(0);
  expect((await api(page, 'GET', `/items/${amp!.id}`)).body.lowStockDismissed).toBe(true);
});

test('INV-053/054: the activity log shows who changed what, and exports a CSV', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'One run is enough.');
  await login(page, 'tech@e2e.test');
  const { items: [item] } = await folderWith(page, 'Log test', [{ name: `Logged Amp ${RUN}`, quantity: 1 }]);
  await page.goto('/inventory/logs');
  const card = page.locator('[data-testid^="card-log-"]').filter({ hasText: item!.name });
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Terry Tech');
  const download = page.waitForEvent('download');
  await page.getByTestId('button-export-csv').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^audit-logs-\d{4}-\d\d-\d\d\.csv$/);
});

test('INV-038: search finds items, filters by category, and keeps the query after a reload', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'The phone bottom bar drives search there; one run is enough.');
  await login(page, 'tech@e2e.test');
  const token = `Zebra${RUN}`;
  const { items: [cam, wire] } = await folderWith(page, 'Search test', [{ name: `${token} Cam`, quantity: 1 }, { name: `${token} Wire`, category: 'wire', wireLengthFt: '100' }]);
  await page.goto('/inventory');
  await page.getByTestId('page-inventory').getByTestId('input-search').fill(token);
  await expect(page.getByTestId(`text-name-${cam!.id}`)).toBeVisible();
  await expect(page.getByTestId(`text-name-${wire!.id}`)).toBeVisible();
  await page.getByTestId('button-filters').click();
  await page.getByTestId('select-filter-category').click();
  await page.getByRole('option', { name: 'Wire', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId(`text-name-${cam!.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`text-name-${wire!.id}`)).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('page-inventory').getByTestId('input-search')).toHaveValue(token);
});

// BUG (INV-006/INV-088, changed: ProTech OS replaces the app's user admin and MCP tokens): the Settings page still
// shows the app's User Management card (client/src/pages/inventory-app/pages/settings.tsx:878-1000, "Add User",
// role select, delete) and its MCP Access card (settings.tsx:338 and :361, mcp-access-card.tsx). Their routes
// (POST/PATCH/DELETE /api/inventory/users, /api/inventory/mcp/tokens) were removed, so every action there fails
// with 404. Fix: drop both cards (or replace them with a link to ProTech OS Admin → Users and → Bot tokens).
test('INV-006/088 (changed): Settings offers no user or MCP-token controls that ProTech OS removed', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'One run is enough.');
  await login(page, 'admin@e2e.test');
  await page.goto('/inventory/settings');
  await expect(page.getByTestId('select-lock-timeout')).toBeVisible();
  await expect(page.getByTestId('button-create-user')).toHaveCount(0);
  await expect(page.getByTestId('card-mcp-access')).toHaveCount(0);
});
