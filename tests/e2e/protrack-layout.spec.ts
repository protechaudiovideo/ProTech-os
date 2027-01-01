import { expect, test } from '@playwright/test';

// The job lookup returns an object even when a package has no linked projects.
const emptyResponse = (path: string) => /^\/api\/jobs\/package\/[^/]+\/jobs$/.test(path) ? { jobs: [] } : [];

test('Package Track keeps one mobile dock and aligns short and long package tiles', async ({ page }) => {
  const user = { id: 'tester', name: 'Reviewer', email: 'viewer@example.test', access: { protrack: 'manage' } };
  const packages = ['Amp', 'Recessed media enclosure with power supply and mounting accessories', 'X'.repeat(120)]
    .map((name, i) => ({
      id: 'p' + i, name, trackingNumber: String(55000000345 + i), carrier: 'ups', status: 'in_transit',
      poNumber: i ? 'Customer' : null, deliveryLocation: 'Warehouse', currentLocation: i ? 'City, PA' : 'Long location '.repeat(8),
      estimatedDelivery: '2026-12-17T12:00:00Z', actualDelivery: null, photos: [], isArchived: false,
      labels: Array.from({ length: i * 2 }, (_, j) => ({ id: 'l' + j, name: 'Vendor ' + j, color: '#d8564a' })),
    }));
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user },
    '/api/protrack/auth/user': { ...user, role: 'admin' },
    '/api/protrack/packages/active': packages,
    '/api/protrack/packages': packages,
    '/api/protrack/packages/counts': { deployed: packages.length, processed: 0, canceled: 0 },
    '/api/protrack/packages/returns': { packages: [], canOpenReturn: false, canEdit: true },
    '/api/protrack/email/settings': { lastEmailScan: null },
    '/api/purchasing/native-returns': { items: [] },
  };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ json: fixtures[path] ?? emptyResponse(path) });
  });
  await page.addInitScript(() => localStorage.setItem('protrack-view-choice', 'grid'));
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/protrack/?packageId=missing');
  const missing = page.getByRole('alert').filter({ hasText: 'This package is unavailable.' });
  await expect(missing).toBeInViewport({ ratio: 1 });
  await missing.getByRole('button', { name: 'Dismiss' }).click();
  await expect(missing).toBeHidden();
  await expect(page).not.toHaveURL(/packageId=/);
  const picker = page.getByRole('button', { name: 'Package Track sections' });
  const sections = page.getByRole('menu');
  await picker.click();
  await expect(sections.getByTestId('tab-packages')).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
  const dock = page.locator('.pilot-dock');
  const search = dock.getByRole('searchbox', { name: 'Search packages' });
  const camera = dock.getByRole('button', { name: 'Take package photo' });
  await expect(search).toBeInViewport();
  await expect(camera).toBeInViewport();
  await expect(page.getByRole('searchbox', { name: 'Search packages' })).toHaveCount(1);
  expect((await search.boundingBox())!.x + (await search.boundingBox())!.width).toBeLessThan((await camera.boundingBox())!.x);
  await expect(dock.getByRole('button')).toHaveCount(1);
  const counts = page.getByRole('group', { name: 'Package counts' });
  await expect(counts.locator('button[aria-pressed]')).toHaveCount(5);
  const total = counts.getByRole('button', { name: 'Total 3' });
  await expect(total).toHaveAttribute('aria-pressed', 'true');
  const pending = counts.getByRole('button', { name: 'Pending 0' });
  await pending.press('Enter');
  await expect(pending).toHaveAttribute('aria-pressed', 'true');
  await expect(total).toHaveAttribute('aria-pressed', 'false');
  const cards = page.locator('[data-package-card]');
  await expect(cards).toHaveCount(0);
  await total.click();
  await expect(total).toHaveAttribute('aria-pressed', 'true');
  await expect(pending).toHaveAttribute('aria-pressed', 'false');
  await expect(cards).toHaveCount(packages.length);
  await expect(page.getByTestId('card-package-p2').locator('[data-testid^="badge-label-"]')).toHaveCount(1);
  await expect(page.getByTestId('button-add-label-p2')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  for (const width of [393, 320, 768]) {
    await page.setViewportSize({ width, height: 852 });
    if (width < 768) {
      const photo = (await camera.boundingBox())!;
      const field = (await search.boundingBox())!;
      expect(photo.width).toBe(photo.height);
      expect(photo.x).toBeGreaterThan(field.x + field.width);
      expect(photo.y + photo.height / 2).toBeCloseTo(field.y + field.height / 2, 0);
    }
    await expect(page.getByTestId('button-camera-capture-p0')).toHaveCount(width < 768 ? 1 : 0);
    await expect(page.getByTestId('button-gallery-upload-p0')).toBeVisible();
    await expect(counts.getByText('In transit', { exact: true })).toBeVisible();
    await expect(counts.getByRole('button', { name: 'Out for delivery 0' })).toBeVisible();
    // A one-line name should not reserve a second blank line. Compare the actual
    // data columns and action alignment even as long names and locations wrap.
    const layout = await cards.evaluateAll(nodes => nodes.map(card => {
      const box = (prefix: string) => card.querySelector(`[data-testid^="${prefix}"]`)!.getBoundingClientRect();
      const title = card.querySelector<HTMLElement>('[data-testid^="text-package-name-"]')!;
      const titleStyle = getComputedStyle(title);
      const titleBox = title.getBoundingClientRect();
      const number = card.querySelector('[data-testid^="link-tracking-"] span')!.getBoundingClientRect();
      const tracking = box('button-copy-tracking-');
      const camera = box(innerWidth < 768 ? 'button-camera-capture-' : 'button-gallery-upload-');
      const destination = box('badge-delivery-location-card-');
      const order = card.querySelector('[data-testid^="badge-po-"],[data-testid^="button-add-po-"]')!.getBoundingClientRect();
      const bounds = card.getBoundingClientRect();
      return {
        edgeImbalance: Math.abs((titleBox.top - bounds.top) - (bounds.bottom - number.bottom)),
        lines: Math.round(title.offsetHeight / parseFloat(titleStyle.lineHeight)),
        clamp: titleStyle.webkitLineClamp,
        orderSeparation: destination.left - order.right,
        cameraOffset: Math.round(bounds.right - camera.right),
        destinationOffset: Math.round(bounds.right - destination.right),
        cameraAlignment: Math.abs(camera.top + camera.height / 2 - tracking.top - tracking.height / 2),
        gap: camera.left - tracking.right,
        excess: card.scrollWidth - card.clientWidth,
      };
    }));
    expect(layout[0].lines).toBe(1);
    expect(layout[2].lines).toBe(2);
    for (const tile of layout) {
      expect(tile.edgeImbalance).toBeLessThanOrEqual(3);
      expect(tile.clamp).toBe('2');
      expect(tile.lines).toBeLessThanOrEqual(2);
      expect(tile.orderSeparation).toBeGreaterThan(0);
      expect(tile.cameraOffset).toBe(layout[0].cameraOffset);
      expect(tile.destinationOffset).toBe(layout[0].destinationOffset);
      expect(tile.cameraAlignment).toBeLessThan(1);
      expect(tile.gap).toBeGreaterThanOrEqual(0);
      expect(tile.excess).toBeLessThanOrEqual(1);
    }
  }
  // Width depends on the available column after the sidebar. In particular,
  // 1200px puts the counters and the view selector on one compact row.
  const view = page.getByRole('group', { name: 'Package view' });
  const icons = page.getByRole('group', { name: 'Package layout' });
  const checkPeerWidths = async (width: number, enlarged = false) => {
    await page.setViewportSize({ width, height: 852 });
    const mobile = width < 768;
    const summary = counts.locator('[data-choice-summary]');
    await expect(summary).toHaveCount(mobile ? 1 : 0);
    await expect(counts.locator('button[aria-pressed]')).toHaveCount(5);
    if (mobile) {
      await expect(summary.getByRole('button', { name: 'Total 3' })).toBeVisible();
      const pill = (await total.boundingBox())!;
      const row = (await pending.boundingBox())!;
      expect(pill.y + pill.height).toBeLessThan(row.y);
      expect(Math.abs(pill.x - row.x)).toBeLessThanOrEqual(1);
      expect(await total.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
    if (!enlarged) {
      const track = (await view.boundingBox())!;
      const tools = (await icons.boundingBox())!;
      expect(Math.abs(track.y + track.height / 2 - tools.y - tools.height / 2)).toBeLessThanOrEqual(1);
      expect(track.x + track.width).toBeLessThan(tools.x);
    }
    const checkLabels = !enlarged && [320, 393, 1440].includes(width);
    if (checkLabels) {
      const delivery = counts.getByRole('button', { name: 'Out for delivery 0' });
      await expect.poll(() => delivery.innerText()).toContain(mobile ? 'On truck' : 'Out for delivery');
    }
    for (const group of [counts, view, icons]) {
      const boxes = await group.locator(':scope > button').evaluateAll(controls => controls.map(control => {
        const bounds = control.getBoundingClientRect();
        const value = control.querySelector('[data-choice-count]');
        const label = control.lastElementChild!;
        const labelBox = label.getBoundingClientRect();
        const children = Array.from(control.children, child => child.getBoundingClientRect()).filter(rect => rect.width);
        // Measure the number and caption together in both stacked and inline layouts.
        const above = Math.min(...children.map(r => r.top)) - bounds.top;
        const below = bounds.bottom - Math.max(...children.map(r => r.bottom));
        return {
          width: bounds.width, height: bounds.height, top: value?.getBoundingClientRect().top ?? bounds.top,
          left: labelBox.left - bounds.left, right: bounds.right - labelBox.right,
          captionHeight: labelBox.height, lineHeight: parseFloat(getComputedStyle(label).lineHeight),
          above, below,
          overflow: Math.max(...[control, ...control.querySelectorAll('span')].map(el => el.scrollWidth - el.clientWidth)),
        };
      }));
      expect(boxes).toHaveLength(group === counts ? (mobile ? 4 : 5) : 2);
      if (group === view) expect(boxes[1].width).toBeGreaterThan(boxes[0].width + 1);
      for (const box of boxes) {
        if (group === view) {
          if (!enlarged) {
            expect(box.left).toBeCloseTo(width === 320 ? 12 : 16, 0);
            expect(box.height).toBe(32);
          }
          expect(Math.abs(box.left - boxes[0].left)).toBeLessThanOrEqual(1);
          expect(Math.abs(box.right - boxes[0].left)).toBeLessThanOrEqual(1);
        } else {
          expect(Math.abs(box.width - boxes[0].width), `Peer width at ${width}`).toBeLessThanOrEqual(1);
        }
        if (group === counts && checkLabels) {
          expect(box.captionHeight).toBeLessThanOrEqual(box.lineHeight + 1);
          expect(Math.abs(box.above - box.below), `Vertical insets at ${width}`).toBeLessThanOrEqual(1);
        }
        expect(box.height).toBe(boxes[0].height);
        // Enlarged counts may take a second row. The two switches still fit side by side.
        if (!enlarged || group !== counts) expect(box.top).toBeCloseTo(boxes[0].top, 0);
        expect(box.overflow).toBeLessThanOrEqual(1);
      }
      expect(await group.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
  };
  for (const width of [320, 393, 820, 1200, 1440]) await checkPeerWidths(width);
  const zoom = await page.addStyleTag({ content: 'html { font-size: 125% !important }' });
  for (const width of [320, 768]) await checkPeerWidths(width, true);
  await zoom.evaluate(el => { el.parentNode?.removeChild(el); });
  await page.setViewportSize({ width: 393, height: 852 });
  await page.getByTestId('button-carrier-filter').filter({ visible: true }).click();
  await page.getByTestId('filter-status-canceled').click();
  await expect(page.getByTestId('button-view-active')).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('button-view-active').click();
  await expect(cards).toHaveCount(packages.length);
  await picker.click();
  await sections.getByTestId('tab-returns').click();
  await expect(page.getByTestId('text-returns-title')).toBeVisible();
  await picker.click();
  await sections.getByTestId('tab-photos').click();
  await expect(page).toHaveURL(/\/protrack\/photos$/);
  await expect(page.getByTestId('button-capture-photo')).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByTestId('button-capture-photo')).toHaveCount(0);
  await expect(page.getByTestId('input-photo-file')).toHaveCount(0);
  await expect(page.getByTestId('button-gallery-upload')).toBeVisible();
  await page.setViewportSize({ width: 393, height: 852 });
  await expect(page.getByTestId('button-capture-photo')).toBeVisible();
  await picker.click();
  await expect(page.getByTestId('link-settings')).toBeVisible();
  await expect(page.getByTestId('link-audit-logs')).toBeVisible();
});

test('Package Track keeps Clear inside the rename editor and only saves a confirmed status', async ({ page }) => {
  const user = { id: 'tech', name: 'Tech', email: 'tech@example.test', access: { protrack: 'manage' } };
  const pkg = { id: 'speaker', name: 'Ceiling speaker', trackingNumber: '55000000345', carrier: 'ups',
    status: 'in_transit', photos: [], isArchived: false, labels: [] };
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user }, '/api/protrack/auth/user': { ...user, role: 'admin' },
    '/api/protrack/packages/active': [pkg], '/api/protrack/packages': [pkg],
    '/api/protrack/packages/counts': { deployed: 1, processed: 0, canceled: 0 },
    '/api/protrack/packages/returns': { packages: [], canOpenReturn: false, canEdit: true },
  };
  const writes: unknown[] = [];
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'PATCH') {
      const body = request.postDataJSON();
      writes.push({ path, body });
      Object.assign(pkg, body);
      return route.fulfill({ json: pkg });
    }
    return route.fulfill({ json: fixtures[path] ?? emptyResponse(path) });
  });
  await page.addInitScript(() => localStorage.setItem('protrack-view-choice', 'grid'));
  await page.goto('/protrack');
  const card = page.getByTestId('card-package-speaker');
  await card.getByRole('button', { name: 'Rename' }).click();
  const name = card.getByRole('textbox', { name: 'Package name' });
  for (const key of ['Enter', 'Space']) {
    await name.fill('Uncommitted name');
    await card.getByRole('button', { name: 'Clear package name' }).press(key);
    await expect(name).toBeFocused();
    await expect(name).toHaveValue('');
  }
  await name.press('Escape');
  await expect(card.getByTestId('text-package-name-speaker')).toHaveText('Ceiling speaker');

  const status = card.getByTestId('select-status');
  await expect(status).toHaveAccessibleName('Change status for Ceiling speaker, In Transit');
  await status.press('Enter');
  await expect(page.getByRole('menuitemradio', { name: 'In Transit' })).toBeChecked();
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitemradio', { name: 'Exception' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(status).toBeFocused();
  expect(writes).toEqual([]);
  await status.press('Enter');
  await page.getByRole('menuitemradio', { name: 'Delivered' }).press('Enter');
  await expect(status).toHaveText('Delivered');
  expect(writes).toEqual([{ path: '/api/protrack/packages/speaker/status', body: { status: 'delivered' } }]);
});

test('Package Track separates reviews, cleans item names and filters incoming destinations', async ({ page }) => {
  const user = { id: 'manager', name: 'Manager', email: 'manager@example.test', access: { protrack: 'manage' } };
  const box = { name: 'Ceiling speaker · Order #123-1234567-1234567', id: 'speaker', trackingNumber: '123456789110',
    carrier: 'ups', status: 'in_transit', deliveryLocation: null, photos: [], isArchived: false, labels: [] };
  const site = { ...box, id: 'wire', name: 'Speaker wire', deliveryLocation: 'Job site', carrier: 'amazon', trackingNumber: '123-1234567-1234567',
    poNumber: 'Business Expenses', labels: [{ id: 'amazon', name: 'Amazon', color: '#d97706' }] };
  const returned = { ...box, id: 'remote', name: 'Remote', trackingNumber: '123456789112', isReturn: true,
    status: 'delivered', purchaseReturn: null, daysSinceDropOff: 7 };
  const mail = { reason: 'missing', source: 'Amazon', messageId: 'aaa', receivedAt: '2026-12-10T18:00:00Z' };
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user },
    '/api/protrack/auth/user': { ...user, role: 'admin', gmailEmail: user.email },
    '/api/protrack/packages/active': [box, site, returned],
    '/api/protrack/packages': [box, site, returned],
    '/api/protrack/packages/speaker': box,
    '/api/protrack/packages/counts': { deployed: 2, processed: 0, canceled: 0 },
    '/api/protrack/packages/returns': { packages: [returned], canOpenReturn: false, canEdit: true },
    '/api/protrack/email/settings': { lastEmailScan: null },
    '/api/purchasing/native-returns': { items: [] },
    '/api/protrack/email/review': {
      items: [
        { ...mail, id: 'm1', title: 'USB hub', order: '123-1234567-1234567' },
        { ...mail, id: 'm2', title: 'Amazon · 123-1234567-1234567' },
        { ...mail, id: 'm3', title: 'Wireless keypad', isReturn: true },
      ],
      alerts: [
        { ...site, reason: 'Past estimated delivery' },
        { ...returned, reason: 'Carrier reported a problem' },
      ],
    },
  };
  const changes: unknown[] = [];
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/protrack/packages/speaker' && request.method() === 'PATCH') {
      const change = request.postDataJSON();
      changes.push(change);
      Object.assign(box, change);
    }
    return route.fulfill({ json: fixtures[path] ?? emptyResponse(path) });
  });
  await page.addInitScript(() => localStorage.setItem('protrack-view-choice', 'grid'));
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/protrack');
  await expect(page.getByTestId('stat-total-packages')).toHaveText('2');
  await expect(page.getByTestId('text-package-name-speaker')).toHaveText('Ceiling speaker');
  await expect(page.getByTestId('card-package-remote')).toHaveCount(0);
  await expect(page.getByTestId('link-tracking-wire')).toHaveText('View Amazon order');
  await expect(page.getByTestId('link-tracking-wire')).toHaveAttribute('href', '/api/protrack/amazon-orders/123-1234567-1234567/open');
  const amazon = page.getByTestId('card-package-wire');
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 768, 1280, 393]) {
    await page.setViewportSize({ width, height: 852 });
    // Wait for the breakpoint change to reach React before comparing the new positions.
    await expect(amazon.getByTestId('button-camera-capture-wire')).toHaveCount(width < 768 ? 1 : 0);
    const [badge, location, link, po, photoAction, title] = await amazon.evaluate((el, ids) => ids.map(id => {
      const { x, y, width, height } = el.querySelector('[data-testid="' + id + '"]')!.getBoundingClientRect();
      return { x, y, width, height };
    }), [
      'badge-label-amazon', 'badge-delivery-location-card-wire', 'link-tracking-wire', 'badge-po-wire',
      width < 768 ? 'button-camera-capture-wire' : 'button-gallery-upload-wire', 'text-package-name-wire',
    ]);
    expect(title.x + title.width).toBeLessThan(badge.x);
    expect(badge.y + badge.height).toBeLessThanOrEqual(location.y);
    expect(badge.x + badge.width).toBeCloseTo(location.x + location.width, 0);
    expect(location.y + location.height).toBeLessThanOrEqual(link.y);
    expect(photoAction.y + photoAction.height / 2).toBeCloseTo(link.y + link.height / 2, 0);
    expect(link.x + link.width).toBeLessThan(photoAction.x);
    expect(po.x + po.width).toBeLessThan(location.x);
  }
  await expect(amazon.getByTestId('button-edit-name-wire').locator('svg')).toHaveCSS('width', '12px');
  await expect(amazon.getByTestId('button-add-label-wire')).toHaveCount(0);
  await page.getByTestId('button-add-label-speaker').click();
  await expect(page.getByTestId('button-add-new-label')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Tracking review.*2/i }).click();
  await expect(page.getByText('USB hub', { exact: true })).toBeVisible();
  await expect(page.getByText('Wireless keypad')).toHaveCount(0);
  await expect(page.getByText(/123-1234567-1234567/)).toHaveCount(0);
  await page.getByLabel('Filter tracking review').fill('hub');
  await expect(page.getByText('Past estimated delivery')).toHaveCount(0);
  const location = page.getByTestId('badge-delivery-location-card-speaker');
  await expect(location).toHaveText('NextFab');
  const interactive = 'button, select, [role=button], [role=combobox], [tabindex="0"]';
  expect(await location.evaluate((el, selector) => !!el.closest(selector) || !!el.querySelector(selector), interactive)).toBe(false);
  await expect(page.getByRole('combobox', { name: /delivery location/i })).toHaveCount(0);
  await page.getByTestId('text-package-name-speaker').click();
  const summary = page.getByTestId('package-detail-summary');
  await summary.getByRole('button', { name: 'Edit delivery location' }).click();
  await expect(summary.getByRole('combobox', { name: /delivery location/i })).toHaveCount(0);
  for (const name of ['NextFab', 'On site', "Ben's house"]) {
    await expect(summary.getByRole('button', { name, exact: true })).toBeVisible();
  }
  expect(changes).toEqual([]);
  await summary.getByRole('button', { name: 'NextFab', exact: true }).click();
  await expect.poll(() => changes).toEqual([{ deliveryLocation: 'NextFab' }]);
  await expect(summary.getByRole('button', { name: 'NextFab', exact: true })).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(summary).toBeHidden();
  await page.getByTestId('button-carrier-filter').click();
  const siteFilter = page.getByRole('menuitem', { name: 'On site' });
  await siteFilter.scrollIntoViewIfNeeded();
  await siteFilter.click();
  await expect(page.getByTestId('stat-total-packages')).toHaveText('1');
  await expect(page.getByTestId('card-package-speaker')).toHaveCount(0);
  await page.getByTestId('button-view-list').click();
  const listLocation = page.getByTestId('badge-delivery-location-wire');
  await expect(listLocation).toHaveText('On site');
  expect(await listLocation.evaluate((el, selector) => !!el.closest(selector) || !!el.querySelector(selector), interactive)).toBe(false);
  await expect(page.getByRole('combobox', { name: /delivery location/i })).toHaveCount(0);
  await expect(page.getByTestId('link-tracking-wire')).toHaveText('View order');
  if (await page.getByTestId('section-picker').isVisible()) await page.getByTestId('section-picker').click();
  await page.getByTestId('tab-returns').filter({ visible: true }).click();
  await page.getByRole('button', { name: /Return tracking review.*2/i }).click();
  await expect(page.getByText('Wireless keypad', { exact: true })).toBeVisible();
  await expect(page.getByText('Carrier reported a problem')).toBeVisible();
  await expect(page.getByText('USB hub')).toHaveCount(0);
  await expect(page.getByTestId('return-carrier-status-remote')).toHaveText('Delivered');
  await expect(page.getByText(/since drop-off/)).toHaveCount(0);
});

test('package detail fits a phone, keeps trash separate and offers three distinct actions', async ({ page, isMobile }) => {
  const user = { id: 'manager', name: 'Manager', email: 'manager@example.test', access: { protrack: 'manage' } };
  const pkg = { id: 'backpack', name: 'Laptop Backpack', trackingNumber: '123-1234567-1234567 · 4abcefff1234',
    carrier: 'amazon', status: 'delivered', deliveryLocation: null, poNumber: 'Business Expenses',
    lastUpdated: '2026-12-17T14:00:00Z', labels: [{ id: 'a', name: 'Amazon', color: '#d97706' }], photos: [] };
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user },
    '/api/protrack/auth/user': { ...user, role: 'admin' },
    '/api/protrack/packages/counts': { deployed: 1, processed: 0, canceled: 0 },
    '/api/protrack/email/settings': { lastEmailScan: null },
    '/api/protrack/packages/backpack/labels': pkg.labels,
    '/api/protrack/packages/backpack/events': [1, 2, 3].map(id => ({
      id, timestamp: '2026-12-16T14:00:00Z', description: 'Processed - stored in Locker',
    })),
  };
  let deleted = false;
  const writes: string[] = [];
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET') writes.push(request.method() + ' ' + path);
    if (path === '/api/protrack/packages/active') return route.fulfill({ json: deleted ? [] : [pkg] });
    if (path === '/api/protrack/packages/backpack/status') pkg.status = request.postDataJSON().status;
    if (request.method() === 'DELETE' && path === '/api/protrack/packages/backpack') deleted = true;
    return route.fulfill({ json: fixtures[path] ?? emptyResponse(path) });
  });
  await page.addInitScript(() => localStorage.setItem('protrack-view-choice', 'grid'));
  if (isMobile) await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/protrack');
  const card = page.getByTestId('text-package-name-backpack');
  const trash = page.getByTestId(isMobile ? 'button-detail-delete' : 'button-desktop-delete');
  const menu = page.getByTestId('package-actions');
  await card.click();
  const summary = page.getByTestId('package-detail-summary');
  await expect(summary).toContainText('Processed - stored in NextFab');
  await expect(summary).not.toContainText('Locker');
  await expect(summary.getByTestId('button-add-label')).toHaveCount(0);
  const remove = summary.getByRole('button', { name: 'Remove Amazon label' });
  await remove.click({ trial: true }); // Wait for the sheet to finish scaling before measuring.
  const spacing = await remove.evaluate(button => {
    const icon = button.querySelector('svg')!.getBoundingClientRect();
    const name = button.previousElementSibling!.getBoundingClientRect();
    const badge = button.parentElement!.getBoundingClientRect();
    return { gap: icon.left - name.right, padding: badge.right - icon.right, target: parseFloat(getComputedStyle(button).width) };
  });
  expect(spacing.gap).toBeGreaterThanOrEqual(4);
  expect(spacing.gap).toBeLessThanOrEqual(8);
  expect(spacing.padding).toBeLessThanOrEqual(10);
  expect(spacing.target).toBeGreaterThanOrEqual(32);
  const scroll = page.getByTestId('detail-scroll');
  expect(await scroll.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(await scroll.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  // A second box in the same order can have a longer local tracking identifier.
  if (isMobile) await page.setViewportSize({ width: 320, height: 852 });
  const tracking = summary.getByTestId('link-detail-tracking');
  await expect(tracking).toHaveText(pkg.trackingNumber);
  await expect(tracking).toHaveAttribute('href', '/api/protrack/amazon-orders/123-1234567-1234567/open');
  await expect(summary.getByTestId('button-copy-tracking')).toBeInViewport({ ratio: 0.99 });
  await expect(summary.getByTestId('button-edit-tracking')).toBeInViewport({ ratio: 0.99 });
  expect(await scroll.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  if (isMobile) await page.setViewportSize({ width: 393, height: 852 });
  const process = page.getByTestId(isMobile ? 'button-detail-process' : 'button-desktop-process');
  const [left, right] = await Promise.all([process.boundingBox(), trash.boundingBox()]);
  expect(right!.x - left!.x - left!.width).toBeGreaterThan(36);
  await page.getByTestId('button-toggle-tracking-history').click();
  await expect(summary.getByText('Processed - stored in NextFab')).toHaveCount(3);
  await trash.click();
  for (const name of ['Archive', 'Delete', 'Order canceled']) {
    await expect(menu.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await menu.getByRole('button', { name: 'Archive' }).click();
  await expect(card).toHaveCount(0);
  expect(writes).toEqual([]);
  await page.getByTestId(isMobile ? 'button-sync-mobile' : 'button-sync').click();
  await expect(card).toBeVisible();
  await card.click();
  await trash.click();
  await menu.getByRole('button', { name: 'Order canceled' }).click();
  await expect(card).toHaveCount(0);
  expect(pkg.status).toBe('canceled');
  await page.getByRole('button', { name: /Filter packages by status/ }).click();
  await page.getByTestId('filter-status-canceled').click();
  await card.click();
  await page.getByTestId('button-uncancel-package').click();
  await expect.poll(() => pkg.status).toBe('pending');
  await page.reload();
  await card.click();
  await trash.click();
  await menu.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('stat-total-packages')).toHaveText('0');
  expect(writes.filter(w => w.startsWith('DELETE'))).toEqual(['DELETE /api/protrack/packages/backpack']);
});

test('list rows align each action across package names, photos, statuses and screen sizes', async ({ page, isMobile }) => {
  const user = { id: 'tester', name: 'Reviewer', email: 'viewer@example.test', access: { protrack: 'manage' } };
  const packages = [
    { id: 'short', name: 'TV', carrier: 'fedex', trackingNumber: '550751812227', status: 'delivered', deliveryLocation: 'NextFab' },
    { id: 'long', name: 'Recessed media enclosure with power supply and mounting accessories', carrier: 'ups',
      trackingNumber: '1Z999AA10123456784', status: 'out_for_delivery', deliveryLocation: "Ben's house", photos: ['sample.jpg'] },
    { id: 'order', name: '', carrier: 'amazon', trackingNumber: '123-1234567-1234567', status: 'pending', deliveryLocation: 'On site' },
    { id: 'other', name: 'Sonos Amp', carrier: 'usps', trackingNumber: '9400111899223856928499', status: 'in_transit', deliveryLocation: 'Warehouse receiving' },
  ];
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user },
    '/api/protrack/auth/user': { ...user, role: 'admin' },
    '/api/protrack/packages/active': packages,
    '/api/protrack/packages/counts': { deployed: packages.length, processed: 0, canceled: 0 },
    '/api/protrack/email/settings': { lastEmailScan: null },
  };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ json: fixtures[path] ?? emptyResponse(path) });
  });
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/protrack');
  const results = page.locator('[data-package-results]');
  await expect(results).toHaveAttribute('data-package-results', 'grid');
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(results).toHaveAttribute('data-package-results', 'list');
  expect(await page.evaluate(() => localStorage.getItem('protrack-view-choice'))).toBeNull();
  await page.getByTestId('button-view-grid').click();
  await expect(results).toHaveAttribute('data-package-results', 'grid');
  // A compact title needs a real touch area without stealing taps from Rename,
  // the P.O. row or the tracking link. Check both layouts with the same data.
  const checkNames = async () => {
    await page.evaluate(() => document.fonts.ready);
    for (const { id } of packages) {
      const title = page.getByTestId('text-package-name-' + id);
      const hits = await title.evaluate(label => {
        const button = label.closest('button')!;
        button.scrollIntoView({ block: 'center', behavior: 'instant' });
        const r = button.getBoundingClientRect();
        const offsets = [-15.75, 0, 15.75];
        const misses = offsets.flatMap(dx => offsets.filter(dy => !button.contains(
          document.elementFromPoint(r.x + r.width / 2 + dx, r.y + r.height / 2 + dy),
        )));
        const card = label.closest('[data-package-card]')!;
        const overlaps = Array.from(card.querySelectorAll('a,button')).filter(other => {
          if (other === button) return false;
          const box = other.getBoundingClientRect();
          return box.width && box.height && box.left < r.right && box.right > r.left && box.top < r.bottom && box.bottom > r.top;
        }).map(el => el.getAttribute('data-testid'));
        return { misses, overlaps };
      });
      expect(hits, id).toEqual({ misses: [], overlaps: [] });
    }
  };
  if (isMobile) {
    await page.setViewportSize({ width: 375, height: 812 });
    await checkNames();
    await page.getByTestId('button-add-po-short').tap({ position: { x: 10, y: 2 } });
    await expect(page.getByTestId('input-edit-po-short')).toBeFocused();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'TV', exact: true }).tap({ position: { x: 2, y: 2 } });
    await expect(page.getByTestId('package-detail-summary')).toBeVisible();
    await page.keyboard.press('Escape');
  }
  await page.getByTestId('button-view-list').click();
  await page.setViewportSize({ width: 393, height: 852 });
  await page.reload();
  await expect(results).toHaveAttribute('data-package-results', 'list');
  const rows = page.locator('[data-testid^="list-row-package-"]');
  await expect(rows).toHaveCount(packages.length);
  await expect(page.getByTestId('button-copy-tracking-order')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  for (const width of [393, 320, 640, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 880 });
    if (isMobile && (width === 393 || width === 320)) await checkNames();
    await expect.poll(async () => rows.evaluateAll(nodes => {
      const centers = (label: string) => nodes.flatMap(node => {
        const button = node.querySelector(`[aria-label="${label}"]`);
        if (!button) return [];
        const rect = button.getBoundingClientRect();
        return rect.width > 0 ? [rect.x + rect.width / 2] : [];
      });
      const edit = centers("Rename");
      const copy = centers("Copy tracking number");
      if (edit.length !== 4 || copy.length !== 3) return Infinity;
      const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
      // Stacked rows use one action column. Wide rows use one per field.
      return innerWidth < 700 ? spread([...edit, ...copy]) : Math.max(spread(edit), spread(copy));
    }), { message: 'Action column at ' + width + 'px' }).toBeLessThan(1);
  }
  await page.setViewportSize({ width: 393, height: 852 });
  await page.getByTestId('button-edit-name-short').click();
  await expect(page.getByTestId('input-edit-name-short')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('button-edit-name-short')).toBeVisible();
});

test('a saved photo can be matched by scrolling on a small phone and retried if linking fails', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const user = { id: 'tech', name: 'Tech', email: 'tech@example.test', access: { protrack: 'edit' } };
  const packages = Array.from({ length: 18 }, (_, i) => ({
    id: 'box' + i, name: 'Speaker ' + i, trackingNumber: String(55000000345 + i), carrier: 'fedex',
    status: i === 0 ? 'canceled' : 'delivered', isReturn: i === 1, photos: [],
  }));
  const photo = { id: 'saved', photoUrl: '/objects/uploads/example', createdAt: new Date().toISOString() };
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user }, '/api/protrack/auth/user': { ...user, role: 'tech' },
    '/api/protrack/packages': packages, '/api/protrack/unassigned-photos': [photo],
  };
  const attempts: string[] = [];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/saved/assign')) {
      attempts.push(route.request().postDataJSON().packageId);
      return route.fulfill({ status: attempts.length === 1 ? 503 : 200, json: {} });
    }
    return route.fulfill({ json: fixtures[path] ?? emptyResponse(path) });
  });
  await page.goto('/protrack/photos');
  const thumb = page.getByRole('button', { name: 'View photo 1 of 1' });
  await page.getByRole('tabpanel').focus();
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
  await expect(thumb).toBeFocused();
  await expect(thumb).toHaveCSS('outline-offset', '-3px');
  await expect(page.getByTestId('button-photo-menu-saved')).toHaveAttribute('data-clear-control', 'media');
  await page.keyboard.press('Enter');
  const preview = page.getByRole('dialog', { name: 'Package photo' });
  await expect(preview).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(preview).toBeHidden();
  await expect(thumb).toBeFocused();
  await page.getByTestId('button-start-photo-delete').click();
  await expect(thumb).toHaveCount(0);
  const select = page.getByRole('button', { name: 'Select photo 1 of 1' });
  await select.press('Space');
  await expect(select).toHaveAttribute('aria-pressed', 'true');
  await expect(preview).toBeHidden();
  await page.getByTestId('button-cancel-photo-selection').click();
  await page.getByTestId('button-photo-menu-saved').click();
  await page.getByTestId('menu-assign-saved').click();
  const list = page.getByTestId('photo-match-list');
  await expect(list.getByRole('button')).toHaveCount(16);
  await expect(page.getByTestId('photo-match-package-box0')).toHaveCount(0);
  await expect(page.getByTestId('photo-match-package-box1')).toHaveCount(0);
  await page.getByTestId('photo-match-package-box17').click();
  expect(await list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  const confirm = page.getByTestId('button-confirm-assign');
  await expect(confirm).toBeInViewport();
  await confirm.click();
  await expect(page.getByTestId('photo-match-dialog').getByRole('alert')).toBeVisible();
  await confirm.click();
  await expect(page.getByTestId('photo-match-dialog')).toBeHidden();
  expect(attempts).toEqual(['box17', 'box17']);
});

test('a custom storage location can be reopened, dismissed and edited again', async ({ page }) => {
  const user = { id: 'tester', name: 'Reviewer', email: 'viewer@example.test', access: { protrack: 'manage' }, role: 'admin' };
  const pkg = {
    id: 'amp', name: 'Dining room amplifier', trackingNumber: '55551000345', carrier: 'ups', status: 'delivered',
    poNumber: 'PO-2317', deliveryLocation: 'Warehouse', currentLocation: 'City, PA', estimatedDelivery: null,
    actualDelivery: '2026-12-20T17:30:00Z', photos: [], isArchived: false, processedLocation: 'van', labels: [],
  };
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user },
    '/api/protrack/auth/user': user,
    '/api/protrack/packages/active': [pkg],
    '/api/protrack/packages': [pkg],
    '/api/protrack/packages/amp': pkg,
    '/api/protrack/packages/counts': { deployed: 1, processed: 0, canceled: 0 },
    '/api/protrack/packages/returns': { packages: [], canOpenReturn: false, canEdit: true },
    '/api/protrack/email/settings': { lastEmailScan: null },
    '/api/purchasing/native-returns': { items: [] },
  };
  const changes: unknown[] = [];
  await page.route('**/api/**', route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === 'PATCH' && path === '/api/protrack/packages/amp') {
      const body = req.postDataJSON();
      changes.push(body);
      Object.assign(pkg, body);
    }
    return route.fulfill({ json: fixtures[path] ?? emptyResponse(path) });
  });
  await page.addInitScript(() => localStorage.setItem('protrack-view-choice', 'grid'));
  await page.goto('/protrack');
  await page.getByTestId('text-package-name-amp').click();
  const select = page.getByTestId('select-storage-location');
  const field = page.getByRole('dialog').getByRole('textbox', { name: 'Storage location' });
  async function custom() {
    await select.click();
    await page.getByRole('option', { name: /^Custom/ }).click();
    await expect(field).toBeVisible();
  }
  await custom();
  await field.fill(' Shelf 4 ');
  await field.press('Enter');
  await expect(select).toHaveText('Shelf 4');
  await custom();
  await expect(field).toHaveValue('Shelf 4');
  await field.fill('Discard this');
  await field.press('Escape');
  await expect(field).toBeHidden();
  expect(changes).toEqual([{ processedLocation: 'Shelf 4' }]);
  await custom();
  await expect(field).toHaveValue('Shelf 4');
  await field.fill('Shelf 5');
  await page.getByRole('button', { name: 'Save location' }).click();
  await expect(select).toHaveText('Shelf 5');
  expect(changes).toEqual([{ processedLocation: 'Shelf 4' }, { processedLocation: 'Shelf 5' }]);
});

test('Package handoff keeps instructions readable and separates history from a confirmed return', async ({ page }) => {
  const user = { id: 'manager', email: 'manager@example.test', name: 'Manager', access: { protrack: 'manage' } };
  const pkg = {
    id: 'keypad', name: 'Alarm Keypad + Gateway', trackingNumber: '550234567890', carrier: 'fedex',
    status: 'delivered', deliveryLocation: 'NextFab', currentLocation: 'Philadelphia, PA',
    actualDelivery: '2026-12-25T18:52:00Z', photos: [], labels: [],
    description: 'Take this to the installation site immediately. Keep the keypad and gateway together in the same box.',
  };
  const events = Array.from({ length: 10 }, (_, i) => ({
    id: String(i), description: i === 9 ? 'Delivered' : 'In transit',
    timestamp: new Date(Date.parse(pkg.actualDelivery) - (9 - i) * 3600000).toISOString(),
    location: pkg.currentLocation,
  }));
  const data: Record<string, unknown> = {
    '/api/auth/state': { user }, '/api/protrack/auth/user': { ...user, role: 'admin' },
    '/api/protrack/packages/active': [pkg], '/api/protrack/packages': [pkg],
    '/api/protrack/packages/counts': { deployed: 1, processed: 0, canceled: 0 },
    '/api/protrack/packages/keypad/events': events, '/api/protrack/packages/keypad': pkg,
    '/api/purchasing/native-returns': { items: [] },
    '/api/protrack/packages/returns': { packages: [], canEdit: true }, '/api/protrack/email/settings': {},
  };
  const writes: unknown[] = [];
  await page.route('**/api/**', route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() !== 'GET') writes.push([req.method(), path, req.postDataJSON()]);
    return route.fulfill({ json: data[path] ?? emptyResponse(path) });
  });
  await page.addInitScript(() => localStorage.setItem('protrack-view-choice', 'grid'));
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/protrack');
  const tile = page.getByTestId('card-package-keypad');
  await expect(tile).toContainText('Dec 25, 1:52 PM');
  await expect(tile).toContainText('NextFab');
  await expect(tile).not.toContainText(pkg.currentLocation);
  await page.getByTestId('text-package-name-keypad').click();
  const notes = page.getByTestId('button-edit-notes');
  const history = page.getByTestId('button-toggle-tracking-history');
  const entries = page.getByRole('list', { name: 'Tracking updates' }).getByRole('listitem');
  const move = page.getByTestId('button-toggle-return');
  await expect(move).toHaveText('Return');
  await expect(move).toHaveAccessibleName('Return this item');
  await expect(history).toContainText('Show all (10)');
  await expect(entries).toHaveCount(1);
  await expect(entries.first()).toContainText('Delivered');
  await expect(entries.first()).not.toContainText(pkg.currentLocation);
  const checkFooter = async (width: number, enlarged = false) => {
    await page.setViewportSize({ width, height: 852 });
    await move.click({ trial: true });
    const layout = await page.getByTestId('detail-footer').evaluate(el => {
      const buttons = Array.from(el.querySelectorAll('button'), b => b.getBoundingClientRect()).filter(r => r.width);
      const centers = buttons.map(r => r.y + r.height / 2);
      const [process, transfer, trash] = buttons.slice(-3);
      const divider = el.querySelector('[data-testid="button-toggle-return"] + span')!.getBoundingClientRect();
      return {
        wrap: Math.max(...centers) - Math.min(...centers),
        overflow: el.scrollWidth - el.clientWidth,
        separation: transfer.left - process.right,
        minimumGap: parseFloat(getComputedStyle(el).columnGap),
        divider: trash.left - transfer.right,
        line: divider.width,
        leftGap: divider.left - transfer.right,
        rightGap: trash.left - divider.right,
      };
    });
    expect(layout.wrap).toBeLessThan(2);
    expect(layout.overflow).toBeLessThanOrEqual(1);
    expect(layout.separation).toBeGreaterThanOrEqual(layout.minimumGap);
    expect(layout.divider).toBeGreaterThanOrEqual(8);
    expect(layout.line).toBeGreaterThan(0);
    expect(layout.leftGap).toBeGreaterThanOrEqual(4);
    expect(Math.abs(layout.rightGap - layout.leftGap)).toBeLessThanOrEqual(1);
    // At enlarged text sizes, the flexible space between groups can be
    // narrower than the two fixed gaps surrounding the divider.
    if (!enlarged) expect(layout.divider).toBeLessThan(layout.separation);
  };
  for (const width of [1440, 820, 320, 375, 380, 393]) {
    await checkFooter(width);
    expect(await notes.getByText('Notes', { exact: true }).evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length;
    })).toBe(1);
    expect(await page.getByTestId('text-notes').evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    expect(await history.evaluate(el => parseFloat(getComputedStyle(el).paddingLeft))).toBeGreaterThanOrEqual(8);
  }
  const zoom = await page.addStyleTag({ content: 'html { font-size: 125% !important }' });
  for (const width of [320, 365, 393]) await checkFooter(width, true);
  await zoom.evaluate(el => el.parentNode?.removeChild(el));
  await history.click();
  await expect(entries).toHaveCount(10);
  await expect(entries.first()).toContainText(pkg.currentLocation);
  await history.click();
  await move.click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Return this item?');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  expect(writes).toEqual([]);
  await notes.click();
  await page.getByTestId('input-notes').fill('Temporary draft');
  await page.keyboard.press('Escape');
  await expect(notes).toContainText(pkg.description);
  await notes.click();
  await page.getByTestId('input-notes').fill('');
  await page.getByTestId('button-save-notes').click();
  await expect(notes).toContainText('Add notes');
  await move.click();
  await page.getByTestId('button-confirm-return').click();
  await expect(move).toBeHidden();
  expect(writes).toEqual([
    ['PATCH', '/api/protrack/packages/keypad', { description: null }],
    ['POST', '/api/protrack/packages/keypad/return', { isReturn: true }],
  ]);

  data['/api/protrack/packages/returns'] = {
    packages: [{ ...pkg, isReturn: true, purchaseReturn: null }], canOpenReturn: false, canEdit: true,
  };
  await page.goto('/protrack/returns');
  await page.getByTestId('button-return-package-keypad').click();
  await expect(move).toHaveText('Move back');
  await expect(move).toHaveAccessibleName('Move back to Packages');
  await page.addStyleTag({ content: 'html { font-size: 125% !important }' });
  for (const width of [320, 365, 393, 820, 1440]) await checkFooter(width, true);
  // Check the adjacent edges with the longest wording on the smallest sheet.
  await page.setViewportSize({ width: 320, height: 852 });
  const footer = page.getByTestId('detail-footer');
  for (const [button, panel, right] of [
    [footer.getByRole('button', { name: 'Process' }), page.getByRole('alertdialog', { name: 'Select Storage Location' }), true],
    [move, page.getByRole('alertdialog', { name: 'Move back to Packages?' }), false],
    [move, page.getByRole('alertdialog', { name: 'Move back to Packages?' }), true],
    [footer.getByRole('button', { name: /Package actions/ }), page.getByTestId('package-actions'), false],
  ] as const) {
    await button.click({ trial: true });
    const { width, height } = (await button.boundingBox())!;
    await button.click({ position: { x: right ? width - 2 : 2, y: height / 2 } });
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    expect(writes).toHaveLength(2);
  }
  await move.click();
  await expect(dialog).toContainText('Move back to Packages?');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(writes).toHaveLength(2);
  await move.click();
  await page.getByTestId('button-confirm-return').click();
  await expect(move).toBeHidden();
  expect(writes.at(-1)).toEqual(['POST', '/api/protrack/packages/keypad/return', { isReturn: false }]);
});
