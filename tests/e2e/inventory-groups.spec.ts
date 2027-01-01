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
    { ...stock, id: 'xlr', name: 'XLR cable', groupId: 'c', groupName: 'Cables' },
    { ...stock, id: 'tape', name: 'Tape', category: 'consumable', consumableStatus: 'good', sortOrder: 3 },
    { ...stock, id: 'level', name: 'Level', sortOrder: 4 },
  ];
  const other = { ...toggles, id: 'anchors', name: 'Zinc anchors', groupId: 'other', folderId: 'b', folderName: 'Spare', folderSlug: 'spare' };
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

test('stock pairs left to right on desktop and stacks on small screens in Inventory and folders', async ({ page, isMobile }) => {
  if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 });
  const checkPair = async (first: string, second: string, paired: boolean) => {
    const left = page.getByTestId(first);
    const right = page.getByTestId(second);
    await expect(left).toBeVisible();
    await expect(right).toBeVisible();
    const a = (await left.boundingBox())!;
    const b = (await right.boundingBox())!;
    if (paired) {
      expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(1);
      expect(b.x).toBeGreaterThanOrEqual(a.x + a.width);
    } else {
      expect(b.y).toBeGreaterThanOrEqual(a.y + a.height);
      expect(Math.abs(a.x - b.x)).toBeLessThanOrEqual(1);
    }
  };

  await page.goto('/inventory/inventory');
  await checkPair('card-location-wh', 'reservation-shortcut', !isMobile);
  for (const url of ['/inventory', '/inventory/location/warehouse/stock']) {
    await page.goto(url);
    const inFolder = url.endsWith('/stock');
    if (inFolder) await press(page.getByTestId('button-toggle-all-groups'));
    await checkPair('row-item-toggles', 'row-item-ties', !isMobile);
    await checkPair('row-item-hdmi', 'row-item-xlr', !isMobile);
    if (inFolder) await checkPair('row-item-tape', 'row-item-level', !isMobile);
    await press(page.getByTestId(inFolder ? 'button-group-mount-supplies' : 'button-group-install-supplies'));
    await expect(page.getByTestId('row-item-ties')).toBeHidden();
    await expect(page.getByTestId('row-item-hdmi')).toBeVisible();
  }
  if (!isMobile) {
    await page.setViewportSize({ width: 820, height: 800 });
    await checkPair('row-item-tape', 'row-item-level', false);
    await expect(page.getByTestId('row-item-ties')).toBeHidden();
  }
});

test('desktop sidebar filters by group with compact icons beside the matching titles', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop sidebar');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/inventory');
  const cables = page.getByTestId('stock-group-cables').filter({ visible: true });
  const heading = page.getByTestId('button-group-cables');
  await expect(page.getByTestId('stock-mobile-groups')).toBeHidden();
  for (const control of [cables, heading]) {
    await expect(control).toContainText('Cables');
    const icon = control.locator('svg').first();
    await expect(icon).toBeVisible();
    const box = (await icon.boundingBox())!;
    expect(Math.max(box.width, box.height)).toBeLessThanOrEqual(16);
  }
  await press(cables);
  await expect(page.getByTestId('row-item-hdmi')).toBeVisible();
  await expect(page.getByTestId('row-item-ties')).toBeHidden();
  await press(page.getByTestId('stock-group-all').filter({ visible: true }));
  await expect(page.getByTestId('row-item-ties')).toBeVisible();
});

test('Inventory combines like supplies across folders and collapses every product group', async ({ page }) => {
  await page.goto('/inventory');
  const all = page.getByTestId('button-toggle-all-groups');
  const supplies = page.getByTestId('button-group-install-supplies');
  await expect(supplies).toHaveCount(1);
  await expect(supplies).toContainText('4');
  await expect(all).toHaveAccessibleName(/Collapse all/i);
  await press(supplies);
  await expect(page.getByTestId('row-item-toggles')).toBeHidden();
  await expect(page.getByTestId('row-item-anchors')).toBeHidden();
  await expect(page.getByTestId('row-item-hdmi')).toBeVisible();
  await expect(all).toHaveAccessibleName(/Expand all/i);
  await press(all);
  await expect(all).toHaveAccessibleName(/Collapse all/i);
  const grouped = ['toggles', 'ties', 'hdmi', 'xlr', 'anchors', 'tape', 'level'].map(id => page.getByTestId('row-item-' + id));
  for (const row of grouped) await expect(row).toBeVisible();
  await press(all);
  for (const row of grouped) await expect(row).toBeHidden();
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
  for (const control of [minus, plus]) {
    const icon = (await control.locator('svg').boundingBox())!;
    expect(Math.max(icon.width, icon.height)).toBeLessThan(16);
    expect(Math.min(icon.width, icon.height)).toBeGreaterThan(0);
  }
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

test('Warehouse opens first, with Van, Packout and Projects always in reach and All locations separate', async ({ page, isMobile }) => {
  const locations = [
    { id: 'truck', name: 'Van stock', type: 'van' },
    { id: 'box', name: 'Packout', type: 'packout' },
    { id: 'held', name: 'Projects', type: 'warehouse' },
    { id: 'wh', name: 'Warehouse', type: 'warehouse' },
  ];
  const stock = locations.map(loc => ({
    isReserved: loc.id === 'held',
    id: 'cable-' + loc.id, name: 'HDMI 2.1 cable', category: 'equipment', tags: [], quantity: 2,
    locationId: loc.id, locationName: loc.name, folderId: 'f', folderName: 'Cables', groupName: 'Cables',
  }));
  await page.route('**/api/inventory/locations', route => route.fulfill({ json: locations }));
  await page.route('**/api/inventory/items/search**', route => {
    const params = new URL(route.request().url()).searchParams;
    const items = stock.filter(item => (!params.has('locationId') || item.locationId === params.get('locationId'))
      && item.name.includes(params.get('q') ?? ''));
    return route.fulfill({ json: items });
  });
  await page.goto('/inventory');
  const tabs = page.getByRole('navigation', { name: 'Stock location' });
  const all = page.getByTestId('stock-location-all');
  const projects = page.getByTestId('stock-location-projects');
  const rows = page.locator('[data-testid^="row-item-"]');
  await expect(page.getByTestId('stock-location-wh')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('row-item-cable-wh')).toBeVisible();
  await expect(rows).toHaveCount(1);
  await expect(tabs.locator('button,a')).toHaveText(['Warehouse', 'Van', 'Packout', 'Projects']);
  await expect(tabs.getByTestId('stock-location-all')).toHaveCount(0);
  await expect(projects).toHaveAttribute('href', '/inventory/reservations');
  await expect(page.getByTestId('nav-staging')).toHaveCount(0);
  for (const width of isMobile ? [320, 393] : [820, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(projects).toBeInViewport({ ratio: 1 });
    await expect(all).toBeInViewport({ ratio: 1 });
    await expect.poll(() => tabs.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  for (const [id, key] of [['truck', 'van'], ['box', 'packout']]) {
    await press(page.getByTestId('stock-location-' + id));
    await expect(page).toHaveURL('/inventory?location=' + key);
    await expect(page.getByTestId('row-item-cable-' + id)).toBeVisible();
    await expect(rows).toHaveCount(1);
  }
  await press(all);
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await expect(rows).toHaveCount(3);
  await expect(page.getByTestId('row-item-cable-held')).toHaveCount(0);
  await press(page.getByTestId('button-filters'));
  await expect(page.getByTestId('button-show-results')).toHaveText('Show 3 results');
  await press(page.getByTestId('button-show-results'));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await press(projects);
  await expect(page).toHaveURL('/inventory/reservations');
  await expect(projects).toHaveAttribute('aria-current', 'page');
  await press(tabs.getByText('Van', { exact: true }));
  await expect(page).toHaveURL('/inventory?location=van');
  await expect(rows).toHaveCount(1);
  await page.goto('/inventory?location=all&q=HDMI%202.1');
  const field = page.getByRole('searchbox', { name: 'Search inventory' });
  await expect(field).toHaveValue('HDMI 2.1');
  await expect(rows).toHaveCount(3);
  await press(page.getByTestId('stock-location-wh'));
  await expect(field).toHaveValue('HDMI 2.1');
  await expect(rows).toHaveCount(1);
});

test('a product round trip restores a filtered list and the same scroll position', async ({ page }) => {
  const product = { id: 'p', name: 'HDMI cable 80', brand: 'Test', model: '80', category: 'Cables', isActive: true };
  const stock = Array.from({ length: 90 }, (_, index) => ({
    id: 'hdmi-' + index, name: 'HDMI cable ' + index, category: 'equipment', tags: [], quantity: 2,
    locationId: 'wh', locationName: 'Warehouse', folderId: 'f', folderName: 'Cables', groupName: 'Cables',
    catalog: index === 80 ? { status: 'linked', source: 'exact', product } : null,
  }));
  await page.route('**/api/inventory/items/search**', route => route.fulfill({ json: stock }));
  await page.route('**/api/inventory/items/hdmi-80', route => route.fulfill({ json: stock[80] }));
  await page.goto('/inventory?location=warehouse&q=HDMI');
  const link = page.getByTestId('button-product-hdmi-80');
  await expect(link).toBeVisible();
  const top = await link.evaluate(el => {
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    return window.scrollY;
  });
  expect(top).toBeGreaterThan(200);
  await press(link);
  await expect(page.getByTestId('page-item-catalog')).toBeVisible();
  await press(page.getByRole('button', { name: 'Return to inventory' }));
  await expect(page).toHaveURL('/inventory?location=warehouse&q=HDMI');
  await expect(link).toBeInViewport({ ratio: 1 });
  await expect.poll(() => page.evaluate(expected => Math.abs(window.scrollY - expected), top)).toBeLessThanOrEqual(1);
});
