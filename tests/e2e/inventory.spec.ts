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
  // Home lists each location's folders (D-45 redesign: the old /inventory/inventory overview lands on home).
  await page.goto('/inventory/inventory');
  await expect(page).toHaveURL(/\/inventory\/?$/);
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
// only unless said otherwise (one run is enough); the phone layout has its own test at the end.
// There is no edit lock any more (cut list A3, Dec 14 2026): editing follows the person's Inventory role.
// D-45 redesign: rows open the item page, where the quantity steppers, tap-to-type and status are; select mode is
// the header's Select button with a bottom action bar; "Add item" is the header's primary button (+ on phones).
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
  await page.getByTestId('button-select-mode').click();
  await expect(page.getByTestId(`button-delete-folder-${folder.id}`)).toBeVisible();
  await expect(page.getByTestId(`button-folder-${folder.id}-up`)).toBeVisible();
  await page.getByTestId('button-select-mode').click();
  await page.getByTestId(`text-folder-card-name-${folder.id}`).click();
  await expect(page.getByTestId('text-folder-name')).toHaveText(folder.name);
  await expect(page.getByTestId('button-add-item')).toBeVisible();
  await expect(page.getByTestId('button-edit-mode-toggle-desktop')).toHaveCount(0);
  await expect(page.getByTestId('select-bar')).toHaveCount(0); // select mode is off until asked for
  // The row opens the item page, where the steppers are live at once.
  await page.getByTestId(`row-item-${item!.id}`).click();
  await expect(page).toHaveURL(new RegExp(`/inventory/item/${item!.id}$`));
  await expect(page.getByTestId(`text-qty-${item!.id}`)).toBeEnabled();
  await expect(page.getByTestId(`button-qty-plus-${item!.id}`)).toBeVisible();
  await expect(page.getByTestId('button-edit-item')).toBeVisible();

  await page.context().clearCookies();
  await login(page, 'va@e2e.test');
  await openFolder(page, url, folder.name);
  await expect(page.getByTestId('button-add-item')).toHaveCount(0);
  await expect(page.getByTestId('button-select-mode')).toHaveCount(0);
  await page.getByTestId(`row-item-${item!.id}`).click();
  await expect(page.getByTestId(`text-qty-${item!.id}`)).toBeDisabled();
  await expect(page.getByTestId(`button-qty-plus-${item!.id}`)).toHaveCount(0);
  await expect(page.getByTestId('button-edit-item')).toHaveCount(0);
});

test('INV-010/026: the item page’s steppers and tap-to-type save after a pause, each save audited at once', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'One run is enough.');
  await login(page, 'tech@e2e.test');
  const { folder, items: [item, zero], url } = await folderWith(page, 'Stepper test', [{ name: `Stepper Amp ${RUN}`, quantity: 10 }, { name: `Zero Amp ${RUN}`, quantity: 0 }]);
  await openFolder(page, url, folder.name);
  await page.getByTestId(`row-item-${item!.id}`).click();
  await expect(page.getByTestId('text-item-name')).toHaveText(item!.name);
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

  // Each save shows in the item's history straight away.
  await expect(page.getByTestId('timeline-history')).toContainText('Quantity 13 → 7');

  // Never below zero.
  await page.goto(`/inventory/item/${zero!.id}`);
  await page.getByTestId(`button-qty-minus-${zero!.id}`).click();
  await expect(page.getByTestId(`text-qty-${zero!.id}`)).toHaveText('0');

  const logs = ((await api(page, 'GET', '/audit-logs?entityType=item')).body as Json[]).filter((l) => l.entityId === item!.id);
  expect(logs.map((l) => l.action).sort()).toEqual(['created', 'updated', 'updated']);
  expect(logs.filter((l) => l.action === 'updated').map((l) => l.afterValues)).toEqual(expect.arrayContaining([{ quantity: 13 }, { quantity: 7 }]));
  expect((await api(page, 'GET', `/items/${item!.id}`)).body.quantity).toBe(7);
});

test('INV-027: on the item page, tapping a sundry’s status cycles it to the next status', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'One run is enough.');
  await login(page, 'tech@e2e.test');
  const { folder, items: [tape], url } = await folderWith(page, 'Status test', [{ name: `Status Tape ${RUN}`, category: 'consumable', consumableStatus: 'good' }]);
  await openFolder(page, url, folder.name);
  await expect(page.getByTestId(`badge-status-${tape!.id}`)).toHaveText('Good');
  await page.getByTestId(`row-item-${tape!.id}`).click();
  const badge = page.getByTestId(`button-status-${tape!.id}`);
  await expect(badge).toHaveText('Good');
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/inventory/items/${tape!.id}`));
  await badge.click();
  await saved;
  await expect(badge).toHaveText('Mid');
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

test('INV-030/031: in select mode, tapping rows selects them; the bottom action bar offers move, delete and batch edit, and batch edit sets the quantity', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'One run is enough; the phone test covers the bar on a phone.');
  await login(page, 'tech@e2e.test');
  const { folder, items: [a, b], url } = await folderWith(page, 'Select test', [{ name: `Select One ${RUN}`, quantity: 1 }, { name: `Select Two ${RUN}`, quantity: 2 }]);
  await openFolder(page, url, folder.name);
  await page.getByTestId('button-select-mode').click();
  await expect(page.getByTestId('button-select-mode')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('select-bar-move')).toBeDisabled();
  await expect(page.getByTestId('select-bar-delete')).toBeDisabled();
  await page.getByTestId(`text-name-${a!.id}`).click();
  await expect(page).toHaveURL(new RegExp(`${folder.slug}$`)); // a tap picks the row instead of opening it
  await page.getByTestId(`text-name-${b!.id}`).click();
  await expect(page.getByTestId(`row-item-${a!.id}`)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('select-bar-move')).toBeEnabled();
  await expect(page.getByTestId('select-bar-delete')).toBeEnabled();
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
  await page.getByTestId('button-select-mode').click();
  await expect(page.getByTestId('select-bar')).toHaveCount(0);
  await expect(page.getByText('2 items selected')).toHaveCount(0);
});

test('INV-024: adding an item from a folder page with Add item puts it in that folder', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'The header’s Add item button (phones use the + button); one run is enough.');
  await login(page, 'tech@e2e.test');
  const { folder, url } = await folderWith(page, 'Add test', []);
  await openFolder(page, url, folder.name);
  await page.getByTestId('button-add-item').click();
  const name = `Added Router ${RUN.toUpperCase()}`; // the form capitalizes each word
  await page.getByTestId('input-item-name').fill(name);
  await page.getByTestId('input-quantity').fill('4');
  const created = page.waitForResponse((r) => r.url().endsWith('/api/inventory/items') && r.request().method() === 'POST');
  await page.getByTestId('button-save-item').click();
  const body = await (await created).json();
  expect(body).toMatchObject({ name, folderId: folder.id, quantity: 4, category: 'device' });
  await expect(page.getByTestId(`text-name-${body.id}`)).toHaveText(name);
});

test('INV-044/045: the Low Stock page lists low items by location with a restock suggestion, and Dismiss on the item page takes one off', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'One run is enough.');
  await login(page, 'tech@e2e.test');
  const { items: [tape, amp] } = await folderWith(page, 'Low test', [
    { name: `Empty Tape ${RUN}`, category: 'consumable', consumableStatus: 'empty' }, { name: `Gone Amp ${RUN}`, category: 'device', quantity: 0 },
  ]);
  await page.goto('/inventory/low-stock');
  await expect(page.getByTestId('card-summary-total')).toBeVisible();
  await expect(page.getByTestId(`card-low-stock-item-${tape!.id}`)).toContainText('Urgent: Restock immediately');
  await expect(page.getByTestId(`card-low-stock-item-${amp!.id}`)).toContainText('No units available - check warehouse or order');
  await expect(page.getByTestId(`card-low-stock-item-${amp!.id}`)).toContainText('Out');
  // By location too: the Warehouse page lists the same items.
  await page.getByTestId('section-location-warehouse').getByTestId(/^button-location-low-stock-/).click();
  await expect(page).toHaveURL(/\/inventory\/low-stock\/[^/]+$/);
  await expect(page.getByTestId(`card-low-stock-item-${tape!.id}`)).toBeVisible();
  await page.getByTestId(`card-low-stock-item-${amp!.id}`).click();
  await expect(page.getByTestId('badge-item-stock')).toHaveText('Out of stock');
  const dismissed = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/inventory/items/${amp!.id}`));
  await page.getByTestId(`button-dismiss-${amp!.id}`).click();
  await dismissed;
  await expect(page.getByTestId(`button-undismiss-${amp!.id}`)).toBeVisible();
  expect((await api(page, 'GET', `/items/${amp!.id}`)).body.lowStockDismissed).toBe(true);
  await page.goto('/inventory/low-stock');
  await expect(page.getByTestId(`card-low-stock-item-${tape!.id}`)).toBeVisible();
  await expect(page.getByTestId(`card-low-stock-item-${amp!.id}`)).toHaveCount(0);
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
  test.skip(info.project.name !== 'desktop', 'One run is enough.');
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
  await expect(page.getByTestId(`text-name-${wire!.id}`)).toBeVisible();
  await expect(page.getByTestId(`text-name-${cam!.id}`)).toHaveCount(0);
  // A result opens the item's own page.
  await page.getByTestId(`row-item-${wire!.id}`).click();
  await expect(page.getByTestId('text-item-name')).toHaveText(`${token} Wire`);
  await expect(page.getByTestId(`text-length-${wire!.id}`)).toHaveText('100 ft');
});

test('INV-015/020/030 (changed: select mode): folders are renamed, recoloured, reordered and deleted in select mode, and Up moves a picked item', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'One run is enough.');
  await login(page, 'tech@e2e.test');
  const { warehouse, folder, items: [first, second] } = await folderWith(page, 'Organize test', [{ name: `Organize First ${RUN}`, sortOrder: 0 }, { name: `Organize Second ${RUN}`, sortOrder: 1 }]);
  const spare = (await api(page, 'POST', '/folders', { locationId: warehouse.id, name: `Spare folder ${RUN}` })).body as Json;
  const order = async () => ((await api(page, 'GET', `/folders?locationId=${warehouse.id}`)).body as Json[]).sort((a, b) => a.sortOrder - b.sortOrder).map((f) => f.id);
  await page.goto(`/inventory/location/${warehouse.slug}`);
  await page.getByTestId('button-select-mode').click();

  // Rename: tap the name, type, Enter.
  const renamed = `Organized ${RUN}`;
  await page.getByTestId(`text-folder-card-name-${folder.id}`).click();
  await page.getByTestId(`input-folder-card-name-${folder.id}`).fill(renamed);
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/inventory/folders/${folder.id}`));
  await page.getByTestId(`input-folder-card-name-${folder.id}`).press('Enter');
  await saved;
  await expect(page.getByTestId(`text-folder-card-name-${folder.id}`)).toContainText(renamed);

  // Recolour: tap the icon, pick green.
  await page.getByTestId(`button-folder-card-icon-${folder.id}`).click();
  const coloured = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/inventory/folders/${folder.id}`));
  await page.getByTestId('picker-color-green').click();
  await coloured;
  await page.keyboard.press('Escape');
  expect((await api(page, 'GET', `/folders/${folder.id}`)).body.iconColor).toBe('#22c55e');

  // Reorder: the spare folder moves up one place.
  const before = await order();
  const reordered = page.waitForResponse((r) => r.url().endsWith('/api/inventory/folders/reorder'));
  await page.getByTestId(`button-folder-${spare.id}-up`).click();
  await reordered;
  await expect.poll(async () => (await order()).indexOf(spare.id)).toBe(before.indexOf(spare.id) - 1);

  // Delete, after a confirm that names the folder.
  await page.getByTestId(`button-delete-folder-${spare.id}`).click();
  await expect(page.getByRole('dialog')).toContainText(`Spare folder ${RUN}`);
  await page.getByTestId('button-confirm-delete').click();
  await expect(page.getByTestId(`row-folder-${spare.id}`)).toHaveCount(0);
  expect((await api(page, 'GET', `/folders/${spare.id}`)).status).toBe(404);
  await page.getByTestId('button-select-mode').click();

  // Manual order of items: pick the second item and move it up.
  await page.goto(`/inventory/location/${warehouse.slug}/${folder.id}`); // the rename gave the folder a new slug
  const names = page.locator('[data-testid^="text-name-"]');
  await expect(names).toContainText([first!.name, second!.name]);
  await page.getByTestId('button-select-mode').click();
  await page.getByTestId(`row-item-${second!.id}`).click();
  const moved = page.waitForResponse((r) => r.url().endsWith(`/api/inventory/folders/${folder.id}/reorder-contents`));
  await page.getByTestId('select-bar-up').click();
  await moved;
  await expect(names).toContainText([second!.name, first!.name]);
});

test('INV-028/029/033/051: the item page adds and removes a photo, shows stock by location and history, duplicates and deletes', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'One run is enough.');
  await login(page, 'tech@e2e.test');
  const { folder, items: [cam], url } = await folderWith(page, 'Item page test', [{ name: `Item Page Cam ${RUN}`, quantity: 5, cost: '120.00', variantLabel: 'IPC-T54' }]);
  await page.goto(`/inventory/item/${cam!.id}`);
  await expect(page.getByTestId('text-item-name')).toHaveText(cam!.name);
  await expect(page.getByTestId('detail-part-or-model')).toHaveText('IPC-T54');
  await expect(page.getByTestId('detail-cost')).toHaveText('$120.00');
  await expect(page.getByTestId('timeline-history')).toContainText('Added');

  // Photo: choose a file, then remove it.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const uploaded = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(`/api/inventory/items/${cam!.id}/image`));
  await page.getByTestId('input-photo-file').setInputFiles({ name: 'cam.png', mimeType: 'image/png', buffer: png });
  expect((await uploaded).status()).toBe(200);
  await expect(page.getByTestId('img-item-photo')).toBeVisible();
  expect((await api(page, 'GET', `/items/${cam!.id}`)).body.imageUrl).toMatch(/^\/uploads\//);
  await page.getByTestId('button-remove-photo').click();
  await expect(page.getByTestId('img-item-photo')).toHaveCount(0);
  await expect(page.getByTestId('timeline-history')).toContainText('Photo removed');

  // Duplicate: the copy opens, and both show under Stock by location.
  await page.getByTestId('button-item-menu').click();
  await page.getByTestId('menu-duplicate').click();
  await expect(page).not.toHaveURL(new RegExp(`/item/${cam!.id}$`));
  const copyId = page.url().split('/').pop()!;
  await expect(page.getByTestId('band-stock').locator('[data-testid^="row-stock-"]')).toHaveCount(2);
  await expect(page.getByTestId(`row-stock-${cam!.id}`)).toBeVisible();

  // Delete the copy after a confirm; back in the folder, only the original is left.
  await page.getByTestId('button-item-menu').click();
  await page.getByTestId('menu-delete').click();
  await page.getByTestId('button-confirm-delete').click();
  await expect(page.getByTestId('text-folder-name')).toHaveText(folder.name);
  await expect(page.getByTestId(`row-item-${copyId}`)).toHaveCount(0);
  await expect(page.getByTestId(`row-item-${cam!.id}`)).toBeVisible();
  expect(page.url()).toContain(url);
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

// D-45 redesign on a phone: the module's own floating bar is gone. "Add item" is the shell's + button, a row opens the
// item page whose steppers are big enough for gloves (44px or more), and Select docks the bulk-action bar above the
// tab bar. The desktop tests above cover each feature; this one covers where things sit on a phone.
test('phone (D-45): + adds an item, a row opens the item page with 44px steppers, and Select docks its bar above the tab bar', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'The phone layout.');
  await login(page, 'tech@e2e.test');
  const { folder, items: [amp], url } = await folderWith(page, 'Phone test', [{ name: `Phone Amp ${RUN}`, quantity: 3 }]);
  await openFolder(page, url, folder.name);
  await expect(page.locator('[data-floating-bar]')).toHaveCount(0);
  await expect(page.getByTestId('button-add-item')).toBeHidden(); // the desktop button
  await expect(page.getByTestId('fab-add-item')).toBeVisible();

  await page.getByTestId('button-select-mode').click();
  await expect(page.getByTestId('fab-add-item')).toHaveCount(0);
  await page.getByTestId(`row-item-${amp!.id}`).click();
  await expect(page.getByText('1 item selected')).toBeVisible();
  const bar = (await page.getByTestId('select-bar').boundingBox())!;
  const tabs = (await page.getByTestId('bottom-tab-bar').boundingBox())!;
  expect(bar.y + bar.height).toBeLessThanOrEqual(tabs.y + 1);
  await page.getByTestId('button-select-mode').click();
  await expect(page.getByTestId('select-bar')).toHaveCount(0);

  await page.getByTestId(`row-item-${amp!.id}`).click();
  await expect(page.getByTestId('text-item-name')).toHaveText(amp!.name);
  for (const id of [`button-qty-minus-${amp!.id}`, `button-qty-plus-${amp!.id}`]) {
    const box = (await page.getByTestId(id).boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  }
  await page.getByTestId('button-back').click();
  await expect(page.getByTestId('text-folder-name')).toHaveText(folder.name);
  await page.getByTestId('fab-add-item').click();
  await expect(page.getByTestId('input-item-name')).toBeVisible();
});
