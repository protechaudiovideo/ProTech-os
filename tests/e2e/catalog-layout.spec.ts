import { expect, test } from '@playwright/test';
import { login } from './login';

test('catalog keeps the product name, source and supplier usable beside large prices', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  const name = 'Fully Custom Outdoor Weatherproof Motorized Television Lift with Remote Controller';
  const product = {
    id: 'sample', name, manufacturer: 'Long Manufacturer', model: 'MODEL123456789', category: 'Outdoor Control',
    sourceUrl: 'https://example.invalid/item', supplier: 'Dell Motorized Solutions', pricingStatus: 'verified',
    laborHours: 1.75, priceCents: 123456789, costCents: 112345678, sku: 'EXAMPLE', unit: 'each',
  };
  await page.route('**/api/proposals/catalog?*', route => route.fulfill({ json: {
    products: [product], total: 1, offset: 0, limit: 50, categories: [product.category],
  } }));
  await page.goto('/proposals/catalog');
  const row = page.getByRole('list', { name: 'Products' }).getByRole('listitem');
  const title = row.getByRole('button', { name, exact: true });
  await expect(title).toBeVisible();
  for (const width of isMobile ? [320, 393] : [768, 820, 940, 1024, 1152, 1440]) {
    await page.setViewportSize({ width, height: 852 });
    await expect.poll(() => title.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.width >= 100 && box.height <= 2 * parseFloat(getComputedStyle(el).lineHeight) + 1;
    }), { message: 'Readable two-line product at ' + width }).toBe(true);
    const supplier = row.getByLabel('Supplier for ' + name);
    await expect(supplier).toBeVisible();
    await expect(row.getByRole('link')).toHaveAttribute('href', product.sourceUrl);
    const metadata = row.locator('.cat-meta');
    if (await metadata.isVisible()) {
      expect(await metadata.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
    expect(await row.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  await title.click();
  await expect(page.getByLabel('Product page (HTTPS)')).toHaveValue(product.sourceUrl);
});
