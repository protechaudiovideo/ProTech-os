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
    // The first folder has 36 mounts, 24 cables and 20 ungrouped items. Each has two units.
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
    '/api/inventory/items/search': items,
  };
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/inventory/items/search' && url.searchParams.get('q') === 'Sonos') {
      return route.fulfill({ json: items.filter(item => item.name.startsWith('Sonos')) });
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

test('Locations and All inventory link to each other, with reservations below stock locations', async ({ page }) => {
  await page.goto('/inventory');
  const picker = page.getByTestId('section-picker');
  await press(picker);
  const locations = page.getByRole('menu').getByTestId('nav-inventory');
  await expect(locations).toHaveAccessibleName('Inventory');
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
  await press(page.getByRole('menu').getByTestId('nav-search'));
  await expect(page).toHaveURL(/\/inventory\/?$/);
  await expect(picker).toBeVisible();
  await expect(page.getByTestId('row-item-racks0')).toBeVisible();
});

test('Search counts item rows and shows only the scrolled group in the pinned path', async ({ page }) => {
  await page.goto('/inventory');
  await page.evaluate(() => document.documentElement.style.setProperty('--safe-top', '59px'));
  await expect(page.locator('[data-shell-header]')).toHaveCSS('height', '115px');
  const path = page.locator(pathSelector).filter({ hasText: racks.name });
  const group = path.locator('[data-path-group]');
  const count = path.locator('[data-path-count]');
  const card = page.locator('[data-folder-card]').first();
  await expect(count).toHaveText('80');
  await expect(group).toBeHidden();
  await expect(card).toBeInViewport();
  const header = (await path.boundingBox())!;
  expect((await card.boundingBox())!.y - header.y - header.height).toBeGreaterThanOrEqual(8);
  for (const [index, label] of [
    [15, 'Mount supplies'], [49, 'Power cables'], [74, null], [49, 'Power cables'], [15, 'Mount supplies'],
  ] as const) {
    await checkPinned(page, path, 'racks' + index);
    if (label) await expect(group).toHaveText(label);
    else await expect(group).toBeHidden();
    await expect(count).toHaveText('80');
  }
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await expect(group).toBeHidden();
  await press(page.getByTestId('button-toggle-all-groups'));
  await expect(page.getByTestId('row-item-racks0')).toBeHidden();
  await expect(page.getByTestId('row-item-racks60')).toBeVisible();
  await expect(count).toHaveText('80');
});

test('Sonos search leaves a gap above the first card and counts individual matches', async ({ page }) => {
  await page.goto('/inventory');
  const path = page.locator(pathSelector).filter({ hasText: racks.name });
  await expect(path.locator('[data-path-count]')).toHaveText('80');
  await page.getByTestId('input-mobile-search').fill('Sonos');
  await expect(path.locator('[data-path-count]')).toHaveText('3');
  const header = (await path.boundingBox())!;
  const card = (await page.locator('[data-folder-card]').first().boundingBox())!;
  expect(card.y - header.y - header.height).toBeGreaterThanOrEqual(8);
});

test('the path stays flush under the shell throughout a folder change', async ({ page }) => {
  await page.goto('/inventory');
  await expect(page.locator(pathSelector)).toHaveCount(3);
  const drift = await page.evaluate(async selector => {
    const header = document.querySelector('[data-shell-header]')!;
    const next = document.querySelectorAll(selector)[1];
    const boundary = next.getBoundingClientRect().top + scrollY - header.getBoundingClientRect().bottom;
    let maximum = 0;
    for (let offset = -56; offset <= 16; offset += 4) {
      window.scrollTo({ top: boundary + offset, behavior: 'instant' });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const y = header.getBoundingClientRect().bottom;
      const path = document.elementFromPoint(innerWidth / 2, y + 1)?.closest(selector);
      if (!path) return -1;
      maximum = Math.max(maximum, Math.abs(path.getBoundingClientRect().top - y));
    }
    return maximum;
  }, pathSelector);
  expect(drift).toBeGreaterThanOrEqual(0);
  expect(drift).toBeLessThanOrEqual(1);
});

test('Search follows the active folder and location when scrolling in both directions', async ({ page }) => {
  await page.goto('/inventory');
  const paths = page.locator(pathSelector);
  await expect(paths).toHaveCount(3);
  // Same folder name in two locations catches a stale location label.
  for (const folder of [racks, parts, spares, parts, racks]) {
    const location = folder.locationId === warehouse.id ? warehouse : van;
    const path = paths.filter({ hasText: location.name }).filter({ hasText: folder.name });
    await checkPinned(page, path, folder.id + '15');
    await expect(path.locator('[data-path-count]')).toHaveText(folder === racks ? '80' : '36');
    await expect(path.locator('[data-path-group]')).toHaveText('Mount supplies');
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
