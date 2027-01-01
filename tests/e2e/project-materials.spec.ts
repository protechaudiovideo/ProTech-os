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
    const requiredValue = row.getByTestId('text-qty-required-ap').filter({ visible: true });
    await expect(title).toHaveText(name);
    await expect(shortRow).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await title.evaluate(el => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight))).toBeGreaterThanOrEqual(1.9);
    const heights = await rowHeights();
    expect(heights[0]).toBeLessThanOrEqual(90);
    expect(heights[1]).toBeLessThanOrEqual(heights[0]);
    await expect(requiredValue).toHaveText('12');
    await expect(row.getByTestId('text-qty-ordered-ap').filter({ visible: true })).toHaveText('1');
    await expect(row.getByTestId('text-pickup-ap').filter({ visible: true })).toHaveText('—');
    await expect(row.locator('input,textarea,select')).toHaveCount(0);

    await page.getByTestId('button-toggle-edit-mode').click();
    const editTitle = row.getByTestId('input-item-name-ap');
    const required = row.getByTestId('input-qty-required-ap');
    const ordered = row.getByTestId('input-qty-ordered-ap');
    const location = row.getByTestId('select-pickup-location-ap');
    await expect(editTitle).toHaveValue(name);
    await expect(location).toHaveValue('');
    await expect(required).toHaveValue('12');
    await expect(required).toBeEditable();
    const fieldsInEdit = await Promise.all([required, ordered, location].map(measure));
    const centers = fieldsInEdit.map(box => (box.left + box.right) / 2);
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

test('large text keeps installation and bulk selection inside their controls', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/jobs/projects/qa');
  await page.getByTestId('button-toggle-edit-mode').click();
  await page.evaluate(() => { document.documentElement.style.fontSize = '125%'; });
  const installed = page.getByTestId('button-toggle-installed-ap').filter({ visible: true });
  await expect(installed).toBeVisible();
  const excess = (el: Element) => el.scrollWidth - el.clientWidth;
  await expect.poll(() => installed.evaluate(excess)).toBeLessThanOrEqual(1);
  const toolbar = page.getByTestId('floating-action-bar');
  const label = toolbar.locator('label');
  await expect.poll(() => label.evaluate(excess)).toBeLessThanOrEqual(1);
  await toolbar.getByTestId('checkbox-select-all-items').click();
  await expect(toolbar.getByTestId('text-selected-count')).toHaveText('2');
  await expect.poll(() => label.evaluate(excess)).toBeLessThanOrEqual(1);
});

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
    await expect(bar.locator(index === 2 ? 'svg.lucide-lamp-desk' : 'svg.lucide-cooking-pot')).toBeVisible();
    const header = await page.locator('[data-shell-header]').boundingBox();
    const pinned = await bar.boundingBox();
    expect(pinned!.y).toBeCloseTo(header!.y + header!.height, 0);
    expect(pinned!.x).toBeCloseTo(header!.x, 0);
    expect(pinned!.width).toBeCloseTo(header!.width, 0);
    if (page.viewportSize()!.width >= 768) {
      const rooms = page.getByTestId('project-rooms');
      await expect(rooms).toBeInViewport();
      expect((await rooms.boundingBox())!.y).toBeGreaterThanOrEqual(pinned!.y + pinned!.height);
    }
  }
  // The room bar covers the incoming heading at this transition.
  await page.locator('[data-material-room="Office"]').evaluate(el => {
    const bar = document.querySelector('[data-testid="materials-path"]')!.getBoundingClientRect();
    window.scrollBy({ top: el.getBoundingClientRect().top - bar.top - 5, behavior: 'instant' });
  });
  await expect(bar).toContainText('Office');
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

test('short phone material search reveals the match and empty message above the floating input', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/jobs/projects/qa');
  const search = page.getByTestId('input-search-items-mobile');
  const match = page.getByTestId('row-item-ups').filter({ visible: true });
  const aboveSearch = async (target: Locator) => {
    await expect.poll(async () => {
      const row = await target.boundingBox();
      const dock = await search.boundingBox();
      return !!row && !!dock && row.y > 0 && row.y + row.height <= dock.y;
    }).toBe(true);
    await expect(search).toBeFocused();
  };
  await match.waitFor();
  await search.fill('UniFi');
  await aboveSearch(match);
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 278 });
    window.visualViewport!.dispatchEvent(new Event('resize'));
  });
  await aboveSearch(match);
  await search.fill('Unused name');
  await aboveSearch(page.getByText('Try adjusting your search'));
  await search.fill('UniFi');
  await aboveSearch(match);
  // Let the user scroll back to the project details without pulling the row back up.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('Item Details accepts and saves room, pickup and delivery menu taps', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Touch interaction in the phone editor');
  await page.goto('/jobs/projects/qa');
  const resize = (height: number) => page.evaluate(h => {
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: h });
    window.visualViewport!.dispatchEvent(new Event('resize'));
  }, height);
  await page.getByTestId('button-item-menu-ap').tap();
  await page.getByTestId('menu-edit-ap').tap();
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

test('planned labor is the default, with a single interactive total at every level', async ({ page, isMobile }) => {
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
  await expect(project).toContainText('Planned labor');
  await expect(project).toContainText('25h');
  await expect(room.getByTestId('labor-line').first()).toHaveText('23h');
  await expect(system.getByTestId('labor-line')).toHaveText('21h');
  const trigger = row.getByTestId('labor-line');
  await expect(trigger).toHaveText('21h');
  await expect(row).not.toContainText('Programming');
  const split = page.getByTestId('labor-breakdown').filter({ visible: true }).first();
  if (!isMobile) {
    await trigger.hover();
    await expect(split).toContainText('Install 18h');
    await page.mouse.move(0, 0, { steps: 12 });
    await expect(split).toBeHidden();
  }
  if (isMobile) await trigger.tap();
  else await trigger.click();
  await expect(split).toContainText('Programming 3h');
  await expect(split).toContainText('12 required');
  await page.keyboard.press('Escape');
  await expect(split).toBeHidden();
  await system.getByTestId('labor-line').click();
  await expect(split).toContainText('Install 18h');
  await expect(row).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(split).toBeHidden();
  await project.click();
  await page.getByRole('menuitemradio', { name: 'Installed' }).click();
  await expect(project).toContainText('7h 30m');
  await expect(room.getByTestId('labor-line').first()).toHaveText('5h 30m');
  await expect(system.getByTestId('labor-line')).toHaveText('3h 30m');
  await expect(trigger).toHaveText('3h 30m');
  await trigger.click();
  await expect(split).toContainText('Install 3h');
  await expect(split).toContainText('Programming 30m');
  await page.keyboard.press('Escape');
  await expect(split).toBeHidden();
  await project.click();
  await page.getByRole('menuitemradio', { name: 'All required' }).click();
  await expect(project).toContainText('25h');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test('All Devices leaves the installed quantity visible beside the rooms column', async ({ page }) => {
  await page.route('**/api/projects/projects/qa/items', route => route.fulfill({ json: [
    { ...projectItem(), qtyRequired: 123, installed: 'Yes' },
    { ...projectItem(), id: 'ups', itemName: 'UPS', location: 'Kitchen' },
  ] }));
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto('/jobs/projects/qa');
  await page.getByTestId('button-item-view-filter').click();
  await page.getByTestId('menu-item-view-devices').click();
  const list = page.getByTestId('all-devices-list');
  const row = list.getByTestId('device-summary-row').filter({ visible: true, hasText: name });
  const installed = row.getByTestId('device-summary-installed');
  for (const [width, scale] of [[768, 100], [820, 125], [1440, 100]]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(size => { document.documentElement.style.fontSize = size + '%'; }, scale);
    await expect(installed).toContainText('123/123');
    // A narrow desktop window can also keep the full sidebar open. In that
    // case allow the table's own horizontal scroll, never a clipped value.
    const overflow = await installed.evaluate(cell => {
      const list = cell.closest('[data-testid="all-devices-list"]')!;
      for (let el = cell.parentElement; el && el !== list; el = el.parentElement) {
        if (getComputedStyle(el).overflowX === 'auto') el.scrollLeft = el.scrollWidth;
      }
      return cell.getBoundingClientRect().right - list.getBoundingClientRect().right;
    });
    expect(overflow, `Installed at ${width}px, ${scale}%`).toBeLessThanOrEqual(1);
    expect(await installed.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
});

test('phone room and project strips scroll independently without changing selection', async ({ page }) => {
  const rooms = ['Backyard','Bedroom','Den','Gym','Kitchen','Lobby','Patio','Rack'];
  await page.route('**/api/projects/projects/qa/items', route => route.fulfill({ json: rooms.map((location,i) =>
    ({ ...projectItem(), id: String(i), location, itemName: location + ' speaker', modelPartSku: 'XYZ00' + i })) }));
  await page.setViewportSize({ width:393,height:852 });
  await page.goto('/jobs/projects/qa');
  const rows = page.locator('[data-testid^=row-item-]:visible');
  await expect(rows).toHaveCount(rooms.length);
  for (const width of [320,393,767,768,820]) {
    await page.setViewportSize({ width, height:852 });
    const shortcuts = page.getByTestId('section-job-details');
    const roomNav = page.getByTestId('project-rooms');
    for (const group of [shortcuts, roomNav]) {
      if(width < 768) {
        const strip = group.locator('[data-choice-scroll]');
        await expect(strip).toHaveCount(1);
        expect(await strip.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
        await strip.evaluate(el=>el.scrollLeft=el.scrollWidth);
        await expect(group.getByRole('button').last()).toBeInViewport();
        await expect(rows).toHaveCount(rooms.length);
      } else await expect(group.locator('[data-choice-scroll]')).toHaveCount(0);
    }
    const sizes = await shortcuts.locator('a,button').evaluateAll(elements=>elements.map(el=>el.getBoundingClientRect().width));
    await expect(shortcuts.getByRole('button', { name: 'Notes', exact: true })).toBeVisible();
    await expect(shortcuts.getByTestId('link-project-proposal')).toHaveAccessibleName('Proposals');
    expect(sizes.length).toBe(7);
    expect(Math.max(...sizes)-Math.min(...sizes)).toBeLessThanOrEqual(1);
    const passwords = page.getByTestId('button-toggle-wifi-details');
    await expect(passwords).toHaveAccessibleName('Passwords');
    if (width >= 768) {
      expect(await shortcuts.locator('a,button').evaluateAll(els =>
        els.every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
      await shortcuts.evaluate(el => { el.scrollLeft = el.scrollWidth; });
      await expect(passwords).toBeInViewport({ ratio: 0.99 });
    }
    await roomNav.getByRole('button',{name:/^Rack/}).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Rack speaker');
    await roomNav.getByRole('button',{name:/^All rooms/}).click();
    await expect(rows).toHaveCount(rooms.length);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  }
});

test('room labels wrap before crowding the edges or clipping the item count', async ({page}) => {
  const names = ['Basement Rack', 'Kitchen', 'Outdoor Terrace', 'West Wing Office'];
  await page.route('**/api/projects/projects/qa/items', route => route.fulfill({json:
    names.map((location, index) => ({ ...projectItem(), id: String(index), location }))}));
  await page.setViewportSize({width: 430, height: 852});
  await page.goto('/jobs/projects/qa');
  const rooms = page.getByTestId('project-rooms');
  for (const width of [430, 412, 393, 320, 820, 1440]) {
    await page.setViewportSize({width, height: 852});
    await expect(rooms).toHaveAttribute('aria-label', 'Rooms');
    await expect(rooms.locator('[data-choice-scroll]')).toHaveCount(width < 768 ? 1 : 0);
    await page.evaluate(() => document.fonts.ready);
    for (const name of names) {
      const label = rooms.getByText(name, {exact: true});
      const inset = await label.evaluate(el => {
        // A DOM Range includes hidden lines beyond the two-line ellipsis.
        const text = el.getBoundingClientRect();
        const button = el.closest('button')!.getBoundingClientRect();
        const count = el.parentElement?.nextElementSibling?.getBoundingClientRect();
        return {
          horizontal: Math.min(text.left - button.left, (count?.left ?? button.right) - text.right),
          vertical: Math.min(text.top - button.top, button.bottom - text.bottom),
          lines: text.height / parseFloat(getComputedStyle(el).lineHeight),
        };
      });
      expect(inset.horizontal, name + ' at ' + width).toBeGreaterThanOrEqual(width < 360 ? 5.5 : 7.5);
      expect(inset.vertical, name + ' at ' + width).toBeGreaterThanOrEqual(3);
      expect(inset.lines).toBeLessThanOrEqual(2);
    }
  }
});

test('room buttons show at most two lines and filter by the full subroom path', async ({ page }) => {
  const long = 'Home Theater Equipment Storage';
  const paths = ['Basement > Rack Room', 'Office > Rack Room', 'Main > Hall > ' + long, 'Kitchen'];
  await page.route('**/api/projects/projects/qa/items', route => route.fulfill({ json:
    paths.map((location, i) => ({ ...projectItem(), location, id: String(i), itemName: 'Speaker ' + i })) }));
  await page.goto('/jobs/projects/qa');
  const rooms = page.getByTestId('project-rooms');
  for (const width of [320, 393, 1440]) {
    await page.setViewportSize({ width, height: 852 });
    await expect(rooms.locator('[data-choice-scroll]')).toHaveCount(width < 768 ? 1 : 0);
    await expect(rooms.getByText('Rack Room', { exact: true })).toHaveCount(2);
    const lines = await rooms.getByText(long, { exact: true }).evaluate(el =>
      el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
    expect(lines).toBeLessThanOrEqual(2);
    for (const i of [0, 1]) {
      await rooms.getByRole('button', { name: new RegExp('^' + paths[i]) }).click();
      const rows = page.locator('[data-testid^=row-item-]:visible');
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText(['Speaker ' + i]);
    }
  }
});

test('All three per-unit labor values fit the narrow project item editor', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/jobs/projects/qa');
  await page.getByTestId('button-add-item').filter({ visible: true }).click();
  const fields = ['prewireHoursPerUnit', 'installHoursPerUnit', 'programmingHoursPerUnit'].map(name => page.getByTestId(name));
  for (const field of fields) await field.fill('0.333333');
  for (const fontSize of ['100%', '125%']) {
    await page.evaluate(size => { document.documentElement.style.fontSize = size; }, fontSize);
    await fields[1].scrollIntoViewIfNeeded();
    for (const field of fields) {
      await expect(field).toHaveValue('0.333333');
      await expect.poll(() => field.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
    const boxes = await Promise.all(fields.map(measure));
    const offset = (key: 'middle' | 'left') => Math.max(...boxes.map(box => box[key])) - Math.min(...boxes.map(box => box[key]));
    if (fontSize === '100%') expect(offset('middle')).toBeLessThanOrEqual(1);
    else expect(Math.min(offset('left'), offset('middle'))).toBeLessThanOrEqual(1);
  }
});

test('prewire appears separately in the project, room and product estimates', async ({ page }) => {
  const cable = { ...projectItem(), qtyRequired: 3, prewireHoursPerUnit: 5, installHoursPerUnit: 0, programmingHoursPerUnit: 0 };
  await page.route('**/api/projects/projects/qa/items', route => route.fulfill({ json: [cable] }));
  await page.route(url => url.pathname === '/api/projects/items/ap', route => route.fulfill({ json: cable }));
  await page.goto('/jobs/projects/qa');
  await expect(page.getByTestId('project-labor')).toContainText('15h');
  await expect(page.getByRole('region', { name: 'Estimated labor' })).toContainText('Prewire15h');
  const room = page.locator('[data-material-room="Third Floor"]');
  await expect(room.getByTestId('labor-line').first()).toHaveText('15h');
  await room.getByTestId('row-item-ap').filter({ visible: true }).getByTestId('labor-line').click();
  await expect(page.getByTestId('labor-breakdown').filter({ visible: true }).first()).toContainText('Prewire 15h');
  await page.keyboard.press('Escape');
  await page.getByTestId('button-view-ap').filter({ visible: true }).click();
  await expect(page.getByTestId('prewireHoursPerUnit')).toHaveText('5h');
});

test('room icons reflect the specific location and preserve the full filter name', async ({ page, isMobile }) => {
  const cases = [
    ['Basement > Rack Room', 'server'], ['Master Bedroom › Master Bathroom', 'bath'],
    ['Gym (Basement)', 'dumbbell'], ['BEDROOM2', 'bed-double'], ['Living Room', 'sofa'],
    ['Backyard', 'trees'], ['Garage', 'car-front'], ['West Wing', 'map-pin'],
  ];
  await page.route('**/api/projects/projects/qa/items', route => route.fulfill({ json:
    cases.map(([location], index) => ({ ...projectItem(), id: String(index), location })) }));
  await page.goto('/jobs/projects/qa');
  const nav = page.getByTestId('project-rooms');
  for (const [room, icon] of cases) {
    const section = page.locator(`[data-material-room="${room}"]`);
    await expect(section.locator(`svg.lucide-${icon}`).first()).toHaveAttribute('aria-hidden', 'true');
    if (!isMobile) {
      const choice = nav.getByRole('button', { name: room + ' 1', exact: true });
      await expect(choice.locator(`svg.lucide-${icon}`)).toBeVisible();
    }
  }
});
