// ProTrack (the Replit "ProTrack" package tracker) in the browser, inside ProTech OS: adding a package by hand,
// searching by P.O., a package's own screen, photos (private, behind login), processing into a storage location, the
// received-photos page, labels, CSV export, settings and the activity log by role, and the phone's + button.
// D-45 redesign: plain rows grouped by status (no cards, no grid/list toggle), the package opens as its own screen
// (full screen on a phone, a dialog on desktop) where every edit happens, Select in the header with an action bar,
// Active / Processed / Returns under the title, and the + button for a photo. Runs on desktop and phone. Nothing here reaches a carrier, Google or any other outside host: the e2e server has
// no carrier or Google keys.
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { PASSWORD } from './users';

test.use({ timezoneId: 'America/New_York' });
test.describe.configure({ mode: 'default' });

// A 1×1 PNG: the smallest real photo the server accepts (it checks the file's first bytes).
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

/** Opens a package's own screen from its row (D-45: edits happen there, not in the row). */
async function openPackage(page: Page, id: string) {
  await page.getByTestId(`list-row-package-${id}`).click();
  await expect(page.getByTestId('package-detail')).toBeVisible();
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
  // D-45: a plain row in "Waiting for tracking": name, then carrier · P.O. · tracking number, one badge.
  const row = page.getByTestId(`list-row-package-${pkg.id}`);
  await expect(page.getByTestId('group-waiting').getByTestId(`list-row-package-${pkg.id}`)).toBeVisible();
  await expect(row).toContainText('Sonos Amp');
  await expect(row).toContainText(`FedEx · ${po} · ${number}`);
  await expect(row).toContainText('Pending');
  await expect(row.locator('input, select, [data-testid^="button-edit"]')).toHaveCount(0); // nothing is edited in a row

  // Search matches the P.O. (TRK-012); a different P.O. hides the row and offers to clear the search.
  await app(page).getByTestId('input-search').first().fill(po);
  await expect(row).toBeVisible();
  await app(page).getByTestId('input-search').first().fill('No such client anywhere');
  await expect(row).toBeHidden();
  await expect(page.getByTestId('empty-packages')).toContainText('No packages match “No such client anywhere”');
  await page.getByTestId('empty-packages-clear').click();
  await expect(app(page).getByTestId('input-search').first()).toHaveValue('');
  await expect(row).toBeVisible();

  // The package's own screen (TRK-024): without carrier keys the app adds its own first event (TRK-057), shown on the
  // tracking timeline; the address carries the package so the phone's back gesture closes it.
  await page.getByTestId(`text-package-name-${pkg.id}`).click();
  await expect(page.getByTestId('text-detail-name')).toHaveText('Sonos Amp');
  await expect(page).toHaveURL(new RegExp(`[?&]package=${pkg.id}`));
  await expect(page.getByTestId('timeline-tracking')).toContainText('Package tracking started');
  await expect(page.getByText('Delivery Route')).toHaveCount(0); // the delivery map was removed (cut list A4)
  await expect(page.getByTestId('badge-detail-status')).toHaveText('Pending');
  // A package that is not here yet offers Mark received as its one primary action.
  await expect(page.getByTestId('button-detail-mark-received')).toBeVisible();

  // Rename moved from the row into the package (TRK-025); the name is locked against later emails.
  await page.getByTestId('button-edit-name').click();
  await page.getByTestId('input-package-name').fill('Sonos Amp (2)');
  await page.getByTestId('button-save-name').click();
  await expect(page.getByTestId('text-detail-name')).toHaveText('Sonos Amp (2)');
  await expect.poll(async () => (await api(page, 'GET', `/packages/${pkg.id}`)).body).toMatchObject({ name: 'Sonos Amp (2)', nameManuallyEdited: true });
  // P.O. (TRK-027) and ship-to (TRK-028), each edited in its band.
  await page.getByTestId('button-edit-po').click();
  await page.getByTestId('input-po-number').fill(`${po} B`);
  await page.getByTestId('button-save-po').click();
  await expect(page.getByTestId('text-detail-po')).toHaveText(`${po} B`);
  await page.getByTestId('select-delivery-location-detail').click();
  await page.getByTestId('option-ship-staples').click();
  await expect.poll(async () => (await api(page, 'GET', `/packages/${pkg.id}`)).body.deliveryLocation).toBe('Staples');
  // Mark received (TRK-033): delivered, and the next step is a photo while the photo rule is on.
  await page.getByTestId('button-detail-mark-received').click();
  await expect(page.getByTestId('badge-detail-status')).toHaveText('Delivered');
  await expect(page.getByTestId('button-detail-add-photo')).toBeVisible();
  // Back closes it (the phone's back gesture too); the row now sits under Delivered.
  await page.goBack();
  await expect(page.getByTestId('package-detail')).toBeHidden();
  await expect(page.getByTestId('group-delivered').getByTestId(`list-row-package-${pkg.id}`)).toBeVisible();
  expect(errors).toEqual([]);
});

test('dashboard: grouped order, headline numbers, filters, sync, select, bulk label and bulk delete (TRK-012…017, TRK-022)', async ({ page }, info) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/protrack');
  const po = `Order ${info.project.name} ${Date.now()}`;
  const pending = (await api(page, 'POST', '/packages', { trackingNumber: tracking(info), carrier: 'ups', name: 'Pending box', poNumber: po })).body;
  const delivered = (await api(page, 'POST', '/packages', { trackingNumber: tracking(info), carrier: 'ups', name: 'Delivered box', poNumber: po })).body;
  const problem = (await api(page, 'POST', '/packages', { trackingNumber: tracking(info), carrier: 'ups', name: 'Damaged box', poNumber: po })).body;
  await api(page, 'PATCH', `/packages/${delivered.id}/status`, { status: 'delivered' });
  await api(page, 'PATCH', `/packages/${problem.id}/status`, { status: 'exception' });
  await page.reload();
  // TRK-014 (changed, D-45): the Active switch counts the deployed packages; the headline numbers are arriving
  // today, in transit and problems, each a filter.
  const counts = (await api(page, 'GET', '/packages/counts')).body;
  await expect(page.getByTestId('segment-active')).toHaveText(new RegExp(`^Active\\s*${counts.deployed}$`));
  const active = (await api(page, 'GET', '/packages/active')).body as Array<{ status: string }>;
  await expect(page.getByTestId('stat-problems')).toContainText(String(active.filter((p) => p.status === 'exception').length));
  await expect(page.getByTestId('stat-in-transit')).toContainText(String(active.filter((p) => p.status === 'in_transit').length));
  // TRK-013 (changed, D-45): groups in order: problems first, then what is here (delivered), then waiting.
  await app(page).getByTestId('input-search').first().fill(po);
  const rows = app(page).locator('[data-testid^="list-row-package-"]');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveAttribute('data-testid', `list-row-package-${problem.id}`);
  await expect(rows.nth(1)).toHaveAttribute('data-testid', `list-row-package-${delivered.id}`);
  await expect(rows.nth(2)).toHaveAttribute('data-testid', `list-row-package-${pending.id}`);
  await expect(page.getByTestId('group-problem')).toContainText('Needs a look');
  await expect(rows.nth(0)).toContainText('Exception');
  // The Problems number filters to them; tapping it again clears it.
  await page.getByTestId('stat-problems').click();
  await expect(page.getByTestId('stat-problems')).toHaveAttribute('aria-pressed', 'true');
  await expect(rows).toHaveCount(1);
  await page.getByTestId('stat-problems').click();
  await expect(rows).toHaveCount(3);
  // TRK-012: the filter sheet (status, carrier, label).
  await page.getByTestId('button-filters').click();
  await page.getByTestId('filter-status-delivered').click();
  await page.getByTestId('button-filters-done').click();
  await expect(rows).toHaveCount(1);
  await expect(page.getByTestId('text-active-filters')).toContainText('Delivered');
  await page.getByTestId('button-clear-filters').click();
  await expect(rows).toHaveCount(3);
  // TRK-015 (changed, D-45): one row design; no card grid and no grid/list toggle.
  await expect(page.getByTitle('Grid view')).toHaveCount(0);
  await expect(app(page).locator('[data-testid^="card-package-"]')).toHaveCount(0);
  // TRK-022 (changed, D-45): the floating Active/Processed pill is gone.
  await expect(page.locator('[data-floating-bar]')).toHaveCount(0);

  // TRK-016: Check now runs the email scan, then the carrier refresh.
  const order: string[] = [];
  page.on('request', (r) => { if (/\/api\/protrack\/(email\/scan|packages\/refresh-all)$/.test(r.url())) order.push(new URL(r.url()).pathname); });
  const refreshed = page.waitForResponse((r) => r.url().endsWith('/api/protrack/packages/refresh-all'));
  await page.getByTestId('button-sync').click();
  await refreshed;
  expect(order).toEqual(['/api/protrack/email/scan', '/api/protrack/packages/refresh-all']);

  // TRK-017 (changed, D-45): Select in the header turns rows into checkboxes with an action bar.
  const label = (await api(page, 'POST', '/labels', { name: `Bulk ${info.project.name} ${Date.now()}`, color: '#3b82f6' })).body;
  await page.reload();
  await app(page).getByTestId('input-search').first().fill(po);
  await expect(rows).toHaveCount(3);
  await page.getByTestId('button-select').click();
  if (info.project.name === 'phone') await expect(page.getByTestId('fab-outlet')).toHaveCount(0); // no + button while selecting
  await page.getByTestId(`list-row-package-${pending.id}`).click();
  await expect(page.getByTestId(`list-row-package-${pending.id}`)).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('package-detail')).toBeHidden(); // a tap selects, it does not open
  await page.getByTestId('button-select-all').click();
  await expect(page.getByTestId('text-selected-count')).toHaveText('3 selected');
  // Bulk label: every selected package gets it.
  await page.getByTestId('button-bulk-label').click();
  await page.getByTestId(`option-bulk-label-${label.id}`).click();
  await expect.poll(async () => (await api(page, 'GET', '/packages/active')).body.filter((p: { poNumber: string; labels: Array<{ id: string }> }) => p.poNumber === po && p.labels.some((l) => l.id === label.id)).length).toBe(3);
  // In bulk only the label is added: names are never overwritten at once (TRK-032's rename is for one package).
  expect((await api(page, 'GET', `/packages/${pending.id}`)).body.name).toBe('Pending box');
  // Bulk delete with a confirm that says what is lost.
  await page.getByTestId('button-select').click();
  await page.getByTestId('button-select-all').click();
  await page.getByTestId('button-bulk-delete').click();
  await expect(page.getByTestId('sheet-button-delete')).toContainText('Delete 3 packages?');
  await page.getByTestId('button-delete-confirm').click();
  await expect.poll(async () => (await api(page, 'GET', '/packages/active')).body.filter((p: { poNumber: string }) => p.poNumber === po).length).toBe(0);
});

test('photos are private ProTech OS files: upload on a package, then process it into the Locker (TRK-034/043/044)', async ({ page }, info) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/protrack');
  const made = await api(page, 'POST', '/packages', { trackingNumber: tracking(info), carrier: 'ups', name: `Speaker ${info.project.name}`, poNumber: 'Jones' });
  expect(made.status).toBe(201);
  const id = made.body.id as string;
  await api(page, 'PATCH', `/packages/${id}/status`, { status: 'delivered' });
  await page.reload();

  // Processing without a photo is refused while the photo rule is on (A-TRK-08).
  const refused = await api(page, 'PATCH', `/packages/${id}/status`, { status: 'processed', processedLocation: 'locker' });
  expect(refused.status).toBe(400);
  expect(refused.body.code).toBe('PHOTOS_REQUIRED');

  // The package's one action is Add photo while it has none (D-45); its Photos band takes one from the library.
  await openPackage(page, id);
  await expect(page.getByTestId('button-detail-add-photo')).toBeVisible();
  await expect(page.getByTestId(`badge-photo-count-${id}`)).toHaveText('0');
  await page.getByTestId('package-detail').getByTestId('input-gallery-file').setInputFiles({ name: 'box.png', mimeType: 'image/png', buffer: PNG });
  // The app asks "Photo saved — Add another photo?" and offers Process (TRK-044); done for now.
  await expect(page.getByRole('dialog', { name: 'Photo saved' })).toBeVisible();
  await expect(page.getByTestId('button-photo-process')).toBeVisible();
  await page.getByTestId('button-photo-close').click();
  await expect(page.getByTestId(`badge-photo-count-${id}`)).toHaveText('1');
  await expect(page.getByTestId('photo-thumbnail-0')).toBeVisible();
  const withPhoto = await api(page, 'GET', `/packages/${id}`);
  const photo = withPhoto.body.photos[0] as string;
  expect(photo).toMatch(/^\/objects\/uploads\/[0-9a-f-]{36}$/);
  // The photo is served behind login (A-TRK-03).
  const served = await page.request.get(`/api/protrack${photo}`);
  expect(served.status()).toBe(200);
  expect(served.headers()['content-type']).toBe('image/png');

  // With a photo, the one action becomes Process: the storage-location sheet (TRK-034).
  await page.getByTestId('button-detail-process').click();
  await expect(page.getByTestId('sheet-process')).toContainText(`Where is “Speaker ${info.project.name}” stored?`.replace(/[“”]/g, '"'));
  await page.getByTestId('option-location-locker').click();
  await page.getByTestId('button-process-location-confirm').click();
  await expect.poll(async () => (await api(page, 'GET', `/packages/${id}`)).body.status).toBe('processed');
  const processed = (await api(page, 'GET', `/packages/${id}`)).body;
  expect(processed.processedLocation).toBe('locker');
  // Processed: stored in the Locker, by this person (TRK-007), and the one action is Mark active.
  await expect(page.getByTestId('text-storage-location')).toHaveText('Locker');
  await expect(page.getByTestId('text-processed-by')).not.toHaveText('…');
  await expect(page.getByTestId('button-detail-mark-active')).toBeVisible();
  await page.getByTestId('button-detail-back').click();

  // The Processed switch lists it (TRK-010/011).
  await page.getByTestId('segment-processed').click();
  await expect(page.getByTestId('segment-processed')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId(`list-row-package-${id}`)).toBeVisible();
  await expect(page.getByTestId(`list-row-package-${id}`)).toContainText('Locker');
  // Select → Mark active brings it back (TRK-040).
  await page.getByTestId('button-select').click();
  await page.getByTestId(`list-row-package-${id}`).click();
  await page.getByTestId('button-bulk-mark-active').click();
  await expect.poll(async () => (await api(page, 'GET', `/packages/${id}`)).body.status).toBe('delivered');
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
  await page.getByTestId('tab-unlinked-photos').click();
  // TRK-049: a tap enlarges the photo.
  await page.getByTestId(`img-photo-unlinked-${newest.id}`).click();
  await expect(page.getByTestId('img-enlarged-photo')).toBeVisible();
  await expect(page.getByTestId('img-enlarged-photo')).toHaveJSProperty('complete', true);
  expect(await page.getByTestId('img-enlarged-photo').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  await page.getByTestId('button-close-enlarged').click();
  await page.getByTestId(`button-photo-menu-${newest.id}`).click();
  await page.getByTestId(`menu-assign-${newest.id}`).click();
  await page.getByTestId('input-find-package').fill(`Sub ${info.project.name}`);
  await page.getByTestId(`option-package-${id}`).click();
  await page.getByTestId('button-confirm-assign').click();
  await expect.poll(async () => (await api(page, 'GET', `/packages/${id}`)).body.photos.length).toBe(1);
  expect((await api(page, 'GET', '/unassigned-photos')).body.some((p: { id: string }) => p.id === newest.id)).toBe(false);
});

test('labels: add one on a package; an unnamed package takes the label name (TRK-032/050/051)', async ({ page }, info) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/protrack');
  const made = await api(page, 'POST', '/packages', { trackingNumber: tracking(info), carrier: 'ups', poNumber: 'Label test' });
  const id = made.body.id as string;
  await page.reload();
  // D-45: labels are added on the package's own screen, not in the row.
  await openPackage(page, id);
  await page.getByTestId('band-po').getByTestId('button-add-label').click();
  await page.getByTestId('button-new-label-inline').click();
  await page.getByTestId('input-new-label-name').fill(`ADI ${info.project.name}`);
  await page.getByTestId('button-create-new-label').click();
  await expect.poll(async () => (await api(page, 'GET', `/packages/${id}`)).body.name).toBe(`ADI ${info.project.name} Package`);
  const labels = (await api(page, 'GET', `/packages/${id}/labels`)).body;
  expect(labels.map((l: { name: string }) => l.name)).toEqual([`ADI ${info.project.name}`]);
  await expect(page.getByTestId('text-detail-name')).toHaveText(`ADI ${info.project.name} Package`);
  // The row shows the label as a small neutral chip in its meta line (wider screens; a phone's line is too short).
  await page.getByTestId('button-detail-back').click();
  const chip = page.getByTestId(`list-row-package-${id}`).getByTestId(`badge-label-${labels[0].id}`);
  if (info.project.name === 'phone') await expect(chip).toBeHidden();
  else await expect(chip).toBeVisible();
});

test('CSV export escapes quotes and formula starts (TRK-018, A-TRK-18)', async ({ page }, info) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/protrack');
  await api(page, 'POST', '/packages', { trackingNumber: tracking(info), carrier: 'ups', name: '12" sub', poNumber: 'Quote test' });
  await api(page, 'POST', '/packages', { trackingNumber: tracking(info), carrier: 'ups', name: '=HYPERLINK("x")', poNumber: 'Formula test' });
  await page.reload();
  // D-45: Export CSV is in the ProTrack menu, on phones too.
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'ProTrack menu' }).click();
  await page.getByTestId('button-export-csv').click();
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
  await page.getByRole('button', { name: 'ProTrack menu' }).click();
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

test('phone: the + button photographs a box into Received photos; the floating pill is gone (TRK-022/047)', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'The + button is for phones.');
  await login(page, 'tech@e2e.test');
  await page.goto('/protrack');
  await expect(app(page)).toBeVisible();
  // The old Active/Processed/camera pill is retired (D-45): no floating module bar.
  await expect(page.getByTestId('button-bottom-camera-menu')).toHaveCount(0);
  await expect(page.locator('[data-floating-bar]')).toHaveCount(0);
  // The + button sits above the tab bar and is "Take photo".
  const fab = page.getByTestId('button-fab');
  await expect(fab).toHaveAccessibleName('Take photo');
  const f = (await fab.boundingBox())!;
  const bar = (await page.getByTestId('bottom-tab-bar').boundingBox())!;
  expect(f.y + f.height).toBeLessThanOrEqual(bar.y);
  // It opens the camera from the tap; the photo goes to Received photos, which opens on the unlinked ones.
  const before = (await api(page, 'GET', '/unassigned-photos')).body.length as number;
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), fab.click()]);
  await chooser.setFiles({ name: 'box.png', mimeType: 'image/png', buffer: PNG });
  await expect.poll(async () => (await api(page, 'GET', '/unassigned-photos')).body.length).toBe(before + 1);
  await expect(page).toHaveURL(/\/protrack\/photos\?view=unlinked$/);
  await expect(page.getByTestId('tab-unlinked-photos')).toHaveAttribute('aria-pressed', 'true');
  // Add package stays in the header.
  await page.goto('/protrack');
  await expect(page.getByTestId('button-add-package')).toBeVisible();
  // While a package is open, its screen covers the list and the + button goes away.
  const made = (await api(page, 'POST', '/packages', { trackingNumber: tracking(info), carrier: 'ups', name: 'Fab check', poNumber: 'Fab' })).body;
  await page.reload();
  await openPackage(page, made.id);
  await expect(page.getByTestId('fab-outlet')).toHaveCount(0);
  await page.getByTestId('button-detail-back').click();
  await expect(page.getByTestId('fab-outlet')).toBeVisible();
});

test('a canceled order leaves Active, shows under Filter → Canceled and restores (TRK-041)', async ({ page }, info) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/protrack');
  const made = (await api(page, 'POST', '/packages', { trackingNumber: tracking(info), carrier: 'ups', name: `Cancel ${info.project.name}`, poNumber: 'Cancel test' })).body;
  await page.reload();
  await openPackage(page, made.id);
  await page.getByTestId('button-detail-more').click();
  await page.getByTestId('button-cancel-package').click();
  await page.getByTestId('button-cancel-package-confirm').click();
  await expect.poll(async () => (await api(page, 'GET', `/packages/${made.id}`)).body.status).toBe('canceled');
  await expect(page.getByTestId(`list-row-package-${made.id}`)).toBeHidden();
  await page.getByTestId('button-filters').click();
  await page.getByTestId('filter-status-canceled').click();
  await page.getByTestId('button-filters-done').click();
  await openPackage(page, made.id);
  await page.getByTestId('button-uncancel-package').click();
  await expect.poll(async () => (await api(page, 'GET', `/packages/${made.id}`)).body.status).toBe('pending');
});
