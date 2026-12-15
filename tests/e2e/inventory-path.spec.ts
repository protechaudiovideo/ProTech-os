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
    return Array.from({ length: 36 }, (_, index) => ({
      id: folder.id + index, name: 'Mount kit ' + index, tags: [], sortOrder: index,
      folderId: folder.id, folderName: folder.name, folderSlug: folder.slug,
      locationId: location.id, locationName: location.name, locationSlug: location.slug,
      category: 'equipment', quantity: 2, status: 'good', groupName: 'Mount supplies', groupId: 'g-' + folder.id,
    }));
  });
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user },
    '/api/inventory/auth/me': { user },
    '/api/inventory/locations': locations,
    '/api/inventory/stats': { locations, recentItems: [], lowStockItems: [] },
    '/api/inventory/reservation-overview': { folders: [], pending: [], projects: [] },
    '/api/inventory/items/search': items,
  };
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname !== '/api/inventory/locations/warehouse/page-data') {
      return route.fulfill({ json: fixtures[url.pathname] ?? [] });
    }
    const id = url.searchParams.get('folderId');
    const trail = id === parts.id ? [racks, parts] : id === racks.id ? [racks] : [];
    return route.fulfill({ json: {
      location: warehouse, currentFolder: trail.at(-1) ?? null, folders: id === parts.id ? [] : id ? [parts] : [racks],
      breadcrumbs: [{ ...warehouse, type: 'location' }, ...trail.map(folder => ({ ...folder, type: 'folder' }))],
      folderGroups: id ? [{ id: 'g-' + id, name: 'Mount supplies', sortOrder: 1 }] : [],
      folderSections: [], items: items.filter(item => item.folderId === id),
    } });
  });
});

async function checkPinned(page: Page, path: Locator, rowId: string) {
  const row = page.getByTestId('row-item-' + rowId);
  await expect(row).toBeVisible();
  await row.evaluate(item => item.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await expect(row).toBeInViewport({ ratio: 1 });
  // Compare both edges in the same frame and ensure the expected path is on top.
  await expect.poll(() => path.evaluate(nav => {
    const rect = nav.getBoundingClientRect();
    const header = document.querySelector('[data-shell-header]')!.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return {
      pinned: Math.abs(rect.top - header.bottom) <= 1 && header.bottom > 0,
      active: hit?.closest('nav[data-inventory-path]') === nav,
      fits: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) <= innerWidth + 1,
    };
  })).toEqual({ pinned: true, active: true, fits: true });
}

test('Search follows the active folder and location when scrolling in both directions', async ({ page }) => {
  await page.goto('/inventory');
  const paths = page.locator(pathSelector);
  await expect(paths).toHaveCount(3);
  // Same folder name in two locations catches a stale location label.
  for (const folder of [racks, parts, spares, parts, racks]) {
    const location = folder.locationId === warehouse.id ? warehouse : van;
    const path = paths.filter({ hasText: location.name }).filter({ hasText: folder.name });
    await checkPinned(page, path, folder.id + '15');
  }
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
  await press(path.getByRole('button', { name: 'Parent folders' }));
  await expect(page.getByRole('menuitem', { name: racks.name })).toBeVisible();
  await page.keyboard.press('Escape');
  await press(page.getByTestId('button-group-mount-supplies'));
  await checkPinned(page, path, 'parts18');
  const back = path.getByTestId('button-back');
  await expect(back).toBeInViewport();
  await press(back);
  await expect(page).toHaveURL(/\/location\/warehouse\/racks$/);
  await expect(page.getByTestId('row-folder-parts')).toBeVisible();
  await expect(path).not.toContainText(parts.name);
});
