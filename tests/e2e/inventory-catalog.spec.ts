import { expect, test, type Locator, type Page } from '@playwright/test';
import type { InventoryCatalog, InventoryCatalogProduct } from '../../shared/inventory-catalog';

test.use({ serviceWorkers: 'block' });

const press = (control: Locator) => test.info().project.use.hasTouch ? control.tap() : control.click();
const savedAt = '2026-09-07T07:31:00Z';
const restore = { quantity: 1, expectedQuantity: 0, expectedUpdatedAt: savedAt };
const amp: InventoryCatalogProduct = {
  id: 'b42b9901-5a1d-4d18-9174-21f03dc97bc9', name: 'Sonos Amp', brand: 'Sonos', model: 'Amp',
  sku: 'SONOS-AMP', category: 'Audio', productUrl: 'https://products.example.test/amp', isActive: true,
};
const cable: InventoryCatalogProduct = {
  id: '51648b8c-8783-40f2-a060-91a96fa380b0', name: 'Binary B6 Premium 4K HDMI Cable (1.5 m)', brand: 'Binary',
  model: 'B6', sku: 'B6-4K2-1.5', category: 'Cables', productUrl: null, isActive: true,
};

async function openInventory(page: Page, viewer = false, url = '/inventory', longList = false) {
  const user = { id: 'tester', email: 'test@example.invalid', name: 'Test', role: 'admin', access: { inventory: viewer ? 'view' : 'manage' } };
  const location = { id: 'wh', name: 'Warehouse', type: 'warehouse', slug: 'warehouse' };
  const base = {
    folderId: 'f', folderName: 'Shelf A', folderSlug: 'shelf-a',
    locationId: location.id, locationName: location.name, locationSlug: location.slug,
    quantity: 1, promisedQuantity: 0, availableQuantity: 1, category: 'equipment', updatedAt: '2026-09-07T07:30:00Z', tags: [],
  };
  const stock: (typeof base & { id: string; name: string; catalog: InventoryCatalog | null })[] = [
    { ...base, id: 'amp', name: 'AMP White', catalog: { status: 'linked', source: 'exact', product: amp } },
    { ...base, id: 'hdmi', name: 'Binary 1.5M HDMI', quantity: 9, availableQuantity: 9, catalog: { status: 'suggested', source: 'suggestion', product: cable } },
    { ...base, id: 'strips', name: '3M Strips', quantity: 4, availableQuantity: 4, catalog: null },
  ];
  if (longList) {
    stock.unshift(...Array.from({ length: 72 }, (_, index) => ({
      ...base, id: `speaker-${index}`, name: `Sonos 1 speaker ${index}`, catalog: null,
    })));
  }
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user },
    '/api/inventory/auth/me': { user: { ...user, role: viewer ? 'viewer' : 'admin' } },
    '/api/inventory/locations': [location],
    '/api/inventory/stats': { locations: [location], recentItems: [], lowStockItems: [] },
    '/api/inventory/reservation-overview': { folders: [], pending: [], projects: [] },
    '/api/inventory/items/search': stock,
  };
  const writes: unknown[] = [];
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const item = stock.find(entry => path === `/api/inventory/items/${entry.id}` || path === `/api/inventory/items/${entry.id}/catalog`);
    if (request.method() === 'PATCH') {
      const body = request.postDataJSON();
      writes.push({ path, body });
      if (!item || viewer) return route.fulfill({ status: 403 });
      if (path.endsWith('/catalog')) {
        const product = item.id === 'hdmi' ? cable : amp;
        item.catalog = body.productId === null
          ? { status: 'standalone', source: 'dismissed', product: null, dismissedCandidate: product }
          : { status: 'linked', source: 'manual', product };
        return route.fulfill({ json: { catalog: item.catalog } });
      }
      if (body.expectedQuantity !== undefined &&
          (item.quantity !== body.expectedQuantity || item.updatedAt !== body.expectedUpdatedAt)) {
        return route.fulfill({ status: 409, json: { message: 'Count has changed' } });
      }
      item.quantity = body.quantity;
      item.availableQuantity = Math.max(0, item.quantity - item.promisedQuantity);
      item.updatedAt = savedAt;
    }
    return route.fulfill({ json: item ?? fixtures[path] ?? [] });
  });
  await page.goto(url);
  await expect(page.getByTestId('text-name-amp')).toHaveText(amp.name);
  return { writes, stock };
}

test('editing a multi-digit stock count keeps every digit visible between the steppers', async ({ page }) => {
  const { writes } = await openInventory(page);
  const quantity = page.getByTestId('text-qty-amp');
  await press(quantity);
  const field = page.getByTestId('input-qty-amp');
  for (const value of ['1234567890', '1234567', '12345']) {
    await field.fill(value);
    await expect.poll(() => field.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(page.getByTestId('button-qty-plus-amp')).toBeInViewport({ ratio: 1 });
  }
  await field.press('Enter');
  await expect(quantity).toHaveText('12345');
  await expect.poll(() => writes).toEqual([{ path: '/api/inventory/items/amp', body: { quantity: 12345 } }]);
});

test('Escape from a catalog match returns keyboard focus to the inventory row', async ({ page }) => {
  await openInventory(page);
  const trigger = page.getByTestId('button-item-menu-hdmi');
  await trigger.press('Enter');
  await page.getByTestId('menu-catalog-hdmi').press('Enter');
  const dialog = page.getByTestId('dialog-item-catalog');
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
  // The menu must finish its own focus handoff before we dismiss the dialog.
  await expect(page.getByTestId('menu-catalog-hdmi')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test('only confirmed links change the stock label and dismissed matches stay available in the menu', async ({ page }) => {
  const { writes } = await openInventory(page);
  const id = (key: string) => page.getByTestId(key);
  await expect(id('button-product-strips')).toHaveCount(0);
  await press(id('button-item-menu-strips'));
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Show in folder' })).toHaveCount(0);
  await expect(id('menu-catalog-strips')).toHaveCount(0);
  await page.keyboard.press('Escape');

  const review = async () => {
    await expect(id('button-product-hdmi')).toHaveCount(0);
    await expect(id('text-name-hdmi')).toHaveText('Binary 1.5M HDMI');
    await press(id('button-item-menu-hdmi'));
    await press(id('menu-catalog-hdmi'));
    await expect(id('dialog-item-catalog')).toContainText(cable.name);
    await expect(id('dialog-item-catalog')).toContainText('B6-4K2-1.5');
  };

  await review();
  await press(id('button-keep-standalone'));
  await expect(id('dialog-item-catalog')).toBeHidden();
  await review();
  await press(id('button-link-product'));
  await expect(id('text-name-hdmi')).toHaveText(cable.name);
  await expect(id('button-product-hdmi')).toBeVisible();
  await press(id('button-item-menu-hdmi'));
  await press(id('menu-catalog-hdmi'));
  await expect(id('dialog-item-catalog')).toContainText('Binary 1.5M HDMI');
  await expect(id('dialog-item-catalog').getByRole('link')).toHaveCount(0);
  await press(id('button-unlink-product'));
  await expect(id('text-name-hdmi')).toHaveText('Binary 1.5M HDMI');
  await expect(id('text-qty-hdmi')).toHaveText('9');
  expect(writes).toEqual([null, cable.id, null].map(productId => ({
    path: '/api/inventory/items/hdmi/catalog', body: { productId },
  })));
});

test('viewers can inspect a linked product without catalog or quantity editing controls', async ({ page }) => {
  const { writes, stock } = await openInventory(page, true, '/inventory?location=warehouse&q=Sonos');
  const id = (key: string) => page.getByTestId(key);
  const origin = page.url();
  await expect(id('button-qty-minus-amp')).toHaveCount(0);
  await expect(id('button-item-menu-amp')).toHaveCount(0);
  await expect(id('button-product-hdmi')).toHaveCount(0);
  // The detail must read current data for this specific stock row.
  Object.assign(stock[0], { quantity: 6, promisedQuantity: 2, availableQuantity: 4 });
  await press(id('button-product-amp'));
  await expect(page).toHaveURL(`/inventory/catalog/${amp.id}/amp`);
  await expect(id('dialog-item-catalog')).toHaveCount(0);
  const detail = id('page-item-catalog');
  await expect(detail.getByRole('heading', { name: amp.name })).toBeVisible();
  await expect(detail).toContainText('SONOS-AMP');
  await expect(detail).toContainText('Warehouse · On shelf');
  await expect(id('catalog-on-shelf')).toHaveText('6');
  await expect(id('catalog-reserved')).toHaveText('2');
  await expect(id('catalog-available')).toHaveText('4');
  await expect(detail.getByRole('link', { name: 'Product website' })).toHaveAttribute('href', amp.productUrl!);
  await expect(id('button-unlink-product')).toHaveCount(0);
  await expect(id('button-link-product')).toHaveCount(0);
  await press(detail.getByRole('button', { name: 'Return to inventory' }));
  await expect(page).toHaveURL(origin);
  await expect(id('button-product-amp')).toBeVisible();
  expect(writes).toEqual([]);
});

test('Back returns to the same scroll position in filtered stock', async ({ page }) => {
  await openInventory(page, true, '/inventory?location=all&q=Sonos', true);
  const icon = page.getByTestId('button-product-amp');
  await icon.evaluate(button => button.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const top = await page.evaluate(() => window.scrollY);
  expect(top).toBeGreaterThan(0);
  await press(icon);
  await expect(page.getByTestId('catalog-on-shelf')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await press(page.getByRole('button', { name: 'Go back', exact: true }));
  await expect(icon).toBeInViewport();
  await expect.poll(() => page.evaluate(y => Math.abs(window.scrollY - y), top)).toBeLessThan(2);
});

test('a changed link never substitutes a different product or exposes a suggestion', async ({ page }) => {
  const { writes, stock } = await openInventory(page);
  stock[0].catalog = { status: 'linked', source: 'manual', product: cable };
  await press(page.getByTestId('button-product-amp'));
  await expect(page.getByText(/no longer linked/)).toBeVisible();
  await expect(page.getByTestId('page-item-catalog')).not.toContainText(cable.name);
  await page.goto(`/inventory/catalog/${cable.id}/hdmi`);
  await expect(page.getByText(/no longer linked/)).toBeVisible();
  await expect(page.getByTestId('catalog-on-shelf')).toHaveCount(0);
  await press(page.getByRole('button', { name: 'Return to inventory' }));
  await expect(page.getByTestId('button-product-amp')).toBeVisible();
  expect(writes).toEqual([]);
});

test('last-unit save keeps the product accessible and offers a guarded undo', async ({ page }) => {
  const { writes, stock } = await openInventory(page);
  const id = (key: string) => page.getByTestId(key);
  const minus = id('button-qty-minus-amp');
  await expect(minus).toHaveAccessibleName(/^Decrease quantity for Sonos Amp( · Warehouse)?$/);
  const chip = id('text-qty-amp').locator('span');
  await expect(chip).toHaveCSS('font-size', page.viewportSize()!.width < 768 ? '12px' : '13px');
  await press(minus);
  await expect(id('text-qty-amp')).toHaveText('0');
  await expect(id('button-zero-undo')).toHaveCount(0);
  await expect(id('button-zero-product')).toBeVisible();
  expect(writes).toEqual([{ path: '/api/inventory/items/amp', body: { quantity: 0 } }]);
  await press(id('button-zero-undo'));
  await expect(id('text-qty-amp')).toHaveText('1');

  await press(minus);
  await press(id('button-zero-product'));
  await expect(page).toHaveURL(`/inventory/catalog/${amp.id}/amp`);
  await expect(id('catalog-on-shelf')).toHaveText('0');
  await expect(id('page-item-catalog')).toContainText('SONOS-AMP');
  await expect(id('dialog-item-catalog')).toHaveCount(0);
  await press(page.getByRole('button', { name: 'Go back', exact: true }));
  await expect(id('button-product-amp')).toBeVisible();
  expect(stock[0].catalog?.status).toBe('linked');
  expect(writes).toEqual([{ quantity: 0 }, restore, { quantity: 0 }].map(body => ({ path: '/api/inventory/items/amp', body })));
});

test('an undo cannot overwrite a count changed since the save', async ({ page }) => {
  const { writes, stock } = await openInventory(page);
  await press(page.getByTestId('button-qty-minus-amp'));
  await expect(page.getByTestId('button-zero-undo')).toBeVisible();
  stock[0].quantity = 5;
  await press(page.getByTestId('button-zero-undo'));
  await expect(page.getByTestId('text-qty-amp')).toHaveText('5');
  expect(writes).toEqual([{ quantity: 0 }, restore].map(body => ({ path: '/api/inventory/items/amp', body })));
});
