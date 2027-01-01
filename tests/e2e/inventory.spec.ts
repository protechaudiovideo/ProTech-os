// Inventory (the Replit app) in the browser, inside ProTech OS.
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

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

test('Add Item exposes both disclosures and keeps their controls in the keyboard order', async ({ page, isMobile }) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/inventory');
  const add = page.getByTestId(isMobile ? 'button-add-new' : 'button-add-new-desktop');
  await expect(add).toBeVisible();
  const box = (await add.boundingBox())!;
  expect(box.width).toBe(box.height);
  await add.click();
  const path = page.getByTestId('button-path-breadcrumb');
  const optional = page.getByTestId('button-toggle-optional-fields');

  for (const [toggle, first] of [[path, 'select-add-location'], [optional, 'toggle-low-stock']] as const) {
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId(first)).toBeHidden();
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId(first)).toBeEnabled();
    const panel = await toggle.getAttribute('aria-controls');
    expect(panel).toBeTruthy();
    await expect(page.locator(`[id="${panel}"]`).getByTestId(first)).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId(first)).toBeFocused();
    await toggle.press('Space');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId(first)).toBeHidden();
  }

  await path.focus();
  for (const next of ['input-item-name', 'select-category', 'input-quantity', 'select-condition', 'button-toggle-optional-fields']) {
    await page.keyboard.press('Tab');
    await expect(page.getByTestId(next)).toBeFocused();
  }
  await page.keyboard.press('Escape');
  await expect(path).toBeHidden();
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
// only: they use the desktop select button and action bar; the phone layout is covered by the tests above.
// There is no edit lock any more (cut list A3, Dec 14 2026): editing follows the person's Inventory role.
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

test('INV-008 (changed: no edit lock): a technician edits stock straight away and organizes folders in select mode; a virtual assistant sees no edit controls', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'One run is enough.');
  await login(page, 'tech@e2e.test');
  const { warehouse, folder, items: [item], url } = await folderWith(page, 'Role edit test', [{ name: `Role Amp ${RUN}`, quantity: 2 }]);
  // A plain tap on a folder opens it; renaming and deleting folders wait for select mode.
  await page.goto(`/inventory/location/${warehouse.slug}`);
  await expect(page.getByTestId(`button-delete-folder-${folder.id}`)).toHaveCount(0);
  await page.getByTestId('button-select-mode-desktop').click();
  await expect(page.getByTestId(`button-delete-folder-${folder.id}`)).toBeVisible();
  await page.getByTestId('button-select-mode-desktop').click();
  await page.getByTestId(`text-folder-card-name-${folder.id}`).click();
  await expect(page.getByTestId('text-folder-name')).toHaveText(folder.name);
  await expect(page.getByTestId(`text-qty-${item!.id}`)).toBeEnabled();
  await expect(page.getByTestId(`button-qty-plus-${item!.id}`)).toBeVisible();
  await expect(page.getByTestId('button-add-new-desktop')).toBeVisible();
  await expect(page.getByTestId('button-edit-mode-toggle-desktop')).toHaveCount(0);
  await expect(page.getByTestId('desktop-action-bar')).toHaveCount(0); // select mode is off until asked for

  await page.context().clearCookies();
  await login(page, 'va@e2e.test');
  await openFolder(page, url, folder.name);
  await expect(page.getByTestId(`text-qty-${item!.id}`)).toBeDisabled();
  await expect(page.getByTestId('button-add-new-desktop')).toHaveCount(0);
  await expect(page.getByTestId('button-select-mode-desktop')).toHaveCount(0);
});

test('INV-010/026: steppers and tap-to-type save after a pause, each save audited at once', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'One run is enough.');
  await login(page, 'tech@e2e.test');
  const { folder, items: [item, zero], url } = await folderWith(page, 'Stepper test', [{ name: `Stepper Amp ${RUN}`, quantity: 10 }, { name: `Zero Amp ${RUN}`, quantity: 0 }]);
  await openFolder(page, url, folder.name);
  const patches: string[] = [];
  page.on('request', (r) => { if (r.method() === 'PATCH' && r.url().endsWith(`/api/inventory/items/${item!.id}`)) patches.push(r.postData() ?? ''); });

  const plus = page.getByTestId(`button-qty-plus-${item!.id}`);
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/inventory/items/${item!.id}`));
  await plus.click();
  await plus.click();
  await plus.click();
  await expect(page.getByTestId(`text-qty-${item!.id}`)).toHaveText('13');
  await saved; // one save after the 1.5 s pause
  await page.waitForTimeout(500);
  expect(patches).toHaveLength(1);
  expect(JSON.parse(patches[0]!)).toEqual({ quantity: 13 });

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

  const logs = ((await api(page, 'GET', '/audit-logs?entityType=item')).body as Json[]).filter((l) => l.entityId === item!.id);
  expect(logs.map((l) => l.action).sort()).toEqual(['created', 'updated', 'updated']);
  expect(logs.filter((l) => l.action === 'updated').map((l) => l.afterValues)).toEqual(expect.arrayContaining([{ quantity: 13 }, { quantity: 7 }]));
  expect((await api(page, 'GET', `/items/${item!.id}`)).body.quantity).toBe(7);
});

test('INV-027: a sundry’s stock status cycles by click and keyboard', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'One run is enough.');
  await login(page, 'tech@e2e.test');
  const { folder, items: [tape], url } = await folderWith(page, 'Status test', [{ name: `Status Tape ${RUN}`, category: 'consumable', consumableStatus: 'good' }]);
  await openFolder(page, url, folder.name);
  const badge = page.getByTestId(`button-status-${tape!.id}`);
  await expect(badge).toHaveText('good');
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/inventory/items/${tape!.id}`));
  await badge.click();
  await saved;
  await expect(badge).toHaveText('mid');
  expect((await api(page, 'GET', `/items/${tape!.id}`)).body.consumableStatus).toBe('mid');

  // Reach the stock control in the row's natural tab order, without forcing focus onto it.
  await page.getByTestId(`button-item-menu-${tape!.id}`).focus();
  await page.keyboard.press('Tab');
  await expect(badge).toBeFocused();
  await expect(badge).toHaveRole('button');
  await expect(badge).toHaveAccessibleName(/mid.*change stock to low/i);
  await page.keyboard.press('Space');
  await expect(badge).toHaveText('low');
  expect((await api(page, 'GET', `/items/${tape!.id}`)).body.consumableStatus).toBe('low');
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
  await page.getByTestId('button-clear-folder-search').press('Enter');
  await expect(page.getByTestId('input-folder-search')).toBeFocused();
  await expect(names).toHaveCount(3);
  await page.getByTestId('button-sort-toggle').click(); // back to manual for this folder
  await expect(page.getByTestId('button-sort-toggle')).toContainText('Manual');
});

test('INV-030/031: in select mode, tapping rows selects them; the selection bar offers move, delete and batch edit, and batch edit sets the quantity', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Desktop action bar; one run is enough.');
  await login(page, 'tech@e2e.test');
  const { folder, items: [a, b], url } = await folderWith(page, 'Select test', [{ name: `Select One ${RUN}`, quantity: 1 }, { name: `Select Two ${RUN}`, quantity: 2 }]);
  await openFolder(page, url, folder.name);
  await page.getByTestId('button-select-mode-desktop').click();
  await expect(page.getByTestId('button-select-mode-desktop')).toHaveAttribute('aria-pressed', 'true');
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

  // Leaving select mode drops the selection and the bar.
  await page.getByTestId('button-select-mode-desktop').click();
  await expect(page.getByTestId('desktop-action-bar')).toHaveCount(0);
  await expect(page.getByText('2 items selected')).toHaveCount(0);
});

test('INV-024: adding an item from a folder page with the + button puts it in that folder', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Desktop add button; one run is enough.');
  await login(page, 'tech@e2e.test');
  const { folder, url } = await folderWith(page, 'Add test', []);
  await openFolder(page, url, folder.name);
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
  await page.getByTestId('page-toolbar').getByTestId('input-search').fill(token);
  await expect(page.getByTestId(`text-name-${cam!.id}`)).toBeVisible();
  await expect(page.getByTestId(`text-name-${wire!.id}`)).toBeVisible();
  await page.getByTestId('button-filters').click();
  await page.getByTestId('select-filter-category').click();
  await page.getByRole('option', { name: 'Wire', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId(`text-name-${cam!.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`text-name-${wire!.id}`)).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('page-toolbar').getByTestId('input-search')).toHaveValue(token);
});

test('Inventory search keeps the location ID in the request and the location name in the filter', async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 700 });
  await login(page, 'tech@e2e.test');
  await page.goto('/inventory?location=all');
  await page.getByTestId('button-filters').click();
  await page.getByTestId('select-filter-location').click();
  const filtered = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === '/api/inventory/items/search' && url.searchParams.has('locationId');
  });
  await page.getByRole('option', { name: 'Warehouse', exact: true }).click();
  const locationId = new URL((await filtered).url()).searchParams.get('locationId');
  await page.getByTestId('button-show-results').click();
  // The location tab is the persistent filter. All stock clears it by keyboard or touch.
  const tab = page.getByTestId('stock-location-' + locationId);
  await expect(tab).toHaveText('Warehouse');
  await expect(tab).toHaveAttribute('aria-current', 'page');
  await expect(tab).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => sessionStorage.getItem('search:location'))).toBe(locationId);
  await page.reload();
  await expect(tab).toHaveAttribute('aria-current', 'page');
  await page.getByTestId('stock-location-all').press('Enter');
  await expect(tab).not.toHaveAttribute('aria-current', 'page');
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('search:location'))).toBe('all');
});

// INV-006/INV-088 (changed): ProTech OS replaces the app's user admin and MCP tokens, so Settings links there.
// Cut list A1/A2/A3/A9 (Dec 14 2026) also took out the Slack, SMS, Product Catalog and Lock Timeout cards.
test('INV-006/088 (changed): Settings offers no user, MCP-token, Slack, SMS, catalog or lock controls', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'One run is enough.');
  await login(page, 'admin@e2e.test');
  await page.goto('/inventory/settings');
  await expect(page.getByTestId('card-protech-users')).toBeVisible();
  await expect(page.getByTestId('button-export-csv')).toBeVisible();
  await expect(page.getByTestId('button-create-user')).toHaveCount(0);
  await expect(page.getByTestId('card-mcp-access')).toHaveCount(0);
  for (const id of ['select-lock-timeout', 'switch-slack-enabled', 'switch-sms-enabled', 'button-upload-csv']) await expect(page.getByTestId(id)).toHaveCount(0);
});
