import { expect, test, type Locator } from '@playwright/test';
import { MODULES } from '../../shared/modules';

test.use({ serviceWorkers: 'block' });

const name = 'Wireless access point with mounting bracket and power supply for the third floor';
const pickup = 'Warehouse — counter next to the loading dock';

const projectItem = () => ({ id: 'ap', projectId: 'qa', location: 'Third Floor', system: 'Network', itemName: name,
    qtyRequired: 12, qtyOrdered: 1, pickupLocation1: null, installed: 'No', lastUpdatedStatus1: 'Stock' });

test.beforeEach(async ({ page, baseURL }) => {
  const modules = MODULES.map(m => ({ ...m, level: 'manage' }));
  const user = { id: 'qa', name: 'Tester', email: 'tester@example.invalid', role: 'admin', isAdmin: true,
    access: Object.fromEntries(modules.map(m => [m.key, m.level])) };
  const project = { id: 'qa', name: 'Sample', createdAt: '2026-01-01', customerName: 'Test', status: 'Active', totalItems: 2, stats: {} };
  const item = projectItem();
  const data: Record<string, unknown> = {
    '/api/engineering/tests': { tasks: [] },
    '/api/auth/state': { user }, '/api/modules': modules, '/api/inbox/count': { open: 0 },
    '/api/notifications': { items: [], unread: 0 }, '/api/notifications/preferences': { categories: [] },
    '/api/projects/auth/user': user, '/api/projects/settings/features': {},
    '/api/projects/projects': [project], '/api/projects/projects/qa': project,
    '/api/projects/projects/qa/items': [item, { ...item, id: 'ups', itemName: 'UniFi UPS 2U' }],
    '/api/projects/projects/qa/comment-counts': {},
    '/api/projects/projects/qa/technician-checklist': { items: [] },
    '/api/projects/items/ap': item,
    '/api/projects/item-locations': ['Kitchen', ...Array.from({ length: 20 }, (_, i) => `Room ${i + 1}`)],
    '/api/projects/dropdown-options': [
      { id: 'dock', type: 'pickup_location', isActive: true, value: pickup },
      { id: 'ready', type: 'status', isActive: true, value: 'Ready' },
    ],
  };
  await page.route('**/*', route => {
    const request = route.request();
    const { origin, pathname } = new URL(request.url());
    if (origin !== new URL(baseURL!).origin) return route.abort();
    if (!pathname.startsWith('/api/')) return route.continue();
    if (pathname === '/api/projects/items/ap' && request.method() === 'PATCH') {
      Object.assign(item, request.postDataJSON());
      return route.fulfill({ json: item });
    }
    return route.fulfill({ json: data[pathname] ?? [] });
  });
});

const measure = (field: Locator) => field.evaluate(el => {
  const { left, right, top, height } = el.getBoundingClientRect();
  const { fontFamily, fontSize, fontWeight, transform } = getComputedStyle(el);
  // iOS fields can use a larger native font scaled down to match the read-only text.
  const scale = transform === 'none' ? 1 : new DOMMatrix(transform).m22;
  return { left, right, middle: top + height / 2, font: [fontFamily, parseFloat(fontSize) * scale, fontWeight] };
});

for (const width of [320, 393, 412]) {
  test(`Project material values align and stay editable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 852 });
    await page.goto('/jobs/projects/qa');
    const row = page.getByTestId('row-item-ap').filter({ visible: true });
    const shortRow = page.getByTestId('row-item-ups').filter({ visible: true });
    const rowHeights = () => Promise.all([row, shortRow].map(card => card.evaluate(el => el.clientHeight)));
    const title = row.getByTestId('text-item-name-ap');
    const requiredValue = row.getByText('12', { exact: true });
    await expect(title).toHaveText(name);
    await expect(shortRow).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await title.evaluate(el => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight))).toBeGreaterThanOrEqual(1.9);
    const heights = await rowHeights();
    expect(heights[0]).toBeLessThanOrEqual(137);
    expect(heights[0]).toBe(heights[1]);
    const viewFields = [title, requiredValue, row.getByText('1', { exact: true }), row.getByText('—', { exact: true })];
    const before = await Promise.all(viewFields.map(measure));

    await page.getByTestId('button-toggle-edit-mode').click();
    const editTitle = row.getByTestId('input-item-name-ap');
    const required = row.getByTestId('input-qty-required-ap');
    const ordered = row.getByTestId('input-qty-ordered-ap');
    const location = row.getByTestId('select-pickup-location-ap');
    await expect(editTitle).toHaveValue(name);
    await expect(location).toHaveValue('');
    await expect(required).toHaveValue('12');
    await expect(required).toBeEditable();
    expect(await rowHeights()).toEqual(heights);
    const after = await Promise.all([editTitle, required, ordered, location].map(measure));
    expect(after.map(box => box.font)).toEqual(before.map(box => box.font));

    const centers = before.slice(1).map(box => (box.left + box.right) / 2);
    expect(Math.abs(centers[0] + centers[2] - 2 * centers[1])).toBeLessThan(1);
    for (const fields of [
      ['Required', 'Ordered', 'Pickup'].map(label => row.getByText(label, { exact: true })),
      [required, ordered, location],
    ]) {
      const boxes = await Promise.all(fields.map(measure));
      for (const [i, box] of boxes.entries()) {
        expect(Math.abs((box.left + box.right) / 2 - centers[i])).toBeLessThan(1);
        expect(box.font).toEqual(boxes[0].font);
        expect(Math.abs(box.middle - boxes[0].middle)).toBeLessThanOrEqual(1);
        if (i) expect(box.left - boxes[i - 1].right).toBeGreaterThanOrEqual(4);
      }
    }
    const checkbox = row.getByTestId('checkbox-item-ap');
    const selectAll = page.getByTestId('checkbox-select-all-items');
    for (const box of [selectAll, checkbox, page.getByTestId('checkbox-location-third-floor')]) {
      await expect(box).toHaveCSS('width', '14px');
    }
    await expect(selectAll).toBeInViewport();
    await selectAll.click();
    await expect(page.getByTestId('text-selected-count')).toHaveText('2');
    await selectAll.click();
    await expect(page.getByTestId('text-selected-count')).toHaveText('0');
    await checkbox.click();
    await expect(page.getByTestId('text-selected-count')).toHaveText('1');
    await checkbox.click();
    await expect(page.getByTestId('text-selected-count')).toHaveText('0');
    const renameLocation = page.getByRole('button', { name: 'Rename location Third Floor' });
    const renameSystem = page.getByRole('button', { name: 'Rename system Network' });
    const buttons = await Promise.all([renameLocation, renameSystem].map(measure));
    const system = await measure(page.getByTestId('header-system-network').getByText('Network', { exact: true }));
    expect(buttons[1].left - system.right).toBeGreaterThanOrEqual(0);
    expect(buttons[1].left - system.right).toBeLessThanOrEqual(10);
    for (const [index, field] of ['location', 'system'].entries()) {
      await [renameLocation, renameSystem][index].click();
      const input = page.getByTestId(`input-rename-${field}`);
      await expect(input).toBeFocused();
      const cancel = page.getByTestId(`button-rename-${field}-cancel`);
      expect((await measure(cancel)).right).toBeLessThanOrEqual(width);
      await cancel.click();
      await expect(input).toBeHidden();
    }
    const saved = () => page.waitForResponse(response =>
      response.url().endsWith('/api/projects/items/ap') && response.request().method() === 'PATCH' && response.ok());
    await editTitle.fill('Wireless AP');
    await Promise.all([saved(), editTitle.press('Enter')]);
    await required.fill('-1');
    await required.press('Enter');
    await expect(required).toHaveValue('12');
    await required.fill('15');
    await Promise.all([saved(), required.press('Enter')]);
    await ordered.fill('7');
    await Promise.all([saved(), ordered.press('Enter')]);
    await Promise.all([saved(), location.selectOption(pickup)]);
    await page.reload();
    await expect(title).toHaveText('Wireless AP');
    await page.getByTestId('button-toggle-edit-mode').click();
    await expect(required).toHaveValue('15');
    await expect(ordered).toHaveValue('7');
    await expect(location).toHaveValue(pickup);
    expect((await measure(location)).right).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('a scrolled material stays in place through Edit and Done', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await page.route('**/api/projects/projects/qa/items', route => route.fulfill({ json:
    Array.from({ length: 20 }, (_, i) => ({
      id: String(i), projectId: 'qa', location: 'Third Floor', system: 'Network',
      itemName: i % 2 ? name : 'UniFi UPS 2U', qtyRequired: 1, qtyOrdered: 1, installed: 'Yes', lastUpdatedStatus1: 'Onsite',
    })),
  }));
  await page.goto('/jobs/projects/qa');
  const row = page.getByTestId('row-item-10').filter({ visible: true });
  await row.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await row.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const anchor = (await measure(row)).middle;
  for (const button of ['button-toggle-edit-mode', 'button-cancel-edit-mode']) {
    await page.getByTestId(button).click();
    await expect(page.getByTestId(button)).toBeHidden();
    expect(Math.abs((await measure(row)).middle - anchor)).toBeLessThanOrEqual(1);
  }
});

test('materials show the current room and system during scrolling', async ({ page }) => {
  const groups = [['Kitchen','Audio'], ['Kitchen','Network'], ['Office','Network']];
  await page.route('**/api/projects/projects/qa/items', route => route.fulfill({ json:
    groups.flatMap(([location, system], group) => Array.from({length: 24}, (_, i) => ({
      id: group+'-'+i, projectId:'qa', location, system,
      itemName: ['Ceiling speaker','Wi-Fi access point','Network switch'][group]+' '+String(i+1).padStart(2,'0'),
      qtyRequired:1, qtyOrdered:1, installed:'No', lastUpdatedStatus1:'Stock',
    }))),
  }));
  await page.goto('/jobs/projects/qa');
  const bar = page.getByTestId('materials-path');
  const row = (group:number) => page.getByTestId('row-item-'+group+'-12').filter({visible:true});
  await row(0).waitFor();
  await page.evaluate(()=>document.fonts.ready);
  await expect(bar).toBeHidden();
  for (const index of [1,2,0]) {
    await row(index).evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await expect(bar).toHaveText(groups[index].join(''));
    const header = await page.locator('[data-shell-header]').boundingBox();
    const pinned = await bar.boundingBox();
    expect(pinned!.y).toBeCloseTo(header!.y + header!.height, 0);
    expect(pinned!.x).toBeCloseTo(header!.x, 0);
    expect(pinned!.width).toBeCloseTo(header!.width, 0);
  }
  await page.getByTestId('project-header').evaluate(el=>el.scrollIntoView({behavior:'instant'}));
  await expect(bar).toBeHidden();
});

test('mobile materials search follows the keyboard through filtering, panning and dismissal', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/jobs/projects/qa');
  const search = page.getByTestId('input-search-items-mobile');
  const visibleBottom = () => search.evaluate(el => Math.round(el.getBoundingClientRect().bottom));
  const viewport = (height: number, offsetTop: number, event: string) =>
    page.evaluate(({ height, offsetTop, event }) => {
      const vv = window.visualViewport!;
      Object.defineProperties(vv, {
        height: { configurable: true, value: height },
        offsetTop: { configurable: true, value: offsetTop },
      });
      vv.dispatchEvent(new Event(event));
    }, { height, offsetTop, event });

  await expect(search).toBeVisible();
  const resting = await visibleBottom();
  const appearance = () => search.evaluate(el => {
    const { borderRadius, borderColor, backgroundColor } = getComputedStyle(el);
    return { borderRadius, borderColor, backgroundColor };
  });
  const idle = await appearance();
  await search.focus();
  await viewport(502, 0, 'resize');
  await expect.poll(visibleBottom).toBe(494);
  await search.fill('UniFi');
  expect(await appearance()).toEqual(idle);
  await expect(page.getByTestId('row-item-ap')).toHaveCount(0);
  await expect(search).toBeFocused();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const result = page.getByTestId('row-item-ups').filter({ visible: true });
  await expect.poll(() => result.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(450);
  await viewport(502, 60, 'scroll');
  await expect.poll(visibleBottom).toBe(554);
  await search.fill('No matching equipment');
  await expect(search).toBeFocused();
  await expect.poll(visibleBottom).toBe(554);
  await search.press('Enter');
  await expect(search).not.toBeFocused();
  await expect(search).toHaveValue('No matching equipment');
  await expect.poll(visibleBottom).toBe(resting);
  await viewport(852, 0, 'resize');
  await expect.poll(visibleBottom).toBe(resting);
});

test('Item Details accepts and saves room, pickup and delivery menu taps', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Touch interaction in the phone editor');
  await page.goto('/jobs/projects/qa');
  const resize = (height: number) => page.evaluate(h => {
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: h });
    window.visualViewport!.dispatchEvent(new Event('resize'));
  }, height);
  await page.getByTestId('button-view-ap').filter({ visible: true }).tap();
  for (const [id, value] of [
    ['input-location', 'Kitchen'],
    ['select-pickup-location-1', pickup],
    ['select-status-1', 'Ready'],
  ]) {
    const trigger = page.getByTestId(id);
    await trigger.tap();
    const search = page.locator('[cmdk-input]');
    await expect(search).toBeVisible();
    await expect(search).toHaveAccessibleName(id === 'input-location' ? 'Room' : id === 'select-pickup-location-1' ? 'Pickup location' : 'Delivery status');
    await expect(search).toHaveAttribute('data-field-variant', 'embedded');
    await expect(page.locator('[cmdk-input-wrapper]')).toHaveCSS('border-radius', '999px');
    await expect(search).not.toBeFocused();
    await search.tap();
    await expect(search).toBeFocused();
    await resize(370);
    const list = page.locator('[cmdk-list]');
    await expect.poll(() => list.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(358);
    await expect.poll(() => search.evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThan(200);
    if (id === 'input-location') {
      await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
      expect(await list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
      await expect(search).toBeInViewport();
    }
    await search.fill(value.slice(0, 3));
    await page.getByRole('option', { name: value, exact: true }).tap();
    await expect(trigger).toContainText(value);
    await expect(search).toHaveCount(0);
    await resize(page.viewportSize()!.height);
  }
  await page.getByTestId('installHoursPerUnit').fill('0.75');
  await page.getByTestId('programmingHoursPerUnit').fill('0');
  const saved = page.waitForRequest(req => req.method() === 'PATCH' && req.url().endsWith('/api/projects/items/ap'));
  await page.getByTestId('button-save-item').tap();
  expect((await saved).postDataJSON()).toMatchObject({
    location: 'Kitchen', pickupLocation1: pickup, lastUpdatedStatus1: 'Ready', installHoursPerUnit: 0.75, programmingHoursPerUnit: 0,
  });
});

test('labor estimates switch from installed to required units at every level', async ({ page }) => {
  // The app replaces the ID path with the project slug. Bind this fixture to
  // the items request so it is stable whichever side of navigation it reaches.
  const item = projectItem();
  await page.route('**/api/projects/projects/qa/items', route => route.fulfill({ json: [
    { ...item, qtyInstalled: 2, installHoursPerUnit: 1.5, programmingHoursPerUnit: 0.25 },
    { ...item, id: 'tv', system: 'Video', itemName: 'TV', qtyRequired: 1, installed: 'Yes', installHoursPerUnit: 2, programmingHoursPerUnit: 0 },
    { ...item, id: 'rack', location: 'Office', itemName: 'Rack', qtyRequired: 1, installed: 'Yes', installHoursPerUnit: 1, programmingHoursPerUnit: 1 },
  ] }));
  await page.goto('/jobs/projects/qa');
  const project = page.getByTestId('project-labor');
  const room = page.locator('[data-material-room="Third Floor"]');
  const system = room.getByTestId('header-system-network');
  const row = room.getByTestId('row-item-ap').filter({ visible: true });
  await expect(project).toContainText('7.5 h');
  await expect(room.getByTestId('labor-line').first()).toContainText('5.5 h total');
  await expect(system).toContainText('3.5 h total');
  await expect(row).toContainText('Install 3 h');
  await expect(row).toContainText('Programming 0.5 h');
  await project.getByRole('button', { name: 'All required' }).click();
  await expect(row).toContainText('21 h total');
  await expect(system).toContainText('21 h total');
  await expect(room.getByTestId('labor-line').first()).toContainText('23 h total');
  await expect(project).toContainText('25 h');
  await project.getByRole('button', { name: 'Installed' }).click();
  await expect(project).toContainText('7.5 h');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});
