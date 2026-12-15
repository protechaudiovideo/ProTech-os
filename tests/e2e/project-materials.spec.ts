import { expect, test, type Locator } from '@playwright/test';
import { MODULES } from '../../shared/modules';

test.use({ serviceWorkers: 'block' });

const name = 'Wireless access point with mounting bracket and power supply for the third floor';
const pickup = 'Warehouse — counter next to the loading dock';

test.beforeEach(async ({ page, baseURL }) => {
  const modules = MODULES.map(m => ({ ...m, level: 'manage' }));
  const user = { id: 'qa', name: 'Tester', email: 'tester@example.invalid', role: 'admin', isAdmin: true,
    access: Object.fromEntries(modules.map(m => [m.key, m.level])) };
  const project = { id: 'qa', name: 'Sample', createdAt: '2026-01-01', customerName: 'Test', status: 'Active', totalItems: 1, stats: {} };
  const item = { id: 'ap', projectId: project.id, location: 'Third Floor', system: 'Network', itemName: name,
    qtyRequired: 12, qtyOrdered: 1, pickupLocation1: null, installed: 'No', lastUpdatedStatus1: 'Stock' };
  const data: Record<string, unknown> = {
    '/api/auth/state': { user }, '/api/modules': modules, '/api/inbox/count': { open: 0 },
    '/api/notifications': { items: [], unread: 0 }, '/api/notifications/preferences': { categories: [] },
    '/api/projects/auth/user': user, '/api/projects/settings/features': {},
    '/api/projects/projects': [project], '/api/projects/projects/qa': project,
    '/api/projects/projects/qa/items': [item], '/api/projects/projects/qa/comment-counts': {},
    '/api/projects/projects/qa/technician-checklist': { items: [] },
    '/api/projects/dropdown-options': [{ id: 'dock', type: 'pickup_location', isActive: true, value: pickup }],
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
  const { fontFamily, fontSize, fontWeight } = getComputedStyle(el);
  return { left, right, middle: top + height / 2, font: [fontFamily, fontSize, fontWeight] };
});

for (const width of [320, 393, 412]) {
  test(`Project material values align and stay editable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 852 });
    await page.goto('/jobs/projects/qa');
    await page.getByTestId('button-toggle-edit-mode').click();
    const row = page.getByTestId('row-item-ap').filter({ visible: true });
    const required = row.getByText('12', { exact: true });
    const ordered = row.getByTestId('input-qty-ordered-ap');
    const location = row.getByTestId('select-pickup-location-ap');
    await expect(row.getByTestId('input-item-name-ap')).toHaveValue(name);
    await expect(location).toHaveValue('');
    await expect(required).toBeVisible();
    expect(await required.evaluate(el => el.matches('input, select, [contenteditable=true]'))).toBe(false);
    await page.evaluate(() => document.fonts.ready);

    for (const fields of [
      ['Required', 'Ordered', 'Pickup'].map(label => row.getByText(label, { exact: true })),
      [required, ordered, location],
    ]) {
      const boxes = await Promise.all(fields.map(measure));
      for (const [i, box] of boxes.entries()) {
        expect(box.font).toEqual(boxes[0].font);
        expect(Math.abs(box.middle - boxes[0].middle)).toBeLessThanOrEqual(1);
        if (i) expect(box.left - boxes[i - 1].right).toBeGreaterThanOrEqual(4);
      }
    }
    const renameLocation = page.getByRole('button', { name: 'Rename location Third Floor' });
    const renameSystem = page.getByRole('button', { name: 'Rename system Network' });
    const buttons = await Promise.all([renameLocation, renameSystem].map(measure));
    expect(Math.abs(buttons[0].right - buttons[1].right)).toBeLessThanOrEqual(1);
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
    await ordered.fill('7');
    await Promise.all([saved(), ordered.press('Enter')]);
    await Promise.all([saved(), location.selectOption(pickup)]);
    await page.reload();
    await page.getByTestId('button-toggle-edit-mode').click();
    await expect(required).toBeVisible();
    await expect(ordered).toHaveValue('7');
    await expect(location).toHaveValue(pickup);
    expect((await measure(location)).right).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}
