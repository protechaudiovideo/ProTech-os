// ProTrack (the Replit "ProTrack" package tracker) in the browser, inside ProTech OS: adding a package by hand,
// searching by P.O., the detail sheet, photos (private, behind login), processing into a storage location, the
// received-photos page, labels, CSV export, settings and the activity log by role, and the phone bottom bar.
// Runs on desktop and phone. Nothing here reaches a carrier, Google or any other outside host: the e2e server has
// no carrier or Google keys.
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

test.use({ timezoneId: 'America/New_York' });
test.describe.configure({ mode: 'default' });

// A 1×1 PNG: the smallest real photo the server accepts (it checks the file's first bytes).
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** ProTrack opens in the compact list on desktop (D-41) and on the cards on phones; tests that work on the cards
 *  pick the card grid first. */
async function pickCardGrid(page: Page) {
  await page.evaluate(() => localStorage.setItem('protrack-view-choice', 'grid'));
}

async function api(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(`/api/protrack${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, { method, path, body });
}

let seq = 0;
/** A unique UPS-shaped number per device project and run. */
function tracking(info: { project: { name: string } }) {
  const digits = `${Date.now()}${++seq}`.slice(-14).padStart(14, '0');
  return `1Z${info.project.name === 'phone' ? 'P' : 'D'}E${digits}`;
}

const app = (page: Page) => page.getByTestId('page-protrack');

test('a technician adds a package by hand, finds it by P.O. and opens its detail (TRK-009/012/023/024)', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await login(page, 'tech@e2e.test');
  await pickCardGrid(page);
  await page.goto('/protrack');
  await expect(app(page)).toBeVisible();
  // D-41: a plain page heading replaced the app's "Welcome back" greeting.
  await expect(page.getByTestId('text-page-title')).toHaveText('Packages');
  await expect(app(page).getByText('Welcome back')).toHaveCount(0);

  const number = tracking(info);
  const po = `Smith ${info.project.name}`;
  await page.getByTestId('button-add-package').click();
  await page.getByTestId('input-tracking-number').fill(number);
  await page.getByTestId('input-package-name').fill('Sonos Amp');
  await page.getByTestId('input-po-number').fill(po);
  await page.getByTestId('button-submit-package').click();
  await expect(page.getByTestId('button-submit-package')).toBeHidden();

  const list = await api(page, 'GET', '/packages/active');
  const pkg = list.body.find((p: { trackingNumber: string }) => p.trackingNumber === number);
  expect(pkg).toMatchObject({ name: 'Sonos Amp', poNumber: po, status: 'pending', carrier: 'fedex' }); // the form's default carrier
  await expect(page.getByTestId(`card-package-${pkg.id}`)).toBeVisible();

  // Search matches the P.O. (TRK-012); a different P.O. hides the card.
  await page.getByRole('searchbox', { name: 'Search packages', exact: true }).fill(po);
  await expect(page.getByTestId(`card-package-${pkg.id}`)).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search packages', exact: true }).fill('No such client anywhere');
  await expect(page.getByTestId(`card-package-${pkg.id}`)).toBeHidden();
  await page.getByRole('searchbox', { name: 'Search packages', exact: true }).fill('');

  // Detail sheet (TRK-024): without carrier keys the app adds its own first event (TRK-057).
  await page.getByTestId(`text-package-name-${pkg.id}`).click();
  await expect(page.getByTestId('text-detail-name')).toHaveText('Sonos Amp');
  await expect(page.getByText('Package tracking started').first()).toBeVisible();
  await expect(page.getByText('Delivery Route')).toHaveCount(0); // the delivery map was removed (cut list A4)
  expect(errors).toEqual([]);
});

test('dashboard: deployed order, stats, list view, sync, select and bulk delete (TRK-013…017, TRK-022)', async ({ page }, info) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/protrack');
  const po = `Order ${info.project.name} ${Date.now()}`;
  const pending = (await api(page, 'POST', '/packages', { trackingNumber: tracking(info), carrier: 'ups', name: 'Pending box', poNumber: po })).body;
  const delivered = (await api(page, 'POST', '/packages', { trackingNumber: tracking(info), carrier: 'ups', name: 'Delivered box', poNumber: po })).body;
  await api(page, 'PATCH', `/packages/${delivered.id}/status`, { status: 'delivered' });
  await page.reload();
  // TRK-014: the stat cards count the deployed packages.
  const counts = (await api(page, 'GET', '/packages/counts')).body;
  await expect(page.getByTestId('stat-total-packages')).toHaveText(String(counts.deployed));
  // TRK-013: delivered sorts before pending.
  await page.getByRole('searchbox', { name: 'Search packages', exact: true }).fill(po);
  // TRK-015: desktop opens on the compact list (D-41), phones on the cards as in the standalone ProTrack; only a
  // view chosen on the toggle is remembered.
  {
    expect(await page.evaluate(() => localStorage.getItem('protrack-view-choice'))).toBeNull();
    if (info.project.name === 'phone') {
      await expect(app(page).locator('[data-testid^="card-package-"]')).toHaveCount(2);
      await page.getByTitle('List view').click();
      expect(await page.evaluate(() => localStorage.getItem('protrack-view-choice'))).toBe('list');
    }
    const rows = app(page).locator('[data-testid^="list-row-package-"]');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute('data-testid', `list-row-package-${delivered.id}`);
    await expect(rows.nth(1)).toHaveAttribute('data-testid', `list-row-package-${pending.id}`);
    await page.getByTitle('Grid view').click();
    expect(await page.evaluate(() => localStorage.getItem('protrack-view-choice'))).toBe('grid');
  }
  const cards = app(page).locator('[data-testid^="card-package-"]');
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toHaveAttribute('data-testid', `card-package-${delivered.id}`);
  await expect(cards.nth(1)).toHaveAttribute('data-testid', `card-package-${pending.id}`);

  // TRK-016: Sync runs the email scan, then the carrier refresh.
  const order: string[] = [];
  page.on('request', (r) => { if (/\/api\/protrack\/(email\/scan|packages\/refresh-all)$/.test(r.url())) order.push(new URL(r.url()).pathname); });
  const refreshed = page.waitForResponse((r) => r.url().endsWith('/api/protrack/packages/refresh-all'));
  await page.getByTestId(info.project.name === 'phone' ? 'button-sync-mobile' : 'button-sync').click();
  await refreshed;
  expect(order).toEqual(['/api/protrack/email/scan', '/api/protrack/packages/refresh-all']);

  // TRK-017/022: select both, bulk delete with a confirm (long-press on a phone).
  if (info.project.name === 'phone') {
    await page.getByTestId(`badge-delivery-location-card-${pending.id}`).hover();
    await page.mouse.down();
    await page.waitForTimeout(900);
    await page.mouse.up();
    await page.getByTestId(`card-package-${delivered.id}`).getByTestId(`badge-delivery-location-card-${delivered.id}`).click();
    await page.getByTestId('button-bottom-delete').click();
  } else {
    await page.getByTestId('checkbox-select-all-desktop').click();
    await page.getByTestId('button-desktop-delete').first().click();
  }
  await page.getByTestId('button-delete-confirm').click();
  await expect.poll(async () => (await api(page, 'GET', '/packages/active')).body.filter((p: { poNumber: string }) => p.poNumber === po).length).toBe(0);
});

test('photos are private ProTech OS files: upload on a card, then process the package at NextFab (TRK-034/043/044)', async ({ page, isMobile }, info) => {
  await login(page, 'tech@e2e.test');
  await pickCardGrid(page);
  await page.goto('/protrack');
  const made = await api(page, 'POST', '/packages', { trackingNumber: tracking(info), carrier: 'ups', name: `Speaker ${info.project.name}`, poNumber: 'Jones' });
  expect(made.status).toBe(201);
  const id = made.body.id as string;
  await page.reload();
  const card = page.getByTestId(`card-package-${id}`);
  await expect(card).toBeVisible();

  // Processing without a photo is refused while the photo rule is on (A-TRK-08).
  const refused = await api(page, 'PATCH', `/packages/${id}/status`, { status: 'processed', processedLocation: 'locker' });
  expect(refused.status).toBe(400);
  expect(refused.body.code).toBe('PHOTOS_REQUIRED');

  await card.getByTestId('input-gallery-file').first().setInputFiles({ name: 'box.png', mimeType: 'image/png', buffer: PNG });
  // The app asks "Photo saved — Add another photo?" (TRK-044); done for now.
  const saved = page.getByRole('dialog', { name: 'Photo saved' });
  await expect(saved).toBeVisible();
  const dismiss = saved.getByRole('button', { name: 'Close', exact: true });
  await expect(dismiss).toHaveCount(1);
  await expect(dismiss).toBeFocused();
  if (!isMobile) await expect(saved.getByRole('button', { name: 'Camera' })).toHaveCount(0);
  for (const name of isMobile ? ['Camera', 'Gallery', 'Process'] : ['Gallery', 'Process']) {
    const tile = saved.getByRole('button', { name, exact: true });
    await expect(tile).toBeVisible();
    const box = await tile.boundingBox();
    expect(Math.abs(box!.width - box!.height)).toBeLessThan(1);
  }
  await dismiss.click();
  await expect(saved).toBeHidden();
  await expect(page.getByTestId(`badge-photo-count-${id}`).first()).toHaveText('1');
  const withPhoto = await api(page, 'GET', `/packages/${id}`);
  const photo = withPhoto.body.photos[0] as string;
  expect(photo).toMatch(/^\/objects\/uploads\/[0-9a-f-]{36}$/);
  // The photo is served behind login (A-TRK-03).
  const served = await page.request.get(`/api/protrack${photo}`);
  expect(served.status()).toBe(200);
  expect(served.headers()['content-type']).toBe('image/png');

  // Process from the open package (closing the photo prompt leaves its detail sheet open).
  if (!(await page.getByTestId('text-detail-name').isVisible())) await page.getByTestId(`text-package-name-${id}`).click();
  if (isMobile) {
    // On a phone the open package's bottom bar has Process (TRK-022), with the dashboard's location dialog.
    await page.getByTestId('button-detail-process').click();
    await page.getByTestId('select-process-location').click();
    await page.getByRole('option', { name: 'NextFab' }).click();
    await page.getByTestId('button-process-location-confirm').click();
  } else {
    await page.getByTestId('button-desktop-process').first().click();
    await page.getByTestId('select-location').last().click();
    await page.getByRole('option', { name: 'NextFab' }).click();
    await page.getByTestId('button-confirm-process').click();
  }
  await expect.poll(async () => (await api(page, 'GET', `/packages/${id}`)).body.status).toBe('processed');
  const processed = (await api(page, 'GET', `/packages/${id}`)).body;
  expect(processed.processedLocation).toBe('locker');

  // The Processed tab lists it (TRK-010/011).
  await page.getByTestId('button-view-processed').click();
  await expect(page.getByTestId(`card-package-${id}`)).toBeVisible();
});

test('a missing imported photo can be opened and retried after the file arrives', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  const photoUrl = '/objects/uploads/00000000-0000-4000-8000-000000000001';
  await page.route('**/api/protrack/unassigned-photos', route => route.fulfill({
    json: [{ id: 'imported', photoUrl, createdAt: new Date().toISOString() }],
  }));
  let imported = false;
  await page.route(`**/api/protrack${photoUrl}`, route => route.fulfill(imported
    ? { contentType: 'image/png', body: PNG }
    : { status: 404, json: { error: 'Object not found' } }));
  await page.goto('/protrack/photos');
  await expect(page.getByTestId('photo-match-dialog')).toHaveCount(0);
  await page.getByTestId('tab-unlinked-photos').click();
  const unlinked = page.getByRole('button', { name: 'View photo 1 of 1' });
  await expect(unlinked.getByRole('img', { name: 'Unlinked package photo unavailable' })).toBeVisible();
  await unlinked.click();
  const dialog = page.getByRole('dialog', { name: 'Package photo' });
  await expect(dialog.getByText('Photo unavailable')).toBeVisible();
  imported = true;
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog.getByTestId('img-enlarged-photo')).toHaveJSProperty('naturalWidth', 1);
});

test('the received-photos page: upload without a package, then link it to one (TRK-047)', async ({ page }, info) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/protrack');
  const made = await api(page, 'POST', '/packages', { trackingNumber: tracking(info), carrier: 'ups', name: `Sub ${info.project.name}`, poNumber: 'Lee' });
  const id = made.body.id as string;
  await page.goto('/protrack/photos');
  const before = (await api(page, 'GET', '/unassigned-photos')).body.length as number;
  await page.getByTestId('input-gallery-file').setInputFiles({ name: 'received.png', mimeType: 'image/png', buffer: PNG });
  await expect.poll(async () => (await api(page, 'GET', '/unassigned-photos')).body.length).toBe(before + 1);
  const newest = (await api(page, 'GET', '/unassigned-photos')).body[0];
  await expect(page.getByTestId('photo-match-dialog')).toBeVisible();
  await page.getByTestId('button-keep-unlinked').click();
  await page.getByTestId('tab-unlinked-photos').click();
  // TRK-049: a tap enlarges the photo.
  await page.getByTestId(`img-photo-unlinked-${newest.id}`).click();
  await expect(page.getByTestId('img-enlarged-photo')).toBeVisible();
  await expect(page.getByTestId('img-enlarged-photo')).toHaveJSProperty('complete', true);
  expect(await page.getByTestId('img-enlarged-photo').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  await page.getByRole('dialog', { name: 'Package photo' }).getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByTestId(`button-photo-menu-${newest.id}`).click();
  await page.getByTestId(`menu-assign-${newest.id}`).click();
  await page.getByTestId('input-photo-match-search').fill('Lee');
  await page.getByTestId(`photo-match-package-${id}`).click();
  await page.getByTestId('button-confirm-assign').click();
  await expect.poll(async () => (await api(page, 'GET', `/packages/${id}`)).body.photos.length).toBe(1);
  expect((await api(page, 'GET', '/unassigned-photos')).body.some((p: { id: string }) => p.id === newest.id)).toBe(false);
});

test('labels: add one from a card; an unnamed package takes the label name (TRK-032/050/051)', async ({ page }, info) => {
  await login(page, 'tech@e2e.test');
  await pickCardGrid(page);
  await page.goto('/protrack');
  const made = await api(page, 'POST', '/packages', { trackingNumber: tracking(info), carrier: 'ups', poNumber: 'Label test' });
  const id = made.body.id as string;
  await page.reload();
  // On phones the floating bottom bar can sit over the card; scroll it to the middle as a person would.
  const addLabel = page.getByTestId(`button-add-label-${id}`);
  await addLabel.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await addLabel.click();
  await page.getByTestId('button-add-new-label').click();
  await page.getByTestId('input-new-label-name').fill(`ADI ${info.project.name}`);
  await page.getByTestId('button-create-label').click();
  await expect.poll(async () => (await api(page, 'GET', `/packages/${id}`)).body.name).toBe(`ADI ${info.project.name} Package`);
  const labels = (await api(page, 'GET', `/packages/${id}/labels`)).body;
  expect(labels.map((l: { name: string }) => l.name)).toEqual([`ADI ${info.project.name}`]);
  await expect(addLabel).toHaveCount(0);
  await page.getByTestId(`text-package-name-${id}`).click();
  const detail = page.getByTestId('package-detail-summary');
  await expect(detail.getByTestId('button-add-label')).toHaveCount(0);
  await detail.getByTestId(`button-remove-label-${labels[0].id}`).click();
  await detail.getByTestId('button-add-label').click();
  await page.getByTestId(`button-select-label-${labels[0].id}`).click();
  await expect(detail.getByTestId(`badge-label-${labels[0].id}`)).toBeVisible();
  await expect(detail.getByTestId('button-add-label')).toHaveCount(0);
  await expect(addLabel).toHaveCount(0);
});

test('CSV export escapes quotes and formula starts (TRK-018, A-TRK-18)', async ({ page }, info) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/protrack');
  await api(page, 'POST', '/packages', { trackingNumber: tracking(info), carrier: 'ups', name: '12" sub', poNumber: 'Quote test' });
  await api(page, 'POST', '/packages', { trackingNumber: tracking(info), carrier: 'ups', name: '=HYPERLINK("x")', poNumber: 'Formula test' });
  await page.reload();
  const phone = info.project.name === 'phone';
  if (phone) await page.getByTestId('button-carrier-filter').click();
  const download = page.waitForEvent('download');
  await page.getByTestId(phone ? 'export-package-csv' : 'button-export-csv').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^packages-\d{4}-\d{2}-\d{2}\.csv$/);
  const text = await readFile((await file.path())!, 'utf8');
  const lines = text.split('\n');
  expect(lines[0]).toBe('Tracking Number,Carrier,Name,Status,Estimated Delivery');
  expect(text).toContain('"12"" sub"');
  expect(text).toContain(`"'=HYPERLINK(""x"")"`);
});

test('settings and the activity log by role; Gmail is not connected (TRK-061/102/104/107)', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/protrack/settings');
  await expect(page.getByTestId('text-settings-title')).toBeVisible();
  await expect(page.getByText('Gmail Not Connected')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Email Integration' })).toBeVisible();
  await expect(page.getByTestId('text-users-in-protech-os')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Amazon Orders' })).toHaveCount(0); // TRK-105 removed (cut list A4)
  // Notifications master switch (TRK-102), audited.
  await page.getByTestId('manage-package-alerts').click();
  await page.getByTestId('switch-slack-notifications').click();
  await expect.poll(async () => (await api(page, 'GET', '/settings')).body.slackNotificationsEnabled).toBe(false);
  await page.getByTestId('switch-slack-notifications').click();
  await expect.poll(async () => (await api(page, 'GET', '/settings')).body.slackNotificationsEnabled).toBe(true);
  await page.goto('/protrack/audit-logs');
  await expect(page.getByTestId('text-audit-logs-title')).toBeVisible();
  await expect(page.getByText('Updated settings: slackNotificationsEnabled').first()).toBeVisible();

  // A technician sees Labels only, and the activity log is closed.
  // TRK-004 changed (D-41): ProTrack's menu keeps its own links but no Sign Out; the ProTech OS shell signs out.
  await page.goto('/protrack');
  await page.getByRole('button', { name: /Package Track (menu|sections)/ }).click();
  await expect(page.getByTestId('link-settings')).toBeVisible();
  await expect(page.getByTestId('link-audit-logs')).toBeVisible();
  await expect(page.getByTestId('button-logout')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.evaluate(() => fetch('/api/auth/logout', { method: 'POST' }));
  await login(page, 'tech@e2e.test');
  await page.goto('/protrack/settings');
  await expect(page.getByTestId('text-settings-title')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Email Integration' })).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Labels' })).toBeVisible();
  await page.goto('/protrack/audit-logs');
  await expect(page.getByText('Only administrators can view the activity log.')).toBeVisible();
  expect((await api(page, 'PATCH', '/settings', { photoRequiredForProcessing: false })).status).toBe(403);
});

test('a virtual assistant can look but not change anything (view level)', async ({ page }, info) => {
  await login(page, 'va@e2e.test');
  await page.goto('/protrack');
  await expect(page.getByTestId('text-page-title')).toBeVisible();
  expect((await api(page, 'GET', '/packages/active')).status).toBe(200);
  expect((await api(page, 'POST', '/packages', { trackingNumber: tracking(info), carrier: 'ups' })).status).toBe(403);
});

test('phone: take a photo, find a different package and link it without leaving the list (TRK-022)', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'The floating bottom bar is for phones.');
  await login(page, 'tech@e2e.test');
  await page.goto('/protrack');
  const number = tracking(info);
  const made = await api(page, 'POST', '/packages', { trackingNumber: number, carrier: 'ups', name: 'Backpack', poNumber: 'Audio office' });
  expect(made.status).toBe(201);
  const id = made.body.id;
  const dock = page.locator('.pilot-dock');
  await dock.getByTestId('input-search').fill('Unrelated name');
  const chooser = page.waitForEvent('filechooser');
  await dock.getByTestId('button-package-camera').click();
  const camera = await chooser;
  expect(await camera.element().getAttribute('capture')).toBe('environment');
  await camera.setFiles({ name: 'box.png', mimeType: 'image/png', buffer: PNG });
  const dialog = page.getByTestId('photo-match-dialog');
  await expect(dialog).toBeVisible();
  await expect(dock).toBeHidden();
  await expect(page).toHaveURL(/\/protrack$/);
  await expect(page.getByTestId('button-confirm-assign')).toBeDisabled();
  const search = page.getByTestId('input-photo-match-search');
  await search.fill('Backpack office');
  const choice = page.getByTestId(`photo-match-package-${id}`);
  await expect(choice).toHaveCount(1);
  await choice.click();
  await search.fill('Does not exist');
  await expect(dialog.getByText(/No matches/)).toBeVisible();
  await expect(page.getByTestId('button-confirm-assign')).toBeDisabled();
  await search.fill(number);
  await choice.click();
  await page.getByTestId('button-confirm-assign').click();
  await expect(dialog).toBeHidden();
  await expect(dock.getByTestId('input-search')).toHaveValue('Unrelated name');
  await expect.poll(async () => (await api(page, 'GET', `/packages/${id}`)).body.photos.length).toBe(1);
});

test('phone: only package search uses the shared glass treatment', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'the bar is phone-only');
  await login(page, 'tech@e2e.test');
  await page.goto('/protrack');
  await expect(app(page)).toBeVisible();
  const bar = page.locator('.pilot-search[data-design-search]');
  await expect(bar.locator('input')).toBeVisible();
  await expect(page.getByTestId('button-package-camera')).toHaveCSS('backdrop-filter', 'none');
  await expect(bar).toBeVisible();
  if (await bar.getAttribute('data-glass-ready') !== null) {
    await expect(bar.locator('canvas')).toBeAttached();
    return;
  }
  const style = await bar.evaluate((el) => {
    const s = getComputedStyle(el);
    return { blur: s.backdropFilter || (s as unknown as { webkitBackdropFilter: string }).webkitBackdropFilter, shadow: s.boxShadow };
  });
  expect(style.blur).toContain('blur(');
  expect(style.shadow).not.toBe('none');
});
