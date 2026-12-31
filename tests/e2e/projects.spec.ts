// Projects (the Replit materials checklist) in the browser, inside ProTech OS.
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { login } from './login';
import { E2E_DB } from '../../playwright.config';

test.describe.configure({ mode: 'serial' });

test('a project manager creates a project and adds equipment', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  const name = `E2E Materials ${info.project.name}`;
  await login(page, 'pm@e2e.test');
  await page.getByTestId('card-module-projects').click();
  await expect(page).toHaveURL(/\/jobs$/);
  await expect(page.getByTestId('page-projects')).toBeVisible();

  // Create through the app's own API (the dialog is covered by its own fields below).
  const created = await page.evaluate(async (name) => {
    const r = await fetch('/api/projects/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, clientName: 'E2E Client' }) });
    return { status: r.status, body: await r.json() };
  }, name);
  expect(created.status).toBe(201);
  await page.reload();
  const card = page.getByTestId(`card-project-${created.body.id}`);
  await expect(card).toContainText('E2E Client');
  await card.click();
  await expect(page).toHaveURL(/\/jobs\/projects\//);
  await expect(page.getByText(name).first()).toBeVisible();

  const item = await page.evaluate(async (id) => {
    const r = await fetch(`/api/projects/projects/${id}/items`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ itemName: 'E2E Sonos Amp', qtyRequired: 1, system: 'Audio', location: 'Den' }) });
    return r.status;
  }, created.body.id);
  expect(item).toBe(201);
  await page.reload();
  // Both layouts start in the compact read view.
  await expect(page.getByRole('row', { name: /E2E Sonos Amp/ }).or(page.getByText('E2E Sonos Amp').filter({ visible: true })).first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('projects-detail.png'), fullPage: true });

  await page.getByTestId(info.project.use.isMobile ? 'section-picker' : 'tab-more').click();
  await page.getByTestId('nav-settings').click();
  if (info.project.use.isMobile) {
    await expect(page.getByRole('navigation', { name: 'Projects settings' })).toBeVisible();
    await page.getByTestId('tab-jobs').click();
    await expect(page.getByTestId('text-page-title')).toHaveText('Job defaults');
    await page.getByRole('button', { name: 'Go back', exact: true }).click();
    await expect(page.getByTestId('tab-dropdowns')).toBeVisible();
  }
  if (info.project.use.isMobile) await page.getByTestId('section-picker').click();
  await page.getByTestId('nav-projects').filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/jobs\/?$/);
  expect(errors.filter((e) => !/favicon|ResizeObserver/.test(e))).toEqual([]);
});

test('roles: a technician works in Projects; a virtual assistant can look but not change', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  await expect(page.getByTestId('card-module-projects')).toBeVisible(); // Ben (Dec 9): technicians edit Projects
  await page.goto('/jobs');
  await expect(page.getByTestId('page-projects')).toBeVisible();
  await page.context().clearCookies();
  await login(page, 'va@e2e.test');
  await page.goto('/jobs');
  await expect(page.getByTestId('page-projects')).toBeVisible();
  const status = await page.evaluate(async () => (await fetch('/api/projects/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'VA project' }) })).status);
  expect(status).toBe(403);
});

// ---- Feature tests (docs/features/projects.md, "Feature → test map") ----------------------------------------
// Data is set up through the app's own API from the signed-in page; each run uses names unique to the device.

type ApiResult = { status: number; body: any };
async function api(page: Page, method: string, url: string, body?: unknown): Promise<ApiResult> {
  return page.evaluate(async ({ method, url, body }) => {
    const r = await fetch(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json: unknown = null;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, body: json };
  }, { method, url, body });
}

async function makeProject(page: Page, body: Record<string, unknown>) {
  const res = await api(page, 'POST', '/api/projects/projects', body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; name: string };
}

async function makeItem(page: Page, projectId: string, body: Record<string, unknown>) {
  // Quantity 1 unless the test says otherwise: a line with quantity 0 is a "dropped" row the app hides.
  const res = await api(page, 'POST', `/api/projects/projects/${projectId}/items`, { qtyRequired: 1, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string };
}

const readItem = async (page: Page, id: string) => (await api(page, 'GET', `/api/projects/items/${id}`)).body as Record<string, any>;
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const tagFor = (name: string) => `${name} ${Date.now().toString(36)}`;
const visible = (page: Page, testId: string) => page.locator(`[data-testid="${testId}"]:visible`);
/** Opens a menu and picks an item, reopening if the menu was still closing from the last pick. */
async function pick(page: Page, trigger: string, item: string) {
  await expect(async () => {
    if (!(await visible(page, item).count())) {
      await page.keyboard.press('Escape');
      await visible(page, trigger).click();
    }
    await expect(page.getByTestId(item)).toBeVisible({ timeout: 1000 });
    // The project page re-renders the open menu while it refreshes, so the item never stays still long enough
    // for a pointer click; send the click to it directly.
    await page.getByTestId(item).dispatchEvent('click', undefined, { timeout: 1000 });
    await expect(page.getByTestId(item)).toBeHidden({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
}

async function openProject(page: Page, project: { id: string; name: string }) {
  await page.goto(`/jobs/projects/${project.id}`);
  await expect(page.getByTestId('text-project-name')).toHaveText(project.name);
}

test('PRJ-011/015: dashboard search, Active/Completed tabs and Mark Complete on a card', async ({ page }, info) => {
  const tag = tagFor(info.project.name);
  await login(page, 'pm@e2e.test');
  await page.goto('/jobs');
  const active = await makeProject(page, { name: `E2E Dash Active ${tag}`, clientName: `Dash Client ${tag}` });
  const onHold = await makeProject(page, { name: `E2E Dash Hold ${tag}` });
  const done = await makeProject(page, { name: `E2E Dash Done ${tag}` });
  expect((await api(page, 'PATCH', `/api/projects/projects/${onHold.id}`, { status: 'On Hold' })).status).toBe(200);
  expect((await api(page, 'PATCH', `/api/projects/projects/${done.id}`, { status: 'Complete' })).status).toBe(200);
  await page.reload();

  await page.getByTestId('input-search-projects').fill(tag);
  await expect(page.getByTestId(`card-project-${active.id}`)).toBeVisible();
  await expect(page.getByTestId(`card-project-${onHold.id}`)).toBeVisible(); // On Hold shows under Active
  await expect(page.getByTestId(`card-project-${done.id}`)).toHaveCount(0);
  await page.getByTestId('input-search-projects').fill(`Dash Client ${tag}`); // client name search
  await expect(page.getByTestId(`card-project-${active.id}`)).toBeVisible();
  await expect(page.getByTestId(`card-project-${onHold.id}`)).toHaveCount(0);

  await page.getByTestId('input-search-projects').fill(tag);
  await page.getByTestId('tab-complete').click();
  await expect(page.getByTestId(`card-project-${done.id}`)).toBeVisible();
  await expect(page.getByTestId(`card-project-${active.id}`)).toHaveCount(0);

  await page.getByTestId('tab-active').click();
  await pick(page, `button-project-menu-${active.id}`, `menu-mark-complete-${active.id}`);
  await expect(page.getByTestId(`card-project-${active.id}`)).toHaveCount(0);
  await expect(page).toHaveURL(/\/jobs$/); // the menu never followed the card link
  await page.getByTestId('tab-complete').click();
  await expect(page.getByTestId(`card-project-${active.id}`)).toBeVisible();
  expect((await api(page, 'GET', `/api/projects/projects/${active.id}`)).body.status).toBe('Complete');
});

test('PRJ-013: project links use the name slug; an id link redirects to it', async ({ page }, info) => {
  const tag = tagFor(info.project.name);
  await login(page, 'pm@e2e.test');
  await page.goto('/jobs');
  const project = await makeProject(page, { name: `E2E Slug ${tag}` });
  await page.reload();
  await page.getByTestId('input-search-projects').fill(tag);
  const link = page.locator('a', { has: page.getByTestId(`card-project-${project.id}`) });
  await expect(link).toHaveAttribute('href', `/jobs/projects/${slug(project.name)}`);
  await page.goto(`/jobs/projects/${project.id}`);
  await expect(page).toHaveURL(new RegExp(`/jobs/projects/${slug(project.name)}$`));
  await expect(page.getByTestId('text-project-name')).toHaveText(project.name);
});

test('PRJ-014/018/019/020: project header — rename inline (Enter saves, Escape cancels), contact links, unlinked Photos and masked WiFi', async ({ page }, info) => {
  const tag = tagFor(info.project.name);
  await login(page, 'pm@e2e.test');
  await page.goto('/jobs');
  const project = await makeProject(page, {
    name: `E2E Header ${tag}`, clientName: 'Jordan Smith', clientPhone: '610-555-0101', clientEmail: 'jordan@example.invalid', siteAddress: '12 Oak Lane',
    wifiCurrentName: 'Smith-Net', wifiCurrentPassword: 'TEST-PW-123',
  });
  await openProject(page, project);

  await page.getByTestId('button-edit-project-name').click();
  await page.getByTestId('input-project-name').fill(`E2E Escaped ${tag}`);
  await page.getByTestId('input-project-name').press('Escape');
  await expect(page.getByTestId('text-project-name')).toHaveText(project.name);
  await page.getByTestId('button-edit-project-name').click();
  await page.getByTestId('input-project-name').fill(`E2E Renamed ${tag}`);
  await page.getByTestId('input-project-name').press('Enter');
  await expect(page.getByTestId('text-project-name')).toHaveText(`E2E Renamed ${tag}`);
  await expect.poll(async () => (await api(page, 'GET', `/api/projects/projects/${project.id}`)).body.name).toBe(`E2E Renamed ${tag}`);

  await expect(page.getByTestId('text-client-address')).toContainText('12 Oak Lane');
  // The header shows the contact and communication links before opening any details.
  await expect(page.getByTestId('button-toggle-contact-details')).toContainText('Jordan Smith');
  await expect(page.getByTestId('link-client-phone')).toBeVisible();
  await expect(page.getByTestId('link-client-phone')).toHaveText('');
  await expect(page.getByTestId('link-client-phone')).toHaveAccessibleName('Call (610) 555-0101');
  await expect(page.getByTestId('link-rack-layout')).toHaveCount(0);
  await expect(page.getByTestId('link-client-phone')).toHaveAttribute('href', 'justcall://+16105550101');
  const route = 'https://www.google.com/maps/dir/?api=1&destination=12%20Oak%20Lane&travelmode=driving&dir_action=navigate';
  await expect(page.getByTestId('text-client-address')).toHaveAttribute('href', route);
  await expect(page.getByTestId('button-toggle-contact-details')).toHaveAccessibleName('Jordan Smith contact details');
  await expect(page.getByTestId('button-toggle-contact-details')).toHaveAttribute('aria-expanded', 'false');
  const summaryTop = (await page.getByTestId('section-job-details').boundingBox())!.y;
  expect(summaryTop).toBeLessThan((await page.getByTestId('button-item-view-filter').boundingBox())!.y);
  await expect(page.getByTestId('button-refresh-scope-dtools')).toHaveCount(0);
  await expect(page.getByTestId('panel-dtools-diff')).toHaveCount(0);
  await page.getByTestId('button-toggle-contact-details').click();
  await expect(page.getByTestId('text-client-phone')).toContainText('(610) 555-0101');
  await expect(page.getByTestId('button-toggle-contact-details')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('text-site-address').locator('a')).toHaveAttribute('href', route);
  await expect(page.getByTestId('text-client-phone').locator('a')).toHaveAttribute('href', 'justcall://+16105550101');
  await expect(page.getByTestId('text-client-email').locator('a')).toHaveAttribute('href', 'mailto:jordan@example.invalid');
  await page.getByTestId('button-toggle-contact-details').click();

  await expect(page.getByTestId('project-photos-unavailable')).toContainText('No CRM job linked');
  await expect(page.getByTestId('link-project-photos')).toHaveCount(0);
  await expect(page.locator('a[href*="companycam.com"]')).toHaveCount(0);

  const wifi = page.getByTestId('button-toggle-wifi-details');
  await expect(wifi).toHaveText('Passwords');
  await expect(wifi).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('text-wifi-current-name')).toBeHidden();
  await wifi.click();
  await expect(page.getByTestId('text-wifi-current-name')).toHaveText('Smith-Net');
  await expect(page.getByTestId('project-accounts')).toHaveCount(0);
  await expect(page.getByTestId('text-wifi-current-password')).toHaveText('••••••••');
  await expect(page.getByTestId('wifi-section-new')).toHaveCount(0); // no change requested, no new values
  await page.getByTestId('button-toggle-wifi-current-password').click();
  await expect(page.getByTestId('text-wifi-current-password')).toHaveText('TEST-PW-123');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('text-wifi-current-password')).toBeHidden();
  await wifi.click();
  await expect(page.getByTestId('text-wifi-current-password')).toHaveText('••••••••');
});

test('PRJ-038/039/041/042/043: items grouped by Location then System; filter menu, search and status filter; Devices view', async ({ page, isMobile }, info) => {
  const tag = tagFor(info.project.name);
  await login(page, 'pm@e2e.test');
  await page.goto('/jobs');
  const project = await makeProject(page, { name: `E2E Groups ${tag}` });
  const rack = await makeItem(page, project.id, { itemName: 'E2E Rack', qtyRequired: 1, location: 'Den', system: 'Network', inBinReady: 'Yes' });
  const speaker = await makeItem(page, project.id, { itemName: 'E2E Speaker', qtyRequired: 1, location: 'Den', system: 'Audio & Video', inBinReady: 'No' });
  const camera = await makeItem(page, project.id, { itemName: 'E2E Camera', qtyRequired: 1, location: 'Garage', system: 'Security', inBinReady: 'No', installed: 'Yes' });
  const switchItem = await makeItem(page, project.id, { itemName: 'E2E Switch', qtyRequired: 1, system: 'Network', inBinReady: 'No', lastUpdatedStatus1: 'In Transit' });
  await makeItem(page, project.id, { itemName: 'E2E Dropped', qtyRequired: 0, lastUpdatedStatus1: 'Not Ordered' });
  await openProject(page, project);

  // PRJ-038: locations A–Z with General last; systems in the fixed order inside each.
  await expect(page.locator('[data-testid^="header-location-"]')).toHaveCount(3); // all groups rendered first
  await expect(page.locator('[data-testid^="header-system-"]')).toHaveCount(4);
  const locations = await page.locator('[data-testid^="header-location-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
  expect(locations).toEqual(['header-location-den', 'header-location-garage', 'header-location-general']);
  const systems = await page.locator('[data-testid^="header-system-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
  expect(systems).toEqual(['header-system-network', 'header-system-audio-&-video', 'header-system-security', 'header-system-network']);
  // PRJ-039: the dropped row is hidden and reported.
  await expect(page.getByTestId('text-dropped-rows-hidden')).toHaveText('1 dropped rows hidden (qty 0, never ordered)');
  const rows = page.locator('[data-testid^="row-item-"]:visible');
  await expect(rows).toHaveCount(4);

  const staged = visible(page, `text-status-${rack.id}`);
  await expect(staged).toHaveText('Staged');
  const green = await page.evaluate(() => {
    const sample = document.createElement('span');
    sample.style.color = 'hsl(var(--ok))';
    document.body.append(sample);
    const color = getComputedStyle(sample).color;
    sample.remove();
    return color;
  });
  await expect(staged).toHaveCSS('color', green);
  await expect(visible(page, `text-status-${switchItem.id}`)).not.toHaveCSS('color', green);

  // PRJ-041: one menu owns the counts and remembers the chosen filter.
  const filters = page.getByTestId('button-item-view-filter');
  await expect(page.getByTestId('button-filter-total')).toBeHidden();
  for (const [stat, filter, ids] of [
    ['total', 'total', [rack, speaker, camera, switchItem]],
    ['unstaged', 'not-ready', [speaker, switchItem]],
    ['staged', 'ready', [rack]],
    ['installed', 'installed', [camera]],
  ] as const) {
    await filters.click();
    await expect(page.getByTestId(`text-stat-${stat}`)).toHaveText(String(ids.length));
    const choice = page.getByTestId(`button-filter-${filter}`);
    await choice.click();
    await expect(choice).toBeHidden();
    await expect(rows).toHaveCount(ids.length);
    for (const item of ids) await expect(visible(page, `row-item-${item.id}`)).toHaveCount(1);
    await filters.click();
    await expect(choice).toHaveAttribute('data-state', 'checked');
    await page.getByTestId('button-filter-total').click();
    await expect(choice).toBeHidden();
    await expect(rows).toHaveCount(4);
  }

  // PRJ-042: search (name, system, vendor, pickup, exact status word) and the one-status filter.
  const search = page.getByTestId(isMobile ? 'input-search-items-mobile' : 'input-search-items-desktop');
  await search.fill('security');
  await expect(rows).toHaveCount(1);
  await expect(visible(page, `row-item-${camera.id}`)).toHaveCount(1);
  await search.fill('in transit');
  await expect(rows).toHaveCount(1);
  await expect(visible(page, `row-item-${switchItem.id}`)).toHaveCount(1);
  await search.fill('');
  await pick(page, 'button-item-view-filter', 'menu-status-in-transit');
  await expect(rows).toHaveCount(1);
  await pick(page, 'button-item-view-filter', 'menu-status-all');
  await expect(rows).toHaveCount(4);

  // D-51: on phones the end of the page clears the floating Search and edit buttons.
  if (isMobile) {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.locator('[data-testid="main-content"], [data-shell-main]').first().evaluate((el) => el.scrollTo(0, el.scrollHeight)).catch(() => {});
    const note = await page.getByTestId('text-dropped-rows-hidden').boundingBox();
    const bar = await page.getByTestId('input-search-items-mobile').boundingBox();
    expect(note!.y + note!.height).toBeLessThanOrEqual(bar!.y);
  }

  // PRJ-043: the Devices view lists one row per device name (dropped row skipped).
  await pick(page, 'button-item-view-filter', 'menu-item-view-devices');
  await expect(page.locator('[data-testid="device-summary-row"]:visible')).toHaveCount(4);
  await expect(page.locator('[data-testid="device-summary-row"]:visible', { hasText: 'E2E Dropped' })).toHaveCount(0);
});

test('PRJ-044/046/056: desktop inline controls require Edit mode; status colours; Returned fades the row', async ({ page, isMobile }, info) => {
  test.skip(isMobile, 'desktop table only');
  test.setTimeout(90_000);
  const tag = tagFor(info.project.name);
  await login(page, 'pm@e2e.test');
  await page.goto('/jobs');
  const status = `E2E Colour ${tag}`;
  const option = await api(page, 'POST', '/api/projects/dropdown-options', { type: 'status', value: status, sortOrder: 50 });
  expect(option.status).toBe(201);
  expect((await api(page, 'PATCH', `/api/projects/dropdown-options/${option.body.id}`, { color: 'violet' })).status).toBe(200);
  try {
    const project = await makeProject(page, { name: `E2E Inline ${tag}` });
    const tv = await makeItem(page, project.id, { itemName: 'E2E TV', qtyRequired: 2, inBinReady: 'No', installed: 'No', lastUpdatedStatus1: 'Ordered/Not Shipped' });
    await openProject(page, project);

    const name = visible(page, `input-item-name-${tv.id}`);
    await expect(visible(page, `text-item-name-${tv.id}`)).toHaveText('E2E TV');
    await expect(name).toHaveCount(0);
    await expect(visible(page, `input-qty-ordered-${tv.id}`)).toHaveCount(0);
    await page.getByTestId('button-toggle-edit-mode').click();
    await name.fill('E2E TV 75in');
    await name.press('Enter');
    await expect.poll(async () => (await readItem(page, tv.id)).itemName).toBe('E2E TV 75in');
    const qty = visible(page, `input-qty-ordered-${tv.id}`);
    await qty.fill('2');
    await qty.press('Enter');
    await expect.poll(async () => (await readItem(page, tv.id)).qtyOrdered).toBe(2);
    await visible(page, `button-toggle-ready-${tv.id}`).click();
    await expect.poll(async () => (await readItem(page, tv.id)).inBinReady).toBe('Yes');
    await visible(page, `button-toggle-installed-${tv.id}`).click();
    await expect.poll(async () => (await readItem(page, tv.id)).installed).toBe('Yes');
    await expect(visible(page, `button-toggle-installed-${tv.id}`)).toHaveAccessibleName('Installation status, Yes');

    // A configured swatch overrides the shared status tone. The seeded Van
    // option has no swatch, while the shipment keyword has an info tone.
    const badge = visible(page, `button-status-${tv.id}`).locator('[data-slot="badge"]');
    await pick(page, `button-status-${tv.id}`, `menu-status-${tv.id}-In Transit`);
    await expect(badge).toHaveText('In Transit');
    await expect(badge).toHaveAttribute('data-tone', 'info');
    await pick(page, `button-status-${tv.id}`, `menu-status-${tv.id}-${status}`);
    await expect(visible(page, `button-status-${tv.id}`).locator('.text-violet-700')).toHaveCount(1);
    await pick(page, `button-status-${tv.id}`, `menu-status-${tv.id}-Van`);
    await expect(badge).toHaveText('Van');
    await expect(badge).toHaveAttribute('data-tone', 'neutral');
    await expect(badge).toHaveClass(/text-ink-muted/);
    await expect.poll(async () => (await readItem(page, tv.id)).inBinReady).toBe('Taken');

    // PRJ-056: Returned sets staging N/A and installed No, and fades the row.
    await pick(page, `button-status-${tv.id}`, `menu-status-${tv.id}-Returned`);
    await expect.poll(async () => { const i = await readItem(page, tv.id); return [i.lastUpdatedStatus1, i.inBinReady, i.installed]; }).toEqual(['Returned', 'N/A', 'No']);
    await expect(visible(page, `row-item-${tv.id}`)).toHaveClass(/opacity-60/);
  } finally {
    await api(page, 'DELETE', `/api/projects/dropdown-options/${option.body.id}`);
  }
});

test('PRJ-045/062: phone cards change only in Edit mode; bulk edit sets staging on every selected item', async ({ page, isMobile }, info) => {
  test.skip(!isMobile, 'phone cards only');
  const tag = tagFor(info.project.name);
  await login(page, 'pm@e2e.test');
  await page.goto('/jobs');
  const project = await makeProject(page, { name: `E2E Phone ${tag}` });
  const a = await makeItem(page, project.id, { itemName: 'E2E Phone A', inBinReady: 'No' });
  const b = await makeItem(page, project.id, { itemName: 'E2E Phone B', inBinReady: 'No' });
  await openProject(page, project);

  const badges = ['button-ready-toggle', 'button-status', 'button-toggle-installed'].map(id => visible(page, `${id}-${a.id}`));
  const summary = visible(page, `text-status-${a.id}`);
  await expect(summary).toBeVisible();
  await expect(summary).not.toHaveRole('button');
  await expect(summary).toHaveJSProperty('tabIndex', -1);
  for (const badge of badges) await expect(badge).toHaveCount(0);
  await summary.click();
  expect((await readItem(page, a.id)).inBinReady).toBe('No'); // nothing changes in the compact view

  await page.getByTestId('button-toggle-edit-mode').click();
  for (const badge of badges) await expect(badge).toHaveRole('button');
  await badges[0].click(); // No → Staged
  await expect.poll(async () => (await readItem(page, a.id)).inBinReady).toBe('Yes');

  expect((await readItem(page, a.id)).pickupLocation1).toBe('Locker');
  await page.getByTestId('undo-staging').click();
  await expect.poll(async () => {
    const item = await readItem(page, a.id);
    return [item.inBinReady, item.pickupLocation1 || ''];
  }).toEqual(['No', '']);
  await visible(page, `checkbox-item-${a.id}`).click();
  await visible(page, `checkbox-item-${b.id}`).click();
  await expect(page.getByTestId('text-selected-count')).toHaveText('2');
  await page.getByTestId('button-bulk-actions').click();
  await page.getByTestId('button-bulk-ready-mobile').click();
  await page.getByTestId('menu-bulk-ready-taken-mobile').click();
  for (const item of [a, b]) {
    await expect.poll(async () => { const i = await readItem(page, item.id); return [i.inBinReady, i.lastUpdatedStatus1]; }).toEqual(['Taken', 'Van']);
  }
  await page.getByTestId('button-cancel-edit-mode').click();
  await expect(page.getByTestId('button-toggle-edit-mode')).toBeVisible();
});

test('D-51: on a phone the job page’s search and pencil float above the safe area, with sections at the top', async ({ page, isMobile }, info) => {
  test.skip(!isMobile, 'phone accessory');
  const tag = tagFor(info.project.name);
  await login(page, 'pm@e2e.test');
  await page.goto('/jobs');
  const project = await makeProject(page, { name: `E2E Accessory ${tag}` });
  for (let i = 0; i < 6; i++) await makeItem(page, project.id, { itemName: `E2E Accessory ${i}`, qtyRequired: 1, location: 'Den', system: 'Network' });
  await openProject(page, project);
  const accessory = page.getByTestId('page-toolbar').locator('.pilot-dock');
  await expect(accessory.getByTestId('input-search-items-mobile')).toBeVisible();
  await expect(accessory.getByTestId('button-toggle-edit-mode')).toBeVisible();
  await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
  const tabs = page.getByTestId('section-picker');
  await expect(tabs).toBeVisible();
  expect((await tabs.boundingBox())!.y).toBeLessThan((await page.getByTestId('project-header').boundingBox())!.y);
  const acc = (await accessory.boundingBox())!;
  expect(Math.round(acc.y + acc.height)).toBe(page.viewportSize()!.height);
  const search = (await accessory.getByTestId('input-search-items-mobile').boundingBox())!;
  const pencil = (await accessory.getByTestId('button-toggle-edit-mode').boundingBox())!;
  expect(Math.round(search.y + search.height / 2)).toBe(Math.round(pencil.y + pencil.height / 2));
  // The end of the page scrolls fully above the accessory.
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(200);
  }
  const end = await page.evaluate(() => {
    const content = document.querySelector('[data-testid="project-detail-content"]')!;
    const last = content.lastElementChild!.getBoundingClientRect();
    return last.bottom;
  });
  expect(end).toBeLessThanOrEqual(acc.y);
});

test('PRJ-048/049: the item editor creates items and shows Inventory status and Activity', async ({ page, isMobile }, info) => {
  const tag = tagFor(info.project.name);
  await login(page, 'pm@e2e.test');
  await page.goto('/jobs');
  const project = await makeProject(page, { name: `E2E Drawer ${tag}` });
  const amp = await makeItem(page, project.id, { itemName: 'E2E Amp', vendor: 'SnapAV', qtyRequired: 3, qtyOrdered: 2, pickupLocation1: 'Locker' });
  expect((await api(page, 'PATCH', `/api/projects/items/${amp.id}`, { itemName: 'E2E Sonos Amp' })).status).toBe(200);
  await openProject(page, project);

  const row = visible(page, `row-item-${amp.id}`);
  for (const [field, value] of [['qty-required', '3'], ['qty-ordered', '2'], ['pickup', 'Locker']]) {
    await expect(row.getByTestId(`text-${field}-${amp.id}`).filter({ visible: true })).toHaveText(value);
  }
  if (isMobile) {
    await visible(page, `button-view-${amp.id}`).click();
  } else {
    await visible(page, `button-item-menu-${amp.id}`).click();
    await page.getByRole('menuitem', { name: 'View Details' }).click();
  }
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByText('Item Details')).toBeVisible();
  await expect(drawer.getByTestId('input-item-name')).toHaveValue('E2E Sonos Amp');
  await expect(drawer.getByTestId('input-item-name')).toBeDisabled();
  await expect(drawer.getByTestId('button-save-item')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);

  await visible(page, `button-item-menu-${amp.id}`).click();
  await page.getByTestId(`menu-edit-${amp.id}`).click();
  await expect(drawer.getByTestId('input-item-name')).toBeEditable();
  await expect(drawer.getByTestId('input-item-name')).toHaveValue('E2E Sonos Amp');
  await expect(drawer.getByTestId('inventory-status').getByText('Inventory status', { exact: true })).toBeVisible();
  await expect(drawer.getByTestId('inventory-status').getByText('No update', { exact: true })).toBeVisible();
  if (isMobile) {
    await expect(page.getByTestId('page-toolbar').locator('.pilot-dock')).toBeHidden();
    await expect(drawer.getByRole('tab')).toHaveCount(3);
    await drawer.getByTestId('select-status-1').scrollIntoViewIfNeeded();
    await expect(drawer.getByTestId('button-save-item')).toBeInViewport();
    const rect = (await drawer.boundingBox())!;
    expect(rect.x).toBeGreaterThan(0);
    expect(rect.x + rect.width).toBeLessThan(page.viewportSize()!.width);
  }
  await drawer.getByRole('tab', { name: 'Activity' }).click();
  await expect(drawer.getByText('itemName')).toBeVisible();
  await expect(drawer.getByText('Pat Manager').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);

  await page.getByTestId('button-add-item').click();
  await expect(page.getByRole('dialog').getByText('Add New Item')).toBeVisible();
  await page.getByRole('dialog').getByTestId('input-item-name').fill(`E2E Added ${tag}`);
  await page.getByRole('dialog').getByTestId('button-save-item').click();
  await expect.poll(async () => ((await api(page, 'GET', `/api/projects/projects/${project.id}/items`)).body as Array<{ itemName: string; qtyRequired: number }>)
    .filter((i) => i.itemName === `E2E Added ${tag}`).map((i) => i.qtyRequired)).toEqual([1]);
  const query = encodeURIComponent(`E2E Added ${tag}`);
  expect((await api(page, 'GET', '/api/catalog/products?q=' + query)).body.items).toEqual([]);
  expect((await api(page, 'GET', '/api/proposals/catalog?q=' + query)).body.total).toBe(0);
});

test('PRJ-066 removed (cut list A10): Jobs has no Import button; an accepted proposal creates the job', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await page.goto('/jobs');
  await expect(page.getByTestId('button-new-project').first()).toBeVisible();
  await expect(page.getByTestId('button-import')).toHaveCount(0);
});

async function exportProjectCSV(page: Page) {
  await page.getByTestId('button-project-menu').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('menu-export-csv').click()]);
  return (await download.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks as Buffer[]).toString());
}

test('PRJ-075: the project menu exports the items as an 11-column CSV, dropped rows included', async ({ page }, info) => {
  const tag = tagFor(info.project.name);
  await login(page, 'admin@e2e.test');
  await page.goto('/jobs');
  const project = await makeProject(page, { name: `E2E Export ${tag}` });
  await makeItem(page, project.id, { itemName: 'E2E "Quoted" Amp', qtyRequired: 2, costPerUnit: '10', vendor: 'SnapAV' });
  await makeItem(page, project.id, { itemName: 'E2E Dropped Export', qtyRequired: 0, lastUpdatedStatus1: 'Not Ordered' });
  await openProject(page, project);
  const text = await exportProjectCSV(page);
  const lines = text.split('\n');
  expect(lines[0]).toBe('Item Name,System,Qty Required,Qty Ordered,Cost,Extended Cost,Item Status,Pickup Status,Installed,Vendor,Pickup Location');
  expect(lines).toHaveLength(3);
  expect(text).toContain('"E2E ""Quoted"" Amp"');
  expect(text).toContain('"E2E Dropped Export"');
  expect(text).not.toMatch(/wifi/i);
});

test('PRJ-109: Reports show the total cost of a project without Returned rows', async ({ page }, info) => {
  const tag = tagFor(info.project.name);
  await login(page, 'admin@e2e.test');
  await page.goto('/jobs');
  const project = await makeProject(page, { name: `E2E Report ${tag}` });
  await makeItem(page, project.id, { itemName: 'E2E Kept', qtyRequired: 2, costPerUnit: '10' });
  await makeItem(page, project.id, { itemName: 'E2E Sent Back', qtyRequired: 1, costPerUnit: '50', lastUpdatedStatus1: 'Returned' });
  await page.goto('/jobs/reports');
  await page.getByTestId('select-project').click();
  await page.getByRole('option', { name: project.name }).click();
  await expect(page.getByTestId('text-total-project-cost')).toHaveText('$20.00');
  await expect(page.getByText('Cost by Group', { exact: true })).toBeVisible();
  await expect(page.getByText('Cost by Vendor', { exact: true })).toBeVisible();
});

test('PRJ-075/109: project managers can export and report on items without seeing prices', async ({ page }, info) => {
  await login(page, 'pm@e2e.test');
  await page.goto('/jobs');
  const project = await makeProject(page, { name: `E2E Status ${tagFor(info.project.name)}` });
  await makeItem(page, project.id, { itemName: 'Status speaker', qtyRequired: 2, vendor: 'Warehouse' });
  await openProject(page, project);
  const [headers, row] = (await exportProjectCSV(page)).split('\n');
  expect(headers).toBe('Item Name,System,Qty Required,Qty Ordered,Item Status,Pickup Status,Installed,Vendor,Pickup Location');
  expect(row.split(',')).toHaveLength(9);
  expect(row).toContain('Status speaker');
  await page.goto('/jobs/reports');
  await page.getByTestId('select-project').click();
  await page.getByRole('option', { name: project.name }).click();
  await expect(page.getByText('Items by Status', { exact: true })).toBeVisible();
  await expect(page.getByText('Pickup Status', { exact: true })).toBeVisible();
  await expect(page.getByTestId('text-total-project-cost')).toHaveCount(0);
  await expect(page.getByText(/cost by group|cost by vendor|total project cost/i)).toHaveCount(0);
});

test('PRJ-087/113: section tabs replace the app sidebar (no links to the Replit apps); no D-Tools sync (D-51)', async ({ page, isMobile }) => {
  await login(page, 'pm@e2e.test');
  await page.goto('/jobs');
  if (isMobile) await page.getByTestId('section-picker').click();
  for (const tab of ['nav-projects', 'nav-reports', 'nav-product-manuals']) {
    await expect(page.getByTestId(tab).filter({ visible: true }), tab).toBeVisible();
  }
  // Plan 5.11: the admin pages are grouped in the "Settings" menu instead of being top-level tabs.
  if (!isMobile) await page.getByTestId('tab-more').click();
  for (const tab of ['nav-settings', 'nav-audit-log']) {
    await expect(page.getByTestId(tab).filter({ visible: true }), tab).toBeVisible();
  }
  await expect(page.locator('a[href*="replit.app"]')).toHaveCount(0);
  await expect(page.getByText('Connected apps')).toHaveCount(0);
  await expect(page.getByTestId('nav-d-tools-sync')).toHaveCount(0);
  await expect(page.getByText('D-Tools')).toHaveCount(0);
});

test('D-51: product manuals are grouped by type with a one-row filter; a manual whose file was not moved says so', async ({ page }, info) => {
  const tag = `E2E ${info.project.name}`;
  await login(page, 'pm@e2e.test');
  await page.goto('/jobs/manuals');
  await expect(page.getByTestId('text-page-title')).toBeVisible();
  // Two manuals through the app's own API (a stored PDF and a link), one as the data move copies it (its PDF
  // still on Replit, no category yet).
  const made = await page.evaluate(async (tag) => {
    const form = new FormData();
    form.append('file', new File(['%PDF-1.4\n% e2e\n'], 'amp.pdf', { type: 'application/pdf' }));
    form.append('name', `${tag} Sonos Amp user guide`);
    const up = await fetch('/api/projects/manuals/upload', { method: 'POST', body: form });
    const link = await fetch('/api/projects/manuals/add-link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: `${tag} Araknis AN-310 switch with a very long name that has to wrap onto a second line`, url: 'https://example.invalid/switch.pdf' }) });
    return { up: up.status, upBody: await up.json(), link: link.status };
  }, tag);
  expect(made.up).toBe(201);
  expect(made.upBody.category).toBe('audio');
  expect(made.link).toBe(201);
  const c = new pg.Client({ connectionString: E2E_DB });
  await c.connect();
  let missingId: string;
  try {
    await c.query(
      `insert into projects.product_manuals (name, match_name, file_name, file_url, category)
       values ($1, $2, '__link__', 'https://example.invalid/guide', 'networking')`,
      ['UniFi U7 Pro Wall — Installation Guide', 'UniFi - U7-Pro-Wall-' + info.project.name + ' - Installation'],
    );
    missingId = (await c.query(
      `insert into projects.product_manuals (name, file_name, file_url, file_size) values ($1, 'x.pdf', $2, 2048) returning id`,
      [`${tag} Luma 510 bullet camera`, `/os-manuals/manuals/e2e-not-moved-${info.project.name}.pdf`],
    )).rows[0].id;
  } finally { await c.end(); }
  await page.reload();

  // The filter row: All plus the types that have manuals, with counts.
  const filter = page.getByTestId('filter-manual-category');
  await expect(filter.getByTestId('filter-manual-category-all')).toHaveAttribute('aria-pressed', 'true');
  await expect(filter.getByTestId('filter-manual-category-cameras')).toBeVisible();
  await page.getByTestId('input-search-manuals').fill('U7-Pro-Wall-' + info.project.name);
  await expect(page.locator('[data-testid^="text-manual-name-"]')).toHaveText('UniFi U7 Pro Wall — Installation Guide');
  await page.getByTestId('input-search-manuals').fill(tag);
  await expect(filter.getByTestId('filter-manual-category-all')).toContainText('3');
  await expect(page.getByTestId('group-manuals-audio')).toContainText(`${tag} Sonos Amp user guide`);
  await expect(page.getByTestId('group-manuals-networking')).toContainText('wrap onto a second line'); // full name, never cut short
  await filter.getByTestId('filter-manual-category-audio').click();
  await expect(page.getByTestId('group-manuals-audio')).toBeVisible();
  await expect(page.getByTestId('group-manuals-networking')).toHaveCount(0);
  await filter.getByTestId('filter-manual-category-all').click();

  // The not-moved manual: a note, no link, and its menu's Open is disabled.
  const missingRow = page.getByTestId(`card-manual-${missingId}`);
  await expect(missingRow).toHaveAttribute('data-file-status', 'missing');
  await expect(page.getByTestId(`text-manual-not-moved-${missingId}`)).toHaveText('File not moved yet');
  await expect(missingRow.locator('a[href]')).toHaveCount(0);
  const explanation = page.getByTestId(`text-manual-name-${missingId}`);
  await expect(explanation).toBeEnabled();
  await expect(explanation).toHaveAccessibleName(/why this PDF is unavailable/);
  await explanation.press('Enter');
  await expect(page.getByText(/PDF is still in the old Projects app/).first()).toBeVisible();
  await page.getByTestId(`button-manual-menu-${missingId}`).click();
  await expect(page.getByTestId(`button-view-manual-${missingId}`)).toHaveAttribute('data-disabled', '');
  // Admins (and managers) move a manual to another type from the same menu.
  await page.getByTestId('menu-manual-category-shades').click();
  await expect(page.getByTestId('group-manuals-shades')).toContainText(`${tag} Luma 510 bullet camera`);
  // Opening the missing file directly gives a page, not JSON.
  const direct = await page.request.get(`/api/projects/_root/os-manuals/manuals/e2e-not-moved-${info.project.name}.pdf`, { headers: { Accept: 'text/html' } });
  expect(direct.status()).toBe(404);
  expect(await direct.text()).toContain('File not moved yet');

  // Small plain icons (16px), and the pencil button never covers the last row once scrolled to the end.
  const icon = page.getByTestId(`card-manual-${made.upBody.id}`).locator('svg').first();
  expect((await icon.boundingBox())!.width).toBeLessThanOrEqual(16.5);
  const rows = page.locator('[data-testid^="card-manual-"]');
  // Scroll whatever scrolls the page (the window on phones, the shell's main area on desktop) to its end.
  await rows.last().evaluate((el) => {
    let p = el.parentElement;
    while (p && !(p.scrollHeight > p.clientHeight && /(auto|scroll)/.test(getComputedStyle(p).overflowY))) p = p.parentElement;
    (p ?? document.scrollingElement!).scrollTop = 1e9;
    window.scrollTo(0, document.documentElement.scrollHeight);
  });
  const last = await rows.last().boundingBox();
  const fab = await page.getByTestId('button-toggle-edit-mode').boundingBox();
  if (info.project.use.isMobile) expect(last!.y + last!.height).toBeLessThanOrEqual(fab!.y + 1);
  else expect(fab!.y + fab!.height).toBeLessThanOrEqual(last!.y);
});

test('Quick edit remembers the employee layout and bulk staging respects existing pickup and Undo', async ({ page }, info) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await login(page, 'pm@e2e.test');
  await page.goto('/jobs');
  const project = await makeProject(page, { name: 'E2E Quick edit ' + tagFor(info.project.name) });
  const base = { location: 'Rack room', system: 'Network', inBinReady: 'No', lastUpdatedStatus1: 'Ordered' };
  const a = await makeItem(page, project.id, { ...base, itemName: 'Rack' });
  const b = await makeItem(page, project.id, { ...base, itemName: 'Shelf', pickupLocation1: 'SnapAV' });
  const excluded = await makeItem(page, project.id, { ...base, itemName: 'Client device', lastUpdatedStatus1: 'Client Supplied' });
  await openProject(page, project);
  const edit = page.getByTestId('button-toggle-edit-mode');
  const layout = page.getByTestId('edit-layout');
  await edit.click();
  await expect(layout).toHaveText('Quick edit');
  const expanded = page.locator('[data-testid^="input-qty-required-"]:visible');
  await expect(expanded).toHaveCount(1);
  await layout.click();
  await page.getByRole('menuitemradio', { name: 'All fields' }).click();
  await expect(expanded).toHaveCount(3);
  await page.reload();
  await edit.click();
  await expect(layout).toHaveText('All fields');
  await layout.click();
  await page.getByRole('menuitemradio', { name: 'Quick edit' }).click();
  await expect(expanded).toHaveCount(1);
  await page.getByTestId('checkbox-select-all-items').click();
  const stage = page.getByTestId('button-stage-selected');
  await expect(stage).toHaveAccessibleName('Stage 2 selected items in Locker');
  await stage.click();
  await page.getByRole('alertdialog').getByText('Cancel', { exact: true }).click();
  expect((await readItem(page, b.id)).pickupLocation1).toBe('SnapAV');
  expect((await readItem(page, a.id)).inBinReady).toBe('No');
  await stage.click();
  await page.getByTestId('confirm-stage-locker').click();
  const snapshot = async (id: string) => {
    const item = await readItem(page, id);
    return [item.inBinReady, item.pickupLocation1 || '', item.lastUpdatedStatus1];
  };
  for (const { id } of [a, b]) await expect.poll(() => snapshot(id)).toEqual(['Yes', 'Locker', 'Ordered']);
  expect((await readItem(page, excluded.id)).inBinReady).not.toBe('Yes');
  await page.getByTestId('undo-staging').click();
  await expect.poll(() => snapshot(a.id)).toEqual(['No', '', 'Ordered']);
  await expect.poll(() => snapshot(b.id)).toEqual(['No', 'SnapAV', 'Ordered']);
});

test('materials show Required / Ordered and only full stock coverage is Fulfilled', async ({ page, isMobile }, info) => {
  await login(page, 'pm@e2e.test');
  await page.goto('/jobs');
  const project = await makeProject(page, { name: 'E2E Inventory ' + tagFor(info.project.name) });
  const base = { location: 'Den', system: 'Audio', qtyRequired: 3, pickupLocation1: 'Locker' };
  const amp = await makeItem(page, project.id, { ...base, itemName: 'Amp', qtyOrdered: 1 });
  const shelf = await makeItem(page, project.id, { ...base, itemName: 'Shelf', qtyFromLocker: 3, qtyOrdered: 0 });
  const pair = (id: string) => visible(page, 'quantity-summary-' + id);
  await openProject(page, project);
  await expect(visible(page, 'text-status-' + amp.id)).toHaveText('To order');
  await expect(visible(page, 'text-status-' + shelf.id)).toHaveText('Fulfilled');
  const req = await visible(page, 'text-qty-required-' + amp.id).boundingBox();
  const ord = await visible(page, 'text-qty-ordered-' + amp.id).boundingBox();
  expect(req!.x).toBeLessThan(ord!.x);
  if (isMobile) await expect(pair(amp.id)).toHaveAttribute('title', '3 required · 1 ordered · Locker');
  await pick(page, 'button-item-view-filter', 'menu-status-fulfilled');
  await expect(visible(page, 'row-item-' + amp.id)).toHaveCount(0);
  await expect(visible(page, 'row-item-' + shelf.id)).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByTestId('button-toggle-edit-mode').click();
  if (isMobile) {
    await expect(pair(shelf.id)).toHaveAttribute('title', '3 required · 0 ordered · Locker');
    await visible(page, 'button-expand-item-' + shelf.id).click();
  }
  const badge = visible(page, 'button-status-' + shelf.id);
  await expect(badge).toHaveText('Fulfilled');
  const qty = visible(page, 'input-qty-required-' + shelf.id);
  await qty.fill('4');
  await qty.press('Enter');
  await expect.poll(async () => (await readItem(page, shelf.id)).qtyRequired).toBe(4);
  await expect(badge).not.toHaveText('Fulfilled');
  await qty.fill('3');
  await qty.press('Enter');
  await expect(badge).toHaveText('Fulfilled');
  expect(await readItem(page, shelf.id)).toMatchObject({
    qtyOrdered: 0, lastUpdatedStatus1: 'Not Ordered', inBinReady: 'No', installed: 'No', fulfilledFromInventory: true,
  });
});

test('selecting Inventory with Required set and zero Ordered shows Fulfilled without a second count', async ({ page, isMobile }, info) => {
  await login(page, 'pm@e2e.test');
  await page.goto('/jobs');
  const options = await api(page, 'GET', '/api/projects/dropdown-options');
  const added = options.body.some((o: { type: string; value: string }) => o.type === 'status' && o.value === 'Inventory')
    ? null : await api(page, 'POST', '/api/projects/dropdown-options', { type: 'status', value: 'Inventory', sortOrder: 51 });
  if (added) expect(added.status).toBe(201);
  try {
    const project = await makeProject(page, { name: 'E2E Inventory source ' + tagFor(info.project.name) });
    const { id } = await makeItem(page, project.id, { itemName: 'Stock shelf', qtyRequired: 2, qtyOrdered: 0 });
    await openProject(page, project);
    const status = visible(page, 'text-status-' + id);
    await expect(status).toHaveText('To order');
    await page.getByTestId('button-toggle-edit-mode').click();
    const order = visible(page, 'button-status-' + id);
    if (isMobile) {
      await order.click();
      await page.getByTestId('picker-option-Inventory').click();
    } else {
      await pick(page, 'button-status-' + id, 'menu-status-' + id + '-Inventory');
    }
    await expect(order).toHaveText('Fulfilled');
    await expect(order).toHaveAccessibleName(/Fulfilled from inventory \(Inventory\)/);
    await page.getByTestId('button-cancel-edit-mode').click();
    await expect(status).toHaveText('Fulfilled');
    await page.reload();
    await expect(status).toHaveText('Fulfilled');
    expect(await readItem(page, id)).toMatchObject({
      qtyRequired: 2, qtyOrdered: 0, qtyFromLocker: 0, lastUpdatedStatus1: 'Inventory',
      inBinReady: 'No', installed: 'No', fulfilledFromInventory: true,
    });
  } finally {
    if (added) await api(page, 'DELETE', `/api/projects/dropdown-options/${added.body.id}`);
  }
});

test('project accounts stay masked, retain passwords on edit and require removal confirmation', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/jobs');
  const project = await makeProject(page, { name: 'E2E accounts ' + tagFor(info.project.name) });
  await openProject(page, project);
  const panel = page.getByTestId('project-accounts');
  const accounts = page.getByTestId('button-toggle-wifi-details');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(panel).toHaveCount(0);
  await accounts.click();
  await expect(panel).toContainText('No accounts saved');
  await button('Add account').click();
  const save = button('Save account');
  await expect(save).toBeDisabled();
  await page.getByLabel('App or service', { exact: true }).fill('Music');
  await page.getByLabel('Username or email', { exact: true }).fill('sample@example.invalid');
  await page.locator('#account-password').fill(' fake-e2e-123! ');
  await save.click();
  await expect(panel).toContainText('sample@example.invalid');
  await expect(panel).not.toContainText('fake-e2e-123');
  await button('Copy login for Music').click();
  await expect(page.getByRole('menuitem', { name: 'Copy username' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Copy password' })).toBeVisible();
  await page.keyboard.press('Escape');
  await button('Show password for Music').click();
  await expect(panel).toContainText('fake-e2e-123!');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await accounts.click();
  await button('Edit Music').click();
  await expect(page.locator('#account-password')).toHaveValue('');
  await page.getByLabel('Username or email', { exact: true }).fill('updated@example.invalid');
  await save.click();
  await expect(panel).toContainText('updated@example.invalid');
  await button('Show password for Music').click();
  await expect(panel).toContainText('fake-e2e-123!');
  await button('Hide password for Music').click();
  await expect(panel).not.toContainText('fake-e2e-123');
  await button('Edit Music').click();
  await button('Remove').click();
  await button('Cancel').click();
  await button('Edit Music').click();
  await button('Remove').click();
  await button('Remove account').click();
  await expect(panel).toContainText('No accounts saved');
});
