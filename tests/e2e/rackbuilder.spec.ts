// Rack Builder in the browser (docs/features/rack-builder.md): the editor, saving into projects, proposal
// import, PDF export, the library and role access, on desktop and phone. Nothing here reaches an outside host
// (no D-Tools or OpenAI keys on the e2e server).
import { expect, test, type Page } from '@playwright/test';
import { PASSWORD } from './users';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

const API = '/api/rackbuilder';
const tag = () => `${test.info().project.name}-${Date.now().toString(36)}`;

/** A verified, rack-mountable library device made through the admin API (RCK-066). */
async function device(page: Page, fields: Record<string, unknown>) {
  const res = await page.request.post(`${API}/devices`, {
    data: { category: 'control', ru: 1, width: 'full', depthIn: 12, weightLb: 5, watts: 20, rackMountable: true, verified: true, ...fields },
  });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as { id: string; manufacturer: string; model: string };
}

async function openLibrary(page: Page) {
  if (await page.getByTestId('bar-mobile-editor').isVisible()) await page.getByTestId('button-mobile-library').click();
}

test('editor: place from the library, browser draft survives reload, undo, save to a new project, save v2, history', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const t = tag();
  const ctrl = await device(page, { manufacturer: 'E2E', model: `CTRL-${t}`, ru: 2 });
  await page.getByTestId('card-module-rackbuilder').click();
  await expect(page).toHaveURL(/\/rack-builder\/editor$/);
  await expect(page.getByTestId('text-rack-name')).toHaveText('Untitled rack');

  // RCK-018 tap-to-place: arm the library item, then tap a U position.
  await openLibrary(page);
  await page.getByTestId('input-library-search').fill(`CTRL-${t}`);
  await page.getByTestId(`library-item-${ctrl.id}`).click();
  await expect(page.getByTestId('banner-armed')).toBeVisible();
  await page.getByTestId('slot-u3').click();
  const placed = page.getByTestId('rack-mount').locator('[data-testid^="device-"]');
  await expect(placed).toHaveCount(1);
  await expect(page.getByTestId('banner-armed')).toHaveCount(0);

  // RCK-031: the server check runs and shows its totals.
  await expect(page.getByTestId('panel-validation')).toBeVisible();

  // RCK-010: the draft is in this browser and survives a reload.
  await page.reload();
  await expect(page.getByTestId('rack-mount').locator('[data-testid^="device-"]')).toHaveCount(1);

  // RCK-020/024: delete then undo.
  await page.getByTestId('rack-mount').locator('[data-testid^="device-"]').first().click();
  await page.getByTestId('button-delete').click();
  await expect(page.getByTestId('rack-mount').locator('[data-testid^="device-"]')).toHaveCount(0);
  await page.getByTestId('button-undo').click();
  await expect(page.getByTestId('rack-mount').locator('[data-testid^="device-"]')).toHaveCount(1);

  // RCK-033: file the draft into a new project.
  await page.getByTestId('button-save-to-project').click();
  await page.getByTestId('tab-save-new').click();
  await page.getByTestId('input-new-project-name').fill(`Smith ${t}`);
  await page.getByTestId('input-new-project-client').fill('Smith');
  await page.getByTestId('input-new-project-address').fill('12 Oak Street');
  await page.getByTestId('button-save-project-confirm').click();
  await expect(page).toHaveURL(/\/rack-builder\/projects\/[0-9a-f-]+\/racks\/[0-9a-f-]+$/);
  await expect(page.getByTestId('status-server-save')).toHaveText(/Saved v1|Unsaved/, { useInnerText: false });

  // RCK-019/056: move the device up one U with the keyboard and save version 2.
  await page.getByTestId('rack-mount').locator('[data-testid^="device-"]').first().click();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByTestId('button-save-server')).toBeEnabled();
  await page.getByTestId('button-save-server').click();
  await expect(page.getByTestId('status-server-save')).toContainText('Saved v2', { useInnerText: false });

  // RCK-061: version history lists both versions.
  await page.getByTestId('button-history').click();
  await expect(page.getByTestId('row-version-2')).toBeVisible();
  await expect(page.getByTestId('row-version-1')).toBeVisible();
});

test('RCK-011: an unreadable browser draft opens a blank rack and keeps a copy', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await page.evaluate(() => localStorage.setItem('protech.rackbuilder.draft.v1', JSON.stringify({ hello: 'world' })));
  await page.goto('/rack-builder/editor');
  await expect(page.getByText('Draft not restored').first()).toBeVisible();
  await expect(page.getByTestId('text-rack-name')).toHaveText('Untitled rack');
  expect(await page.evaluate(() => localStorage.getItem('protech.rackbuilder.draft.v1.unreadable'))).toBe('{"hello":"world"}');
});

test('proposal import (CSV) → review → preview → saved rack, then client PDF export', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const t = tag();
  await device(page, { manufacturer: 'Acme', model: `AMP-${t}`, category: 'amplification', ru: 2, weightLb: 30 });
  await device(page, { manufacturer: 'Acme', model: `SW-${t}`, category: 'networking', ru: 1 });
  const project = await (await page.request.post(`${API}/projects`, { data: { name: `Import ${t}`, clientName: 'Jones', jobAddress: '4 Beach Ave' } })).json();

  await page.goto(`/rack-builder/import?project=${project.id}`);
  await page.getByTestId('input-proposal-file').setInputFiles({
    name: 'proposal.csv', mimeType: 'text/csv',
    buffer: Buffer.from(`Manufacturer,Model,Quantity,Room,Price\nAcme,AMP-${t},2,Rack,100\nAcme,SW-${t},1,Rack,50\n`),
  });
  await expect(page.getByTestId('text-file-name')).toHaveText('proposal.csv');
  await page.getByTestId('button-read-proposal').click();
  await expect(page).toHaveURL(/\/rack-builder\/imports\/[0-9a-f-]+$/, { timeout: 15_000 });
  await expect(page.getByText('2 matched to the library')).toBeVisible();

  await page.getByTestId('checkbox-confirm-rows').check();
  await page.getByTestId('button-generate-layout').click();
  await expect(page.getByTestId('button-commit-rack')).toBeVisible();
  await page.getByTestId('button-commit-rack').click();
  await expect(page.getByTestId('link-open-created-rack')).toBeVisible();

  // RCK-054/094: the project shows the rack and its import.
  await page.goto(`/rack-builder/projects/${project.id}`);
  await expect(page.getByTestId('list-racks').locator('[data-testid^="card-rack-"]')).toHaveCount(1);
  await expect(page.getByTestId('grid-totals')).toBeVisible();

  // RCK-106: download the client PDF.
  await page.getByTestId('button-export-pdf').click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/-client-racks\.pdf$/);
});

test('library: admin adds a device with prices; team sees no prices; requests', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const t = tag();
  await page.goto('/rack-builder/library');
  await page.getByTestId('button-add-device').click();
  await page.getByTestId('input-device-manufacturer').fill('Furman');
  await page.getByTestId('input-device-model').fill(`PL-${t}`);
  await page.getByTestId('input-device-category').fill('power');
  await page.getByTestId('input-device-ru').fill('1');
  await page.getByTestId('input-device-msrp').fill('299');
  await page.getByTestId('button-device-save').click();
  await page.getByTestId('input-search-devices').fill(`PL-${t}`);
  await expect(page.getByText(`PL-${t}`).first()).toBeVisible();
  await expect(page.getByText('$299').first()).toBeVisible();

  // RCK-065: the same device for a team member (PM = Rack Builder edit) has no prices.
  await page.context().clearCookies();
  await login(page, 'pm@e2e.test');
  const team = await (await page.request.get(`${API}/devices?q=PL-${t}`)).json();
  expect(team[0].msrp).toBeUndefined();
  // RCK-070: a team member requests a missing device.
  await page.goto('/rack-builder/requests');
  await page.getByTestId('button-new-request').click();
  await page.getByTestId('input-request-name').fill(`Missing ${t}`);
  await page.getByTestId('input-request-ru').fill('2');
  await page.getByTestId('button-request-submit').click();
  await expect(page.getByText(`Missing ${t}`)).toBeVisible();
});

test('role access: technician looks only, virtual assistant has no Rack Builder', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  await page.getByTestId('card-module-rackbuilder').click();
  await expect(page).toHaveURL(/\/rack-builder\/editor$/);
  await page.goto('/rack-builder/projects');
  await expect(page.getByRole('heading', { name: 'Saved jobs and their racks' })).toBeVisible();
  await expect(page.getByTestId('button-new-project')).toHaveCount(0);
  expect((await page.request.post(`${API}/projects`, { data: { name: 'x', clientName: 'x', jobAddress: 'x' } })).status()).toBe(403);
  // Alerts are admin only (RCK-063).
  await page.goto('/rack-builder/alerts');
  await expect(page.getByText('This area is limited to ProTech admins.')).toBeVisible();

  await page.context().clearCookies();
  await login(page, 'va@e2e.test');
  await expect(page.getByTestId('card-module-rackbuilder')).toHaveCount(0);
  expect((await page.request.get(`${API}/me`)).status()).toBe(403);
});

test('editor: drag from the library with a landing preview, zoom, select all and duplicate (desktop)', async ({ page }) => {
  test.skip(test.info().project.name === 'phone', 'mouse drag is a desktop workflow; phones use tap-to-place');
  await login(page, 'admin@e2e.test');
  const t = tag();
  const sw = await device(page, { manufacturer: 'E2E', model: `DRAG-${t}`, ru: 1 });
  await page.evaluate(() => localStorage.removeItem('protech.rackbuilder.draft.v1'));
  await page.goto('/rack-builder/editor');
  await page.getByTestId('input-library-search').fill(`DRAG-${t}`);
  const item = page.getByTestId(`library-item-${sw.id}`);
  const target = page.getByTestId('slot-u12');
  const from = (await item.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y + from.height / 2, { steps: 4 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  // RCK-015: the landing preview shows while dragging.
  await expect(page.getByTestId('landing-preview')).toBeVisible();
  await page.mouse.up();
  const placed = page.getByTestId('rack-mount').locator('[data-testid^="device-"]');
  await expect(placed).toHaveCount(1);

  // RCK-025: zoom buttons step by 10%.
  const before = await page.getByTestId('button-zoom-reset').innerText();
  await page.getByTestId('button-zoom-in').click();
  await expect(page.getByTestId('button-zoom-reset')).not.toHaveText(before);

  // RCK-023/021: Ctrl+A then Ctrl+D duplicates into the nearest free U.
  await placed.first().click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+d');
  await expect(placed).toHaveCount(2);
  await page.keyboard.press('Escape');
});

test('saved rack: a save on top of someone else’s version shows the conflict choices (desktop)', async ({ page }) => {
  test.skip(test.info().project.name === 'phone', 'same flow as desktop');
  await login(page, 'admin@e2e.test');
  const t = tag();
  const d = await device(page, { manufacturer: 'E2E', model: `CONF-${t}`, ru: 1 });
  const project = await (await page.request.post(`${API}/projects`, { data: { name: `Conflict ${t}`, clientName: 'C', jobAddress: 'A' } })).json();
  const doc = { version: 1, rack: { id: 'r1', name: 'Main', heightU: 12, type: 'floor', depthIn: 24 }, devices: [{ id: 'p1', modelId: d.id, name: 'Box', uBottom: 1 }] };
  const rack = await (await page.request.post(`${API}/projects/${project.id}/racks`, { data: { expectedVersion: 0, doc, unverifiedDraft: false } })).json();
  await page.goto(`/rack-builder/projects/${project.id}/racks/${rack.id}`);
  await expect(page.getByTestId('status-server-save')).toContainText('Saved v1', { useInnerText: false });
  // Someone else saves v2 meanwhile.
  expect((await page.request.put(`${API}/racks/${rack.id}`, { data: { expectedVersion: 1, doc: { ...doc, devices: [{ ...doc.devices[0], uBottom: 5 }] }, unverifiedDraft: false } })).status()).toBe(200);
  await page.getByTestId('rack-mount').locator('[data-testid^="device-"]').first().click();
  await page.keyboard.press('ArrowUp');
  await page.getByTestId('button-save-server').click();
  await expect(page.getByTestId('banner-conflict')).toBeVisible();
  await expect(page.getByTestId('banner-conflict')).toContainText('v2 was saved by someone else');
  await expect(page.getByTestId('button-conflict-overwrite')).toBeEnabled();
});

test('standards: an admin changes the team rules', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/rack-builder/standards');
  const rev = page.getByTestId('text-standards-revision');
  await expect(rev).toContainText('rev ');
  const before = await rev.innerText();
  await page.getByTestId('input-vent-gap').fill(String(2 + (Date.now() % 5)));
  await page.getByTestId('button-save-standards').click();
  await expect(rev).not.toHaveText(before);
});
