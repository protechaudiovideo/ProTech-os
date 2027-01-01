import { expect, test, type Locator, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const warehouse = { id: 'wh', name: 'Warehouse', slug: 'warehouse', type: 'warehouse' };
const van = { id: 'van', name: 'Service van', slug: 'van', type: 'van' };
const racks = { id: 'racks', name: 'Racks and accessories', slug: 'racks', locationId: warehouse.id };
const parts = { id: 'parts', name: 'Hardware and fasteners', slug: 'parts', locationId: warehouse.id, parentFolderId: racks.id };
const spares = { id: 'spares', name: parts.name, slug: 'spares', locationId: van.id };
const pathSelector = 'nav[data-inventory-path]';
const press = (control: Locator) => test.info().project.use.hasTouch ? control.tap() : control.click();

test.beforeEach(async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, 'Mobile Inventory paths');
  const user = { id: 'tester', email: 'tester@example.invalid', name: 'Test', role: 'admin', access: { inventory: 'manage' } };
  const locations = [warehouse, van];
  const items = [racks, parts, spares].flatMap(folder => {
    const location = locations.find(l => l.id === folder.locationId)!;
    // The first folder has 36 supplies, 24 cables and 20 ungrouped items. The other
    // two have 36 more supplies each with matching names. Each record has two units.
    return Array.from({ length: folder === racks ? 80 : 36 }, (_, index) => {
      const groupName = index < 36 ? 'Mount supplies' : index < 60 ? 'Power cables' : null;
      return {
        id: folder.id + index, name: (index < 3 ? 'Sonos ' : 'Stock item ') + index, tags: [], sortOrder: index,
        folderId: folder.id, folderName: folder.name, folderSlug: folder.slug,
        locationId: location.id, locationName: location.name, locationSlug: location.slug,
        category: 'equipment', quantity: 2, status: 'good', groupName,
        groupId: groupName ? (index < 36 ? 'g-' : 'cables-') + folder.id : null,
      };
    });
  });
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user },
    '/api/inventory/auth/me': { user },
    '/api/inventory/locations': locations,
    '/api/inventory/stats': { locations, recentItems: [], lowStockItems: [] },
    '/api/inventory/reservation-overview': { folders: [], pending: [], projects: [] },
  };
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/inventory/items/search') {
      const locationId = url.searchParams.get('locationId');
      const query = url.searchParams.get('q')?.toLowerCase() ?? '';
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? (query ? 50 : items.length));
      const matches = items.filter(item =>
        (!locationId || item.locationId === locationId) && item.name.toLowerCase().includes(query));
      return route.fulfill({ json: matches.slice(offset, offset + limit) });
    }
    if (url.pathname !== '/api/inventory/locations/warehouse/page-data') {
      return route.fulfill({ json: fixtures[url.pathname] ?? [] });
    }
    const id = url.searchParams.get('folderId');
    const trail = id === parts.id ? [racks, parts] : id === racks.id ? [racks] : [];
    return route.fulfill({ json: {
      location: warehouse, currentFolder: trail.at(-1) ?? null, folders: id === parts.id ? [] : id ? [parts] : [racks],
      breadcrumbs: [{ ...warehouse, type: 'location' }, ...trail.map(folder => ({ ...folder, type: 'folder' }))],
      folderGroups: id ? [
        { id: 'g-' + id, name: 'Mount supplies', sortOrder: 1 },
        ...(id === racks.id ? [{ id: 'cables-' + id, name: 'Power cables', sortOrder: 2 }] : []),
      ] : [],
      folderSections: [], items: items.filter(item => item.folderId === id),
    } });
  });
});

async function checkPinned(page: Page, bar: Locator, rowId: string) {
  const row = page.getByTestId('row-item-' + rowId);
  await expect(row).toBeVisible();
  await row.evaluate(item => item.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await expect(row).toBeInViewport({ ratio: 1 });
  // Compare both edges in the same frame and ensure the pinned controls stay on top.
  await expect.poll(() => bar.evaluate(nav => {
    const rect = nav.getBoundingClientRect();
    const header = document.querySelector('[data-shell-header]')!.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return {
      pinned: Math.abs(rect.top - header.bottom) <= 1 && header.bottom > 0,
      active: nav.contains(hit),
      fits: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) <= innerWidth + 1,
    };
  })).toEqual({ pinned: true, active: true, fits: true });
}

test('location management stays in Settings, with reservations below stock locations', async ({ page }) => {
  await page.goto('/inventory');
  const picker = page.getByTestId('section-picker');
  await press(picker);
  const menu = page.getByRole('menu');
  await expect(menu.getByTestId('nav-inventory')).toHaveCount(0);
  await press(menu.getByTestId('nav-settings'));
  await expect(page).toHaveURL(/\/inventory\/settings$/);
  await expect(menu).toHaveCount(0);
  await press(picker);
  const locations = menu.getByTestId('nav-inventory');
  await expect(locations).toHaveAccessibleName('Manage locations');
  await press(locations);
  await expect(page).toHaveURL(/\/inventory\/inventory$/);
  await expect(page.getByRole('menu')).toHaveCount(0);
  const reservations = page.getByTestId('reservation-shortcut');
  await expect(reservations).toBeVisible();
  for (const location of [warehouse, van]) {
    const card = page.getByTestId('card-location-' + location.id);
    await expect(card).toBeVisible();
    const rect = (await card.boundingBox())!;
    expect(rect.y + rect.height).toBeLessThanOrEqual((await reservations.boundingBox())!.y);
  }
  await press(picker);
  const inventory = page.getByRole('menu').getByTestId('nav-search');
  await expect(inventory).toHaveAccessibleName('Inventory');
  await press(inventory);
  await expect(page).toHaveURL(/\/inventory\/?$/);
  await expect(picker).toBeVisible();
  await expect(page.getByTestId('row-item-racks0')).toBeVisible();
});

test('Inventory keeps location and group controls under the safe area across product groups', async ({ page }) => {
  await page.goto('/inventory?location=all');
  await page.evaluate(() => document.documentElement.style.setProperty('--safe-top', '59px'));
  await expect(page.locator('[data-shell-header]')).toHaveCSS('height', '115px');
  const bar = page.getByTestId('stock-toolbar');
  const supplies = page.getByTestId('button-group-install-supplies');
  await expect(supplies).toContainText('108');
  await expect(page.getByTestId('button-group-power-cables')).toContainText('24');
  await expect(page.getByTestId('button-group-needs-review')).toContainText('20');
  for (const i of [15, 49, 74, 49, 15]) {
    await checkPinned(page, bar, 'racks' + i);
    await expect(page.getByTestId('stock-mobile-groups')).toBeInViewport({ ratio: 1 });
  }
  await press(page.getByTestId('button-toggle-all-groups'));
  await expect(page.getByTestId('row-item-racks0')).toBeHidden();
  await expect(page.getByTestId('row-item-racks60')).toBeHidden();
  await expect(supplies).toContainText('108');
});

test('Search opens matching groups and restores unfiltered disclosure choices', async ({ page }) => {
  await page.goto('/inventory?location=all');
  const supplies = page.getByTestId('button-group-install-supplies');
  const field = page.getByTestId('input-mobile-search');
  await press(supplies);
  await expect(page.getByTestId('row-item-parts0')).toBeHidden();
  await field.fill('Sonos');
  // Three matching rows in each folder, counted by record rather than by unit.
  await expect(supplies).toContainText(/(?:^|\D)9(?:\D|$)/);
  await expect(page.locator('[data-testid^="row-item-"]:visible')).toHaveCount(9);
  await expect(page.getByTestId('row-item-parts0')).toBeVisible();
  await expect(page.getByTestId('row-item-racks15')).toBeHidden();
  // The API defaults to 50 matches for a query. The last folder begins past the first 100.
  await field.fill('Stock item');
  await expect(supplies).toContainText('99');
  await expect(page.getByTestId('row-item-spares35')).toBeVisible();
  await expect(page.locator('[data-testid^="row-item-"]:visible')).toHaveCount(143);
  await field.fill('');
  await expect(supplies).toContainText('108');
  await expect(page.getByTestId('row-item-parts0')).toBeHidden();
  await expect(page.getByTestId('row-item-racks49')).toBeVisible();
});

test('The group picker reaches a distant group and restores all items', async ({ page }) => {
  await page.goto('/inventory');
  const picker = page.getByTestId('stock-mobile-groups');
  await press(picker);
  const cables = page.getByTestId('stock-group-power-cables').filter({ visible: true });
  await expect(cables).toContainText('24');
  await press(cables);
  await expect(cables).toHaveCount(0);
  await expect(page.getByTestId('row-item-racks49')).toBeVisible();
  await expect(page.getByTestId('row-item-racks15')).toBeHidden();
  await expect(page.getByTestId('row-item-racks74')).toBeHidden();
  await press(picker);
  await press(page.getByTestId('stock-group-all').filter({ visible: true }));
  await expect(page.getByTestId('row-item-racks15')).toBeVisible();
  await expect(page.getByTestId('row-item-racks74')).toBeVisible();
});

test('Van stock switches between the physical shelf and product group without losing the item', async ({ page }) => {
  await page.goto('/inventory');
  await press(page.getByTestId('stock-location-van'));
  const product = page.getByTestId('button-group-install-supplies');
  const shelf = page.getByTestId('button-group-mount-supplies');
  const stock = page.getByTestId('row-item-spares15');
  await press(page.getByTestId('stock-view-shelf'));
  await expect(shelf).toContainText('36');
  await expect(product).toBeHidden();
  await expect(stock).toBeVisible();
  await expect(page.getByTestId('row-item-parts15')).toBeHidden();
  await press(page.getByTestId('stock-view-product'));
  await expect(product).toContainText('36');
  await expect(shelf).toBeHidden();
  await expect(stock).toBeVisible();
  await expect(page.getByTestId('row-item-parts15')).toBeHidden();
});

test('Same-name items keep their own location and selection when browsing across locations', async ({ page }) => {
  await page.goto('/inventory?location=all');
  const row = (folderId: string) => page.getByTestId('row-item-' + folderId + '15');
  const bar = page.getByTestId('stock-toolbar');
  for (const folder of [racks, parts, spares, parts, racks]) {
    await checkPinned(page, bar, folder.id + '15');
    await expect(row(folder.id)).toContainText(folder.locationId === van.id ? van.name : warehouse.name);
  }
  const supplies = page.getByTestId('button-group-install-supplies');
  await press(page.getByTestId('stock-location-wh'));
  await expect(supplies).toContainText('72');
  await expect(row(parts.id)).toBeVisible();
  await expect(row(spares.id)).toBeHidden();
  await press(page.getByTestId('stock-location-van'));
  await expect(supplies).toContainText('36');
  await expect(row(parts.id)).toBeHidden();
  await expect(row(spares.id)).toBeVisible();
  await press(page.getByTestId('stock-location-all'));
  await expect(supplies).toContainText('108');
  await expect(row(parts.id)).toBeVisible();
  await expect(row(spares.id)).toBeVisible();

  await press(page.getByTestId('button-select-mode'));
  await press(row(spares.id).locator('button[aria-pressed="false"]'));
  await expect(row(spares.id).locator('button[aria-pressed="true"]')).toBeVisible();
  await expect(row(parts.id).locator('button[aria-pressed="false"]')).toBeVisible();
  await expect(page.getByTestId('mobile-nav-move')).toHaveAccessibleName('Move (1)');
  await press(page.getByTestId('button-select-mode'));
  await expect(page.getByTestId('button-item-menu-spares15')).toBeVisible();
});

test('drilling into a nested folder keeps its breadcrumb and Back usable after scrolling', async ({ page }) => {
  await page.goto('/inventory/location/warehouse');
  const path = page.locator(pathSelector);
  await expect(path).toContainText(warehouse.name);
  for (const folder of [racks, parts]) {
    await press(page.getByTestId('row-folder-' + folder.id));
    await expect(path).toContainText(folder.name);
  }
  await expect(path).toContainText(warehouse.name);
  await expect(path).toHaveAccessibleName([warehouse.name, racks.name, parts.name].join(' › '));
  const parents = path.getByRole('button', { name: 'Parent folders' });
  await press(parents);
  await expect(page.getByRole('menuitem', { name: racks.name })).toBeVisible();
  await page.keyboard.press('Escape');
  // Escape starts the menu's exit. Its deferred focus return can scroll the
  // page back to the breadcrumb if we expand and scroll before it finishes.
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(parents).toBeFocused();
  await press(page.getByTestId('button-group-mount-supplies'));
  await checkPinned(page, path, 'parts18');
  const back = page.getByRole('button', { name: 'Go back', exact: true });
  await back.scrollIntoViewIfNeeded();
  await expect(back).toBeInViewport();
  await press(back);
  await expect(page).toHaveURL(/\/location\/warehouse\/racks$/);
  await expect(page.getByTestId('row-folder-parts')).toBeVisible();
  await expect(path).not.toContainText(parts.name);
});
