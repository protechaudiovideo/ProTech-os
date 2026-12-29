/** A synthetic catalog and quote, exercised through the actual workspace API. */
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

async function call(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(
    async ([m, p, b]) => {
      const r = await fetch(p as string, {
        method: m as string,
        headers: { 'Content-Type': 'application/json' },
        body: b ? JSON.stringify(b) : undefined,
      });
      const text = await r.text();
      return { status: r.status, body: text ? JSON.parse(text) : null };
    },
    [method, path, body] as const,
  );
}

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}
test('quote workspace filters and edits real lines by room without changing project totals on filter', async ({ page }, info) => {
  test.setTimeout(80000);
  const name = 'Taylor Residence';
  const phone = info.project.name === 'phone';
  if (!phone) await page.setViewportSize({ width: 1536, height: 970 });
  await page.route('https://catalog.example.test/**', (r) =>
    r.fulfill({ path: 'client/public/rack-art/' + new URL(r.request().url()).pathname.slice(1) }),
  );
  await login(page, 'pm@e2e.test');
  const made = await call(page, 'POST', '/api/crm/customers', {
    displayName: name,
    email: 'taylor-' + Date.now() + '@example.test',
    property: { address1: '12 Elm St', city: 'Wayne', state: 'PA', postalCode: '19087' },
  });
  expect(made.status).toBe(201);
  await page.goto('/proposals/quotes');
  await page.getByRole('button', { name: 'New proposal', exact: true }).click();
  await page.getByTestId('button-new-for-customer').click();
  await page.getByTestId('input-customer-search').fill(name);
  await page
    .getByRole('option', { name: /Taylor Residence/ })
    .first()
    .click();
  await page.getByTestId('input-proposal-name').fill('Home Theater & Whole Home Audio');
  await page.getByTestId('button-create-customer-proposal').click();
  await expect(page).toHaveURL(/\/proposals\/quotes\/[^/?]+\?tab=quoting/);
  const quoteId = new URL(page.url()).pathname.split('/').pop()!;
  const quickAdd = page.getByRole('combobox', { name: 'Find a product to add' });
  const searchButton = page.getByRole('button', { name: 'Search quote items' });
  const filter = page.getByLabel('Search lines');
  const surfaces = page.locator('.le-main [data-design-search]');
  const empty = page.locator('.le-empty');
  await expect(empty).toBeVisible();
  await expect(surfaces).toHaveCount(1);
  await expect(surfaces.getByRole('combobox')).toHaveAccessibleName('Find a product to add');
  await expect(searchButton).toHaveCount(0);
  await expect(filter).toHaveCount(0);
  await expect(page.getByRole('combobox', {name: 'Group lines by'})).toHaveCount(0);
  await expect(page.getByRole('region', {name: 'Line selection'})).toHaveCount(0);
  await expect(page.getByRole('button', {name: 'New item', exact: true})).toBeVisible();
  const spacing = await empty.evaluate(panel => {
    const stack = panel.closest('[data-layout-stack]')!;
    const lookup = stack.querySelector('.le-catalog')!;
    return {
      actual: panel.getBoundingClientRect().top - lookup.getBoundingClientRect().bottom,
      expected: parseFloat(getComputedStyle(stack).rowGap),
    };
  });
  expect(spacing.expected).toBeGreaterThan(0);
  expect(spacing.actual).toBeCloseTo(spacing.expected);
  await noSidewaysScroll(page);
  const sku = 'SOUNDBAR-' + Date.now();
  const created = await call(page, 'POST', '/api/proposals/workspace', {
    command: {
      type: 'product.save',
      product: {
        name: 'Theater Soundbar',
        sku,
        manufacturer: 'Sonos',
        priceCents: 99000,
        costCents: 65000,
        laborHours: 1,
        pricingStatus: 'verified',
        category: 'Audio',
      },
    },
    revision: (await call(page, 'GET', '/api/proposals/workspace')).body.revision,
  });
  expect(created.status).toBe(200);
  const ws = (await call(page, 'GET', '/api/proposals/workspace')).body;
  const lines = (
    [
      ['Denon AVR-X2800H', '7.2 channel 8K AV receiver', 'avr-x2800h', 119900, 1.5],
      ['Control4 CORE 3', 'Home automation controller', 'core3', 135000, 1],
      ['Apple TV 4K', '128 GB with Wi-Fi and Ethernet', 'apple-tv', 14900, 0.5],
      ['WattBox WB-800', 'IP power conditioner, eight outlets', 'wb-800-fp', 64900, 0.75],
      ['Araknis AN-220', 'Gigabit VPN router', 'an-220-rt', 43900, 1],
      ['WattBox UPS 1100', 'Battery backup', 'wb-ups-1100', 86900, 0.5],
      ['Control4 CORE 1', 'Room controller', 'core1', 79900, 1],
      ['Denon AVR-S970H', 'Surround sound receiver', 'avr-s970h', 89900, 1.5],
    ] as const
  ).map(([name, description, asset, priceCents, laborHours], i) => ({
    id: 'line_' + i,
    name,
    description,
    imageUrl: 'https://catalog.example.test/' + asset + '.webp',
    priceCents,
    costCents: priceCents * 0.6,
    laborHours,
    quantity: i === 2 ? 2 : 1,
    location: i < 4 ? 'Media Room' : i < 6 ? 'Equipment Closet' : 'Family Room',
    system: i === 4 ? 'Network' : 'Audio & Video',
    category: i === 4 ? 'Routers' : 'Electronics',
    phase: 'Install',
  }));
  const saved = await call(page, 'POST', '/api/proposals/workspace', {
    command: { type: 'quote.save', quoteId, patch: { lines } },
    revision: ws.revision,
  });
  expect(saved.status, JSON.stringify(saved.body).slice(0, 160)).toBe(200);
  await page.reload();
  await expect(page.getByLabel('Quantity for Denon AVR-X2800H')).toBeVisible();
  await noSidewaysScroll(page);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.allSettled([...document.images].filter((i) => i.getBoundingClientRect().top < innerHeight).map((i) => i.decode()));
  });
  if (process.env.QUOTE_SHOTS) await page.screenshot({ path: process.env.QUOTE_SHOTS + '-' + info.project.name + '.png' });

  await expect(filter).toHaveCount(0);
  await quickAdd.fill('unfinished lookup');
  await searchButton.click();
  await expect(filter).toBeFocused();
  await expect(quickAdd).toHaveCount(0);
  await expect(surfaces).toHaveCount(1);
  await filter.fill('no-matching-quote-item');
  await expect(empty).toBeVisible();
  await expect(page.getByRole('region', {name: 'Line selection'})).toHaveCount(0);
  await filter.press('Escape');
  await expect(searchButton).toBeFocused();
  await expect(quickAdd).toHaveValue('unfinished lookup');
  await quickAdd.fill('');
  await expect(page.locator('.le-row')).toHaveCount(lines.length);
  await searchButton.click();
  await filter.fill('no-matching-quote-item');
  await page.getByRole('button', {name: 'Clear filter'}).click();
  await expect(quickAdd).toBeVisible();
  await expect(page.locator('.le-row')).toHaveCount(lines.length);

  const amount = page.locator('.qe-aside .qe-grand dd');
  const original = await amount.innerText();
  const options = page.getByRole('button', { name: 'Quote display options' });
  const menu = async (name: string) => {
    await options.click();
    await page.getByRole('menuitem', { name, exact: true }).click();
  };
  await expect(page.locator('.le-facet-toggle')).toHaveText(['Locations', 'Systems']);
  await menu('Show/hide columns');
  await expect(page.getByRole('menuitemcheckbox')).toHaveCount(12);
  for (const key of ['Unit price', 'Margin', 'Sell unit', 'Avl inventory', 'Taxable']) {
    await page.getByRole('menuitemcheckbox', { name: key, exact: true }).click();
  }
  await page.getByRole('menuitem', { name: 'Apply', exact: true }).click();
  await expect(page.getByLabel('Unit price for Denon AVR-X2800H')).toBeVisible();
  await noSidewaysScroll(page);
  await menu('Sort by');
  await expect(page.getByRole('menuitemradio')).toHaveCount(11);
  await page.getByRole('menuitemradio', { name: 'Name (A-Z)' }).click();
  await expect(page.locator('.le-name').first()).toHaveText('Apple TV 4K');
  await expect(amount).toHaveText(original);
  await expect(page.locator('.le-handle')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.le-name').first()).toHaveText('Apple TV 4K');
  await menu('Sort by');
  await page.getByRole('menuitemradio', { name: 'Display order' }).click();
  await expect(page.locator('.le-name').first()).toHaveText('Denon AVR-X2800H');
  if (phone) {
    await page.getByRole('combobox', { name: 'Filter group' }).click();
    await page.getByRole('option', { name: /Equipment Closet/ }).click();
  } else await page.locator('.le-pane-item').filter({ hasText: 'Equipment Closet' }).click();
  await expect(page.locator('.le-row')).toHaveCount(2);
  await expect(amount).toHaveText(original);
  await searchButton.click();
  await filter.fill('Araknis');
  await expect(page.locator('.le-row')).toHaveCount(1);
  await page.getByRole('button', { name: 'Show all fields for Araknis AN-220' }).click();
  await noSidewaysScroll(page);
  const drawer = page.locator('[role=dialog][data-state=open]');
  await expect(drawer).toBeVisible();
  await expect(drawer.locator('input:focus,textarea:focus')).toHaveCount(0);
  const quantity = drawer.getByLabel('Quantity for Araknis AN-220');
  await quantity.fill('3');
  await quantity.press('Tab');
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(amount).not.toHaveText(original);
  await page.getByRole('button', { name: 'Save', exact: true }).first().click();
  await expect(page.getByText('All changes saved').first()).toBeAttached();
  await page.reload();
  await expect(page.getByLabel('Quantity for Araknis AN-220')).toHaveValue('3');
  await page.getByRole('combobox', { name: 'Group lines by' }).click();
  await page.getByRole('option', { name: 'System', exact: true }).click();
  await expect(page.locator('.le-group-label')).toHaveText(['Audio & Video', 'Network']);
  await noSidewaysScroll(page);
  // A short viewport used to leave the active result under the fixed Save bar.
  const originalViewport = page.viewportSize()!;
  const catalog = await call(page, 'GET', '/api/proposals/catalog?q=' + sku + '&offset=0&limit=6');
  const sample = catalog.body.products.find((item: { sku: string }) => item.sku === sku);
  expect(sample).toBeDefined();
  await page.route('**/api/proposals/catalog?q=wrap-check&**', (route) => route.fulfill({
    json: { products: Array.from({ length: 6 }, (_, i) => ({
      ...sample, id: 'wrap-' + i, name: 'Wall mounted soundbar with wireless speakers ' + i,
    })) },
  }), { times: 1 });
  await page.setViewportSize({ width: 320, height: 568 });
  await quickAdd.fill('wrap-check');
  const matches = page.getByRole('listbox', { name: 'Matching products' });
  const choices = matches.getByRole('option');
  await expect(choices).toHaveCount(6);
  await quickAdd.press('ArrowUp');
  await expect(choices.last()).toHaveAttribute('aria-selected', 'true');
  await expect(choices.last()).toBeInViewport({ ratio: 0.98 });
  await expect(quickAdd).toBeFocused();
  await quickAdd.press('ArrowDown');
  await expect(choices.first()).toBeInViewport({ ratio: 0.98 });
  await quickAdd.press('Escape');
  await expect(matches).toBeHidden();
  await expect(quickAdd).toHaveValue('');
  await page.setViewportSize(originalViewport);
  await quickAdd.fill(sku);
  await page.getByRole('option', { name: /Theater Soundbar/ }).click();
  await expect(page.getByLabel('Quantity for Theater Soundbar')).toHaveValue('1');
  await noSidewaysScroll(page);
  await page.getByRole('button', { name: 'New item', exact: true }).click();
  await page.getByText('One-time item', { exact: true }).click();
  await expect(drawer).toContainText('Custom item');
  await drawer.getByRole('button', { name: 'Replace', exact: true }).click();
  await drawer.getByLabel('Search catalog').fill(sku);
  await drawer.getByText('Theater Soundbar', { exact: true }).first().click();
  await drawer.getByRole('button', { name: 'Replace item' }).click();
  await expect(drawer).toContainText('Theater Soundbar');
  await expect(drawer.getByText('ea', { exact: true })).toBeVisible();
  await drawer.getByRole('button', { name: 'Copy item' }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.le-name').filter({ hasText: 'Theater Soundbar' })).toHaveCount(3);
  await noSidewaysScroll(page);

  // Simulate an accepted copy without accepting or converting a real proposal.
  const readOnly = (await call(page, 'GET', '/api/proposals/workspace')).body;
  readOnly.quotes.find((quote: {id: string}) => quote.id === quoteId).status = 'accepted';
  await page.route('**/api/proposals/workspace', route => route.fulfill({json: readOnly}));
  await page.reload();
  await expect(searchButton).toBeVisible();
  await expect(quickAdd).toHaveCount(0);
  await expect(page.locator('.le-main').getByRole('checkbox')).toHaveCount(0);
  await searchButton.click();
  await filter.fill('Araknis');
  await expect(page.locator('.le-row')).toHaveCount(1);
  await page.getByRole('button', {name: 'Create project', exact: true}).click();
  await expect(page.getByRole('heading', { name: 'Create a project and mark the opportunity Won?' })).toBeVisible();
  await page.keyboard.press('Escape');
  await noSidewaysScroll(page);
});

test('one-time equipment keeps the search name, saves on the quote and stays out of both catalogs', async ({ page }, info) => {
  await login(page, 'pm@e2e.test');
  const name = 'Custom shelf ' + info.project.name;
  const customer = await call(page, 'POST', '/api/crm/customers', { displayName: 'One-time fixture ' + info.project.name });
  const { quoteId } = (await call(page, 'POST', '/api/proposals/os/proposals', { customerId: customer.body.id, name })).body;
  await page.goto('/proposals/quotes/' + quoteId + '?tab=quoting');
  const box = page.getByRole('combobox', { name: 'Find a product to add' });
  await box.fill(name);
  const choice = page.getByRole('option', { name: /Add as a one-time item/ });
  await expect(choice).toBeVisible();
  await box.press('Escape');
  await expect(choice).toHaveCount(0);
  await box.fill(name);
  await expect(choice).toBeVisible();
  if (info.project.name === 'phone') await choice.tap();
  else await box.press('Enter');
  const panel = page.getByRole('dialog');
  await expect(panel).toContainText(name);
  await expect(panel).toContainText('Only on this proposal');
  const unit = panel.getByLabel('Unit price for ' + name);
  await unit.fill('35');
  await unit.press('Tab');
  await panel.getByRole('button', { name: 'Copy item' }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.le-name').filter({ hasText: name })).toHaveCount(2);
  await page.getByRole('button', { name: 'Save', exact: true }).first().click();
  await expect(page.getByText('All changes saved').first()).toBeAttached();
  await expect.poll(async () => {
    const workspace = (await call(page, 'GET', '/api/proposals/workspace')).body;
    const quote = workspace.quotes.find((q: { id: string }) => q.id === quoteId);
    return quote.lines.filter((l: { name: string; productId: string | null; priceCents: number }) => l.name === name && l.productId === null && l.priceCents === 3500).length;
  }, { timeout: 10000 }).toBe(2);
  await page.reload();
  await expect(page.locator('.le-name').filter({ hasText: name })).toHaveCount(2);
  await noSidewaysScroll(page);
  expect((await call(page, 'GET', '/api/proposals/catalog?q=' + encodeURIComponent(name))).body.total).toBe(0);
  expect((await call(page, 'GET', '/api/catalog/products?q=' + encodeURIComponent(name))).body.items).toEqual([]);
});
