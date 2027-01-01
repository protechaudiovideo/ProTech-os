import { expect, test, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page }) => {
  const user = { id: 'tester', email: 'test@example.invalid', name: 'Test', role: 'admin', access: { inventory: 'manage' } };
  const location = { id: 'wh', name: 'Warehouse', type: 'warehouse', slug: 'warehouse', itemCount: 25, folderCount: 1 };
  const folder = { id: 'f', name: 'Inventory', slug: 'stock', locationId: 'wh' };
  const items = Array.from({ length: 25 }, (_, i) => ({
    id: 'i' + i, name: i === 24 ? '1/4 inch toggles' : 'Test cable ' + i,
    folderId: folder.id, folderName: folder.name, folderSlug: folder.slug,
    locationId: location.id, locationName: location.name, locationSlug: location.slug,
    quantity: 2, status: 'good', category: 'equipment', groupId: 'g', groupName: 'Mount supplies', tags: [], sortOrder: i,
  }));
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user },
    '/api/inventory/auth/me': { user },
    '/api/inventory/locations': [location],
    '/api/inventory/stats': { locations: [location], recentItems: [], lowStockItems: [] },
    '/api/inventory/reservation-overview': { folders: [], pending: [], projects: [] },
    '/api/inventory/items/search': items.slice(-1),
  };
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (!url.pathname.endsWith('/page-data')) return route.fulfill({ json: fixtures[url.pathname] ?? [] });
    const inside = url.search.includes(folder.slug);
    return route.fulfill({ json: {
      location, currentFolder: inside ? folder : null, folders: inside ? [] : [folder],
      breadcrumbs: [{ ...location, type: 'location' }, ...(inside ? [{ ...folder, type: 'folder' }] : [])],
      folderGroups: inside ? [{ id: 'g', name: 'Mount supplies', sortOrder: 1 }] : [],
      folderSections: [], items: inside ? items : [],
    } });
  });
});

const gap = (page: Page) => page.locator('.pilot-search')
  .evaluate(bar => window.innerHeight - bar.getBoundingClientRect().bottom);

test('stock stays flat and old folder links still reveal the grouped result above search', async ({ page }) => {
  await page.goto('/inventory');
  const id = (key: string) => page.getByTestId(key);
  const name = id('text-name-i24');
  const phone = page.viewportSize()!.width < 768;
  await expect(name).toBeVisible();
  if (phone) {
    await expect.poll(() => gap(page)).toBe(14);
    await expect(name).toHaveCSS('font-size', '13px');
    // The flat view has one small icon per group. Keep the original group on a legacy link.
    const heading = id('button-group-install-supplies');
    await expect(heading).toContainText('Install supplies');
    const groupIcon = (await heading.locator('svg').first().boundingBox())!;
    expect(groupIcon.width).toBeLessThanOrEqual(16);
    const text = (await name.boundingBox())!;
    expect(text.y).toBeGreaterThanOrEqual(groupIcon.y + groupIcon.height);
    expect(Math.abs(text.x - groupIcon.x)).toBeLessThanOrEqual(16);
    const plus = (await id('button-qty-plus-i24').boundingBox())!;
    expect(page.viewportSize()!.width - plus.x - plus.width).toBeLessThanOrEqual(22);
    const quantity = id('text-qty-i24');
    await expect(quantity.locator('span')).toHaveCSS('height', '24px');
    for (const button of [quantity, id('button-qty-plus-i24'), id('button-qty-minus-i24')]) {
      const box = (await button.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(40);
    }
    await id('button-qty-plus-i24').tap();
    await expect(quantity).toHaveText('3');
    await id('button-qty-minus-i24').tap();
    await expect(quantity).toHaveText('2');
  }
  await id('button-item-menu-i24').click();
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Show in folder' })).toHaveCount(0);
  await page.goto('/inventory/location/warehouse/stock?highlight=i24');
  await expect(page).toHaveURL(/\/location\/warehouse\/stock/);
  await expect(id('button-group-mount-supplies')).toHaveAttribute('aria-expanded', 'true');
  const row = id('row-item-i24');
  await expect(row).toHaveAttribute('data-highlighted', 'true');
  await expect(row).toBeInViewport({ ratio: 1 });
  if (phone) {
    await expect(id('input-folder-search')).toBeInViewport();
    await expect.poll(() => gap(page)).toBe(14);
    await expect.poll(async () => {
      const box = (await row.boundingBox())!;
      return box.y + box.height <= (await page.locator('.pilot-search').boundingBox())!.y;
    }).toBe(true);
  }
  // Entering a saved link directly returns to the parent location on the first tap.
  {
    const back = page.getByRole('button', { name: 'Go back', exact: true });
    await back.scrollIntoViewIfNeeded();
    if (phone) {
      // A small rightward finger wobble at the arrow must not start an app-panel swipe.
      expect(await back.evaluate(button => {
        // WebKit doesn't expose a constructible Touch. Supply the coordinates
        // consumed by the gesture listener, then exercise the real tap below.
        const touch = (clientX: number) => ({ identifier: 1, target: button, clientX, clientY: button.getBoundingClientRect().top + 20 });
        const send = (type: string, touches: ReturnType<typeof touch>[]) =>
          button.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches }));
        send('touchstart', [touch(20)]);
        const accepted = send('touchmove', [touch(22)]);
        send('touchcancel', []);
        return accepted;
      })).toBe(true);
      await back.tap({ position: { x: 16, y: 20 } });
    } else await back.click();
    await expect(page).toHaveURL(/\/inventory\/location\/warehouse$/);
  }
  await expect(id('row-folder-f')).toBeVisible();
  if (phone) {
    await id('section-picker').tap();
    await page.getByRole('menu').getByTestId('nav-search').tap();
    await expect(name).toBeVisible();
    await expect.poll(() => gap(page)).toBe(14);
  }
});

test('the shared dock tracks the visual viewport and clears the keyboard on dismissal', async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, 'Mobile dock');
  await page.goto('/inventory');
  const field = page.getByTestId('input-mobile-search');
  await field.tap();
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--vv-height', 'calc(100dvh - 300px)');
  });
  // The floating dock sits 8px above an open keyboard, 14px at rest.
  await expect.poll(() => gap(page)).toBe(300 + 8);
  await field.blur();
  // WebKit can report the old visual viewport briefly after blur.
  await expect.poll(() => gap(page)).toBe(14);
  await page.evaluate(() => document.documentElement.style.removeProperty('--vv-height'));
  await expect.poll(() => gap(page)).toBe(14);
});

test('Inventory search stays at the screen edge through short and scrolling pages', async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, 'Mobile dock');
  await page.goto('/inventory');
  const id = (key: string) => page.getByTestId(key);
  const search = id('input-mobile-search');
  const folder = id('input-folder-search');
  await expect(search).toBeVisible();
  // Measure the visible search surface, including on pages without an edit button.
  const fieldGap = (field: typeof search) => field.evaluate(el =>
    innerHeight - el.closest('.pilot-search')!.getBoundingClientRect().bottom);
  await expect.poll(() => fieldGap(search)).toBe(14);
  const resting = (await search.boundingBox())!.y;
  const picker = id('section-picker');
  const menu = page.getByRole('menu');
  let current = 'nav-search';
  for (const tab of ['nav-low stock', 'nav-search']) {
    await picker.tap();
    await expect(menu.getByTestId(current)).toHaveAttribute('aria-current', 'page');
    await menu.getByTestId(tab).tap();
    await expect(menu).toHaveCount(0);
    if (tab === 'nav-low stock') await expect(id('button-refresh-stock')).toBeVisible();
    await expect(search).toHaveCount(tab === 'nav-search' ? 1 : 0);
    current = tab;
  }
  expect((await search.boundingBox())!.y).toBe(resting);
  await page.evaluate(() => {
    // Stress a page that has its own compositing layer and a local accessory offset.
    const main = document.querySelector<HTMLElement>('[data-shell-main]')!;
    main.style.transform = 'translateZ(0)';
    main.style.setProperty('--shell-accessory-bottom', '90px');
  });
  // Simulate following a legacy deep link inside the shell to retain its compositing layer.
  await page.evaluate(() => history.pushState(null, '', '/inventory/location/warehouse/stock?highlight=i24'));
  await expect(id('row-item-i24')).toBeInViewport({ ratio: 1 });
  await expect.poll(() => fieldGap(folder)).toBe(14);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await expect.poll(() => fieldGap(folder)).toBe(14);
  for (const height of [710, 820]) {
    await page.setViewportSize({ width: page.viewportSize()!.width, height });
    await expect.poll(() => fieldGap(folder)).toBe(14);
  }
  await page.getByRole('button', { name: 'Go back', exact: true }).tap();
  await expect(folder).toHaveCount(0);
  await expect(page).toHaveURL(/\/inventory\/?$/);
  await expect(id('button-item-menu-i24')).toBeVisible();
  await expect.poll(() => fieldGap(search)).toBe(14);
});
