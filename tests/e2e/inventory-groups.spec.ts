import { expect, test, type Locator } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const press = (control: Locator) => test.info().project.use.hasTouch ? control.tap() : control.click();

test.beforeEach(async ({ page }) => {
  const user = { id: 'tester', email: 'test@example.invalid', name: 'Test', role: 'admin', access: { inventory: 'manage' } };
  const location = { id: 'wh', name: 'Warehouse', type: 'warehouse', slug: 'warehouse' };
  const folder = { id: 'f', name: 'Inventory', slug: 'stock', locationId: location.id };
  const groups = [{ id: 'g', name: 'Mount supplies', sortOrder: 1 }, { id: 'c', name: 'Cables', sortOrder: 2 }];
  const stock = {
    folderId: folder.id, folderName: folder.name, folderSlug: folder.slug,
    locationId: location.id, locationName: location.name, locationSlug: location.slug,
    quantity: 2, status: 'good', category: 'equipment', tags: [],
  };
  const toggles = { ...stock, id: 'toggles', name: '1/4 inch toggles', groupId: 'g', groupName: 'Mount supplies' };
  const items = [
    toggles,
    { ...toggles, id: 'ties', name: 'Cable ties' },
    { ...stock, id: 'hdmi', name: 'HDMI cable', groupId: 'c', groupName: 'Cables' },
    { ...stock, id: 'tape', name: 'Tape', category: 'consumable', consumableStatus: 'good', sortOrder: 3 },
  ];
  const other = { ...toggles, id: 'anchors', name: 'Anchors', groupId: 'other', folderId: 'b', folderName: 'Spare', folderSlug: 'spare' };
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user },
    '/api/inventory/auth/me': { user },
    '/api/inventory/locations': [location],
    '/api/inventory/stats': { locations: [location], recentItems: [], lowStockItems: [] },
    '/api/inventory/reservation-overview': { folders: [], pending: [], projects: [] },
    '/api/inventory/items/search': [...items, other],
    '/api/inventory/locations/warehouse/page-data': {
      location, currentFolder: folder, folders: [], folderGroups: groups, folderSections: [], items,
      breadcrumbs: [{ ...location, type: 'location' }, { ...folder, type: 'folder' }],
    },
  };
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'PATCH' && path === '/api/inventory/items/toggles') {
      toggles.quantity = request.postDataJSON().quantity;
      return route.fulfill({ json: toggles });
    }
    return route.fulfill({ json: fixtures[path] ?? [] });
  });
});

test('Search groups with the same name are independent and the global toggle leaves ungrouped stock visible', async ({ page }) => {
  await page.goto('/inventory');
  const all = page.getByTestId('button-toggle-all-groups');
  const mounts = page.getByTestId('button-group-mount-supplies');
  await expect(mounts).toHaveCount(2);
  await expect(all).toHaveAccessibleName(/Collapse all/i);
  await press(mounts.first());
  await expect(page.getByTestId('row-item-toggles')).toBeHidden();
  await expect(page.getByTestId('row-item-anchors')).toBeVisible();
  await expect(all).toHaveAccessibleName(/Expand all/i);
  await press(all);
  await expect(all).toHaveAccessibleName(/Collapse all/i);
  const grouped = ['toggles', 'ties', 'hdmi', 'anchors'].map(id => page.getByTestId('row-item-' + id));
  for (const row of grouped) await expect(row).toBeVisible();
  await press(all);
  for (const row of grouped) await expect(row).toBeHidden();
  await expect(page.getByTestId('row-item-tape')).toBeVisible();
  await expect(all).toHaveAccessibleName(/Expand all/i);
});

test('folder group controls respect search matches and restore the unfiltered disclosure choices', async ({ page }) => {
  await page.goto('/inventory/location/warehouse/stock');
  const all = page.getByTestId('button-toggle-all-groups');
  const mounts = page.getByTestId('button-group-mount-supplies');
  const cables = page.getByTestId('button-group-cables');
  await expect(all).toHaveAccessibleName(/Expand all/i);
  await press(all);
  await expect(all).toHaveAccessibleName(/Collapse all/i);
  await press(all);
  await expect(page.getByTestId('row-item-tape')).toBeVisible();
  await press(mounts);
  await expect(mounts).toHaveAttribute('aria-expanded', 'true');
  await expect(cables).toHaveAttribute('aria-expanded', 'false');
  await page.getByTestId('input-folder-search').fill('cable');
  await expect(page.getByTestId('row-item-ties')).toBeVisible();
  await expect(page.getByTestId('row-item-hdmi')).toBeVisible();
  await expect(page.getByTestId('row-item-toggles')).toBeHidden();
  await press(mounts);
  await expect(page.getByTestId('row-item-ties')).toBeHidden();
  await expect(page.getByTestId('row-item-hdmi')).toBeVisible();
  await expect(all).toHaveAccessibleName(/Expand all/i);
  await press(all);
  await expect(page.getByTestId('row-item-ties')).toBeVisible();
  await expect(page.getByTestId('row-item-toggles')).toBeHidden();
  await press(all);
  await expect(page.getByTestId('row-item-hdmi')).toBeHidden();
  await press(page.getByTestId('button-clear-folder-search'));
  await expect(page.getByTestId('row-item-toggles')).toBeVisible();
  await expect(cables).toHaveAttribute('aria-expanded', 'false');
});

test('compact quantity controls retain their tap areas and save pending edits through Collapse all', async ({ page }) => {
  await page.goto('/inventory');
  const plus = page.getByTestId('button-qty-plus-toggles');
  const minus = page.getByTestId('button-qty-minus-toggles');
  const count = page.getByTestId('text-qty-toggles');
  const all = page.getByTestId('button-toggle-all-groups');
  await expect(count).toHaveText('2');
  if (page.viewportSize()!.width < 768) {
    const inset = await page.getByTestId('button-status-tape').evaluate(el =>
      el.closest('[data-testid="row-item-tape"]')!.getBoundingClientRect().right - el.getBoundingClientRect().right);
    expect(inset).toBeGreaterThanOrEqual(7);
    expect(inset).toBeLessThanOrEqual(12);
    for (const control of [minus, count, plus]) {
      const metrics = await control.evaluate(button => {
        const hit = button.getBoundingClientRect();
        const icon = button.querySelector('svg, span')!.getBoundingClientRect();
        return { size: Math.min(hit.width, hit.height), shift: icon.x + icon.width / 2 - (hit.x + hit.width / 2) };
      });
      expect(metrics.size).toBeGreaterThanOrEqual(40);
      expect(metrics.shift).toBeCloseTo(6, 0);
    }
  }
  const edits: unknown[] = [];
  page.on('request', request => {
    if (request.method() === 'PATCH' && request.url().endsWith('/api/inventory/items/toggles')) edits.push(request.postDataJSON());
  });
  await press(plus);
  await press(plus);
  await press(minus);
  await expect(count).toHaveText('3');
  await press(all);
  await expect(count).toBeHidden();
  await expect.poll(() => edits).toEqual([{ quantity: 3 }]);
  await press(all);
  await expect(count).toHaveText('3');
  await expect(page.getByTestId('text-qty-anchors')).toHaveText('2');
});
