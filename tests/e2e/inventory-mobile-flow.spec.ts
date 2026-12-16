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

const gap = (page: Page) => page.getByRole('navigation', { name: 'Inventory actions' })
  .evaluate(bar => window.innerHeight - bar.getBoundingClientRect().bottom);

test('Show in folder reveals the grouped result above search and Back works on the first tap', async ({ page }) => {
  await page.goto('/inventory');
  const id = (key: string) => page.getByTestId(key);
  const name = id('text-name-i24');
  const phone = page.viewportSize()!.width < 768;
  await expect(name).toBeVisible();
  if (phone) {
    await expect.poll(() => gap(page)).toBe(8);
    await expect(name).toHaveCSS('font-size', '13px');
    const heading = id('button-group-mount-supplies').getByText('Mount supplies');
    expect(Math.abs((await name.boundingBox())!.x - (await heading.boundingBox())!.x)).toBeLessThanOrEqual(1);
    const plus = (await id('button-qty-plus-i24').boundingBox())!;
    expect(page.viewportSize()!.width - plus.x - plus.width).toBeLessThanOrEqual(22);
    const quantity = id('text-qty-i24');
    await expect(quantity.locator('span')).toHaveCSS('height', '26px');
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
  await page.getByRole('menuitem', { name: 'Show in folder' }).click();
  await expect(page).toHaveURL(/\/location\/warehouse\/stock/);
  await expect(id('button-group-mount-supplies')).toHaveAttribute('aria-expanded', 'true');
  const row = id('row-item-i24');
  await expect(row).toHaveAttribute('data-highlighted', 'true');
  await expect(row).toBeInViewport({ ratio: 1 });
  if (phone) {
    await expect(id('input-folder-search')).toBeInViewport();
    await expect.poll(() => gap(page)).toBe(8);
    await expect.poll(async () => {
      const box = (await row.boundingBox())!;
      return box.y + box.height <= (await page.locator('[data-floating-bar]').boundingBox())!.y;
    }).toBe(true);
  }
  for (const target of [/\/location\/warehouse$/, /\/inventory\/inventory$/]) {
    const back = id('button-back');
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
    await expect(page).toHaveURL(target);
    if (phone) await expect.poll(() => gap(page)).toBe(8);
  }
  await id('nav-search').click();
  await expect(name).toBeVisible();
  if (phone) await expect.poll(() => gap(page)).toBe(8);
});

test('the search dock follows the keyboard only while typing', async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, 'Mobile dock');
  await page.goto('/inventory/inventory');
  const field = page.getByTestId('input-mobile-search');
  await expect(field).toBeVisible();
  // Simulate the visual viewport lagging behind keyboard dismissal on mobile.
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--tab-bar-gap', '22px');
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, 'height', { configurable: true, value: innerHeight - 300 });
    viewport.dispatchEvent(new Event('resize'));
  });
  await expect.poll(() => gap(page)).toBe(22);
  await field.tap();
  await expect(field).toHaveCSS('outline-style', 'none');
  await expect(field).toHaveCSS('box-shadow', 'none');
  await expect(page).toHaveURL(/\/inventory\/?$/);
  await expect.poll(() => gap(page)).toBe(312);
  await field.blur();
  await expect.poll(() => gap(page)).toBe(22);
  await page.getByTestId('button-item-menu-i24').tap();
  await page.getByRole('menuitem', { name: 'Show in folder' }).tap();
  const folderField = page.getByTestId('input-folder-search');
  await expect(folderField).toBeVisible();
  await expect.poll(() => gap(page)).toBe(22);
  await folderField.focus();
  await expect(folderField).toHaveCSS('outline-style', 'none');
  await expect(folderField).toHaveCSS('box-shadow', 'none');
  await expect.poll(() => gap(page)).toBe(312);
  await folderField.blur();
  await expect.poll(() => gap(page)).toBe(22);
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
    innerHeight - el.closest('.glass')!.getBoundingClientRect().bottom);
  await expect.poll(() => fieldGap(search)).toBe(8);
  const resting = (await search.boundingBox())!.y;
  const sections = page.getByRole('navigation', { name: 'Inventory sections' });
  await expect(sections.getByRole('link')).toHaveText(['Inventory', 'Low stock']);
  await expect(id('nav-inventory')).toHaveText('Locations');
  for (const tab of ['nav-inventory', 'nav-low stock', 'nav-search']) {
    await id(tab).tap();
    if (tab === 'nav-inventory') await expect(id('card-location-wh')).toBeVisible();
    await expect(id(tab === 'nav-inventory' ? 'nav-search' : tab)).toHaveAttribute('aria-current', 'page');
    await expect.poll(() => fieldGap(search)).toBe(8);
    const bounds = (await search.boundingBox())!;
    expect(bounds.y).toBe(resting);
    expect(bounds.x + bounds.width / 2).toBeCloseTo(page.viewportSize()!.width / 2, 0);
  }
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--tab-bar-gap', '22px');
    // Stress a page that has its own compositing layer and a local accessory offset.
    const main = document.querySelector<HTMLElement>('[data-shell-main]')!;
    main.style.transform = 'translateZ(0)';
    main.style.setProperty('--shell-accessory-bottom', '90px');
  });
  await id('button-item-menu-i24').tap();
  await page.getByRole('menuitem', { name: 'Show in folder' }).tap();
  await expect(id('row-item-i24')).toBeInViewport({ ratio: 1 });
  await expect.poll(() => fieldGap(folder)).toBe(22);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await expect.poll(() => fieldGap(folder)).toBe(22);
  for (const height of [710, 820]) {
    await page.setViewportSize({ width: page.viewportSize()!.width, height });
    await expect.poll(() => fieldGap(folder)).toBe(22);
  }
  await id('button-back').tap();
  await expect.poll(() => fieldGap(search)).toBe(22);
  await id('button-back').tap();
  await expect(id('card-location-wh')).toBeVisible();
  await expect.poll(() => fieldGap(search)).toBe(22);
  await id('nav-search').tap();
  await expect(id('button-item-menu-i24')).toBeVisible();
  await expect.poll(() => fieldGap(search)).toBe(22);
});
