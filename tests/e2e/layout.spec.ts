import { revealCrmControl } from './crm-sections';
// Layout in the browser (D-49; docs/features/layout.md), desktop and phone: a project manager starts a plan for a
// job, uploads a plan PDF (every page becomes a floor), places devices, draws a room and a cable run, sets the scale,
// and exports the PDF; everything is still there after a reload. Technicians open plans read-only; a save that
// meets someone else's newer save shows the conflict bar instead of overwriting. Synthetic PDFs only.
import pg from 'pg';
import { PDFDocument, degrees, rgb } from 'pdf-lib';
import { expect, test, type Page } from '@playwright/test';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

const API = '/api/layout';
const tag = () => `${test.info().project.name}-${Date.now().toString(36)}`;
const phone = () => test.info().project.use.isMobile === true;

/** A job as the D-Tools import leaves it, at the Smith residence's address. */
async function job(t: string) {
  const c = new pg.Client({ connectionString: E2E_DB });
  await c.connect();
  try {
    const { rows: [cust] } = await c.query(`select id from core.customers where display_name = 'Smith Residence' limit 1`);
    const { rows: [prop] } = await c.query(`select id from core.properties where customer_id = $1 and label = 'Billing'`, [cust.id]);
    const { rows: [j] } = await c.query(
      `insert into core.projects (customer_id, property_id, name, number, status, dtools_id) values ($1, $2, $3, $4, 'active', $5) returning id`,
      [cust.id, prop.id, `Whole house ${t}`, `E2E-L-${t}`, `e2e-lay-${t}`]);
    return { id: j.id as string, name: `Whole house ${t}` };
  } finally {
    await c.end();
  }
}

/** Two 36"×24" sheets (the second stored rotated, as scans often are) with a few walls drawn on them. */
async function planPdf() {
  const pdf = await PDFDocument.create();
  for (const rotate of [0, 90]) {
    const page = rotate ? pdf.addPage([1728, 2592]) : pdf.addPage([2592, 1728]);
    page.drawRectangle({ x: 200, y: 200, width: page.getWidth() - 400, height: page.getHeight() - 400, borderWidth: 6 });
    page.drawLine({ start: { x: 1200, y: 200 }, end: { x: 1200, y: 1500 }, thickness: 4 });
    page.drawText(rotate ? 'SECOND FLOOR PLAN' : 'FIRST FLOOR PLAN', { x: 260, y: 260, size: 48 });
    if (rotate) page.setRotation(degrees(rotate));
  }
  return Buffer.from(await pdf.save());
}

async function saved(page: Page) {
  await expect(page.getByTestId('text-save-state').first()).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
}

/** A point on the plan canvas, as a fraction of its box. */
async function at(page: Page, fx: number, fy: number) {
  const box = (await page.getByTestId('plan-canvas').boundingBox())!;
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
}
async function tapPlan(page: Page, fx: number, fy: number) {
  const p = await at(page, fx, fy);
  if (phone()) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
}

async function checkToolCaptions(page: Page, count: number) {
  const tools = page.getByTestId('phone-toolbar').locator('button');
  await expect(tools).toHaveCount(count);
  const metrics = await tools.evaluateAll(buttons => buttons.map(button => {
    const style = getComputedStyle(button);
    const icon = button.querySelector('svg')!.getBoundingClientRect();
    return {
      font: style.fontFamily, weight: style.fontWeight, spacing: style.letterSpacing,
      size: style.fontSize, leading: style.lineHeight,
      width: icon.width, height: icon.height, top: icon.top - button.getBoundingClientRect().top,
    };
  }));
  expect(metrics[0]).toMatchObject({ size: '12px', leading: '12px', width: 20, height: 20 });
  for (const metric of metrics.slice(1)) expect(metric).toEqual(metrics[0]);
}

async function checkPhoneTools(page: Page) {
  const original = page.viewportSize()!;
  for (const size of [{ width: 320, height: 568 }, { width: 568, height: 320 }, { width: 844, height: 390 }, original]) {
    await page.setViewportSize(size);
    await expect(page.locator('[data-shell-bar]')).toHaveCount(0);
    await expect(page.getByTestId('link-editor-back')).toBeInViewport({ ratio: 1 });
    const toolbar = page.getByTestId('phone-toolbar');
    await expect(toolbar).toBeInViewport({ ratio: 1 });
    await checkToolCaptions(page, 6);
    const canvas = (await page.getByTestId('plan-canvas').boundingBox())!;
    expect(canvas.y + canvas.height).toBeLessThanOrEqual((await toolbar.boundingBox())!.y);
    for (const button of await toolbar.locator('button').all()) {
      const box = (await button.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
  }
}

async function newPlanFor(page: Page, j: { id: string; name: string }) {
  await page.goto(`/layout/jobs/${j.id}`);
  await expect(page.getByTestId('text-page-title')).toHaveText(j.name);
  await page.getByTestId('button-job-new-plan').click();
  await expect(page.getByTestId('layout-editor')).toBeVisible();
  await expect(page).toHaveURL(/\/layout\/plans\/[0-9a-f-]{36}$/);
  return page.url().split('/').pop()!;
}

const deviceChoices = [
  ['wall_sub', 'In-Wall Subwoofer', 'SW', 'SUB'],
  ['wireless_sub', 'Wireless Subwoofer', 'WS', 'WSUB'],
  ['soundbar', 'Soundbar', 'SB', 'BAR'],
  ['wireless_soundbar', 'Wireless Soundbar', 'WSB', 'WBAR'],
  ['smoke_co', 'Standard Smoke/CO Detector', 'SD', 'SMCO'],
  ['smoke_co_monitored', 'Alarm-Monitored Smoke/CO Detector', 'MD', 'MSMCO'],
] as const;

test('the icon key distinguishes audio and detector variants by symbol and wire code', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await page.goto('/layout/icons');
  for (const [type, name, code, wire] of deviceChoices) {
    const row = page.getByTestId('icon-' + type);
    await expect(row).toContainText(name);
    await expect(row).toContainText('Icon ' + code + ' · Wire ' + wire);
  }
});

test('a project manager starts a plan, uploads a PDF, places and edits devices, and it all stays after a reload', async ({ page }) => {
  const t = tag();
  const j = await job(t);
  await login(page, 'pm@e2e.test');
  // The module is in the navigation (Design tools) and on the job.
  await page.goto(`/projects/${j.id}`);
  await revealCrmControl(page, 'link-design-layout');
  await page.getByTestId('link-design-layout').click();
  await expect(page).toHaveURL(new RegExp(`/layout/jobs/${j.id}$`));
  const planId = await newPlanFor(page, j);

  // Upload: two pages → two floors (LAY-02), the rotated one shown upright (LAY-04).
  await page.getByTestId('input-plan-pdf-empty').setInputFiles({ name: 'Residence_Labeled_Floor.pdf', mimeType: 'application/pdf', buffer: await planPdf() });
  await expect(page.getByTestId('plan-canvas')).toBeVisible({ timeout: 20_000 });
  await saved(page);
  const view = await (await page.request.get(`${API}/plans/${planId}`)).json();
  expect(view.doc.floors.map((f: { name: string }) => f.name)).toEqual(['First Floor', 'Second Floor']);
  expect(view.doc.floors.map((f: { widthPt: number; heightPt: number; rotation: number }) => [f.widthPt, f.heightPt, f.rotation])).toEqual([[2592, 1728, 0], [2592, 1728, 90]]);
  expect(view.doc.address).toBe('12 Oak Street, Bryn Mawr, PA 19010');

  // Place two speakers and a TV (LAY-11).
  if (phone()) {
    await checkPhoneTools(page);
    await page.getByTestId('button-phone-add').tap();
  } else {
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 1100, height: size.height });
    await expect(page.getByTestId('button-layers')).toHaveAccessibleName('Layers');
    await page.setViewportSize(size);
  }
  // Search expands matches, but category toggles still work and do not change the unfiltered palette.
  const audio = page.getByTestId('device-palette').getByRole('button', { name: 'Audio', exact: true });
  const search = page.getByTestId('input-device-search');
  const speaker = page.getByTestId('palette-ceiling_speaker');
  await audio.click();
  await expect(audio).toHaveAttribute('aria-expanded', 'false');
  for (const [type, name] of deviceChoices) {
    await search.fill(name);
    const choice = page.getByTestId('palette-' + type);
    await expect(choice).toContainText(name);
    await expect(choice).toBeEnabled();
  }
  await search.fill('speaker');
  await expect(speaker).toBeVisible();
  await audio.press('Enter');
  await expect(speaker).toHaveCount(0);
  await search.fill('ceiling');
  await expect(speaker).toBeVisible();
  await search.fill('');
  await expect(speaker).toHaveCount(0);
  await audio.click();
  if (phone()) {
    await speaker.tap();
    await expect(page.getByTestId('bar-placing')).toContainText('In-Ceiling Speaker');
    await expect(page.getByTestId('sheet-add')).toHaveCount(0);
  } else {
    await speaker.click();
  }
  await tapPlan(page, 0.4, 0.45);
  await tapPlan(page, 0.55, 0.45);
  if (phone()) {
    await expect(page.getByTestId('card-selection')).toHaveCount(0);
    await expect(page.getByTestId('bar-placing')).toBeInViewport({ ratio: 1 });
    await page.getByTestId('bar-placing').getByRole('button', { name: 'Done' }).click();
    await page.getByTestId('button-phone-add').click();
    await page.getByTestId('palette-tv').click();
    await expect(page.getByTestId('sheet-add')).toHaveCount(0);
    await tapPlan(page, 0.5, 0.65);
    await page.getByTestId('bar-placing').getByRole('button', { name: 'Done' }).click();
  } else {
    await page.getByTestId('palette-tv').click();
    await tapPlan(page, 0.5, 0.65);
    await page.getByTestId('tool-select').click();
  }
  await expect(page.getByTestId('plan-device')).toHaveCount(3);
  // The legend counts what is placed (LAY-34).
  await expect(page.getByTestId('plan-legend')).toContainText('(2) IN-CEILING SPEAKER');
  await expect(page.getByTestId('plan-legend')).toContainText('(1) TV');

  const editNames = async () => {
    const wire = page.getByTestId('input-device-wire');
    const name = page.getByTestId('input-device-label');
    const initial = await wire.inputValue();
    await name.fill('TV-1');
    await expect(wire).toHaveValue(initial);
    await wire.fill('bad/code');
    await expect(wire).toHaveAttribute('aria-invalid', 'true');
    await wire.fill('den-tv');
    await wire.press('Enter');
    await expect(wire).toHaveValue('DEN-TV');
    await expect(name).toHaveValue('TV-1');
  };
  if (phone()) {
    // The selection card: rotate, then details for the label (LAY-13, LAY-18).
    await expect(page.getByTestId('card-selection')).toContainText('TV');
    await page.getByTestId('button-card-rotate').click();
    await page.getByTestId('button-card-details').click();
    await editNames();
    await page.keyboard.press('Escape');
  } else {
    // Select the TV, label it, rotate it, then box-select everything and make it bigger (LAY-13, LAY-14, LAY-16, LAY-18).
    await tapPlan(page, 0.5, 0.65);
    await expect(page.getByTestId('text-selected-device')).toHaveText('TV');
    await editNames();
    await page.getByTestId('button-rotate-right').click();
    const a = await at(page, 0.3, 0.35);
    const b = await at(page, 0.7, 0.75);
    await page.mouse.move(a.x, a.y);
    await page.keyboard.down('Shift');
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await expect(page.getByTestId('text-selected-device')).toHaveText('3 devices selected');
    await page.getByTestId('button-size-150').click();

    // A room (LAY-30) and a cable run with its length once the scale is set (LAY-33, LAY-06).
    await page.getByTestId('tool-room').click();
    for (const [x, y] of [[0.32, 0.38], [0.62, 0.38], [0.62, 0.52], [0.32, 0.52]] as const) await tapPlan(page, x, y);
    await page.getByTestId('button-draft-finish').click();
    await expect(page.getByTestId('inspector-room')).toBeVisible();
    await page.getByTestId('floors-panel').getByTestId('input-room-name').fill('Living room');
    const rooms = page.getByTestId('floors-panel');
    await expect(rooms.getByText('Not in a room', { exact: true })).toBeVisible();
    await expect(rooms.getByRole('button', { name: 'Not in a room', exact: true })).toHaveCount(0);
    await rooms.getByRole('button', { name: 'Collapse Living room' }).click();
    const expand = rooms.getByRole('button', { name: 'Expand Living room' });
    await expect(expand).toHaveAttribute('aria-expanded', 'false');
    await expand.press('Enter');
    await expect(rooms.getByRole('button', { name: 'Collapse Living room' })).toHaveAttribute('aria-expanded', 'true');
    await page.getByTestId('tool-calibrate').click();
    await tapPlan(page, 0.3, 0.8);
    await tapPlan(page, 0.6, 0.8);
    await page.getByTestId('input-scale-length').fill(`30'`);
    await page.getByTestId('button-set-scale').click();
    await page.getByTestId('tool-cable').click();
    await tapPlan(page, 0.3, 0.85);
    await tapPlan(page, 0.6, 0.85);
    // Enter on a focused draft command must not also invoke the canvas finish shortcut.
    await page.getByTestId('button-draft-undo').press('Enter');
    await expect(page.getByTestId('button-draft-finish')).toHaveCount(0);
    await expect(page.getByTestId('plan-cable')).toHaveCount(0);
    await tapPlan(page, 0.6, 0.85);
    await page.getByTestId('button-draft-finish').click();
    await expect(page.getByTestId('text-cable-length')).toContainText(`Length 30'`);
    await page.getByTestId('input-cable-label').fill('Cat6 to rack');
    const colors = page.getByTestId('inspector-cable').getByRole('radiogroup');
    await colors.getByRole('radio', { name: 'Sky blue' }).focus();
    const orange = colors.getByRole('radio', { name: 'Orange' });
    // The radio group moves focus on the next event loop turn while the key is down.
    await page.keyboard.down('ArrowRight');
    await expect(orange).toBeFocused();
    await page.keyboard.up('ArrowRight');
    await expect(orange).toBeChecked();
  }
  await saved(page);

  // Reload: everything is still there (LAY-43).
  await page.reload();
  await expect(page.getByTestId('plan-device')).toHaveCount(3);
  const after = await (await page.request.get(`${API}/plans/${planId}`)).json();
  const tv = after.doc.devices.find((d: { type: string }) => d.type === 'tv');
  expect(tv).toMatchObject({ label: 'TV-1', wireLabel: 'DEN-TV', rot: 90 });
  if (!phone()) {
    expect(tv.size).toBe(1.5);
    expect(after.doc.rooms.map((r: { name: string }) => r.name)).toEqual(['Living room']);
    expect(after.doc.cables[0].label).toBe('Cat6 to rack');
    expect(after.doc.cables[0].color).toBe('#f97316');
    expect(after.doc.floors[0].ptsPerFt).toBeGreaterThan(0);
  }

  // Export (LAY-40, LAY-41): the client version keeps each page's size.
  await page.getByTestId('button-export').click();
  const download = page.waitForEvent('download');
  await page.getByTestId('button-download-pdf').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('12 Oak Street, Bryn Mawr, PA 19010 - Design Plan.pdf');
  const pdf = await PDFDocument.load(await (await import('node:fs/promises')).readFile((await file.path())!));
  expect(pdf.getPageCount()).toBe(2);
  expect([pdf.getPage(0).getWidth(), pdf.getPage(0).getHeight()]).toEqual([2592, 1728]);

  // The plan is listed under its job on the Layout home.
  await page.goto('/layout');
  await expect(page.getByTestId(`group-job-${j.id}`)).toContainText('Design plan');
  await expect(page.getByTestId(`link-plan-${planId}`)).toContainText('2 floors · 3 devices');
});

test('tapping a floor on a phone selects it, and only Rename floor edits the name', async ({ page }) => {
  test.skip(!phone());
  const j = await job(tag());
  await login(page, 'pm@e2e.test');
  await newPlanFor(page, j);
  await page.getByTestId('input-plan-pdf-empty').setInputFiles({ name: 'Residence.pdf', mimeType: 'application/pdf', buffer: await planPdf() });
  const title = page.getByTestId('button-phone-floor');
  await expect(title).toContainText('First Floor');
  await title.tap();
  await expect(page.getByLabel('Floor name')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show Second Floor' }).tap();
  await expect(page.getByTestId('sheet-floors')).toBeHidden();
  await expect(title).toContainText('Second Floor');

  await page.getByTestId('button-phone-floors').tap();
  const rename = async () => {
    await page.getByTestId('button-floor-menu-1').tap();
    await page.getByRole('menuitem', { name: 'Rename floor' }).tap();
    await page.getByLabel('Floor name').fill('Guest Suite');
  };
  await rename();
  await page.getByRole('button', { name: 'Cancel' }).tap();
  await expect(title).toContainText('Second Floor');
  await rename();
  await page.getByTestId('button-save-floor-name').tap();
  await expect(title).toContainText('Guest Suite');
  await saved(page);
  await page.reload();
  await title.tap();
  await expect(page.getByRole('button', { name: 'Show Guest Suite' })).toBeVisible();
});

test('iPad keeps the canvas full width, with optional panels and swipe back', async ({ page, hasTouch, browserName }) => {
  test.skip(!hasTouch, 'The mouse layout keeps the desktop sidebar.');
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1024, height: 768 });
  const j = await job(tag());
  await login(page, 'pm@e2e.test');
  const byId = (id: string) => page.getByTestId(id);
  await expect(byId('sidebar')).toHaveCount(0);
  await byId('button-sidebar-toggle').tap();
  await expect(byId('apps-panel')).toHaveAttribute('data-state', 'open');
  await page.keyboard.press('Escape');
  await expect(byId('apps-panel')).toBeHidden();
  await page.goto(`/layout/jobs/${j.id}`);
  await byId('button-job-new-plan').tap();
  await byId('input-plan-pdf-empty').setInputFiles({ name: 'House.pdf', mimeType: 'application/pdf', buffer: await planPdf() });
  const canvas = byId('plan-canvas');
  await expect(canvas).toBeVisible();
  await saved(page);
  for (const size of [{ width: 768, height: 1024 }, { width: 1366, height: 1024 }, { width: 1194, height: 834 }]) {
    await page.setViewportSize(size);
    await expect(page.locator('[data-shell-header], [data-shell-bar]')).toHaveCount(0);
    await expect(byId('sidebar')).toHaveCount(0);
    await expect(byId('tablet-toolbar')).toBeInViewport({ ratio: 1 });
    await expect(byId('button-labels')).toBeInViewport({ ratio: 1 });
    await expect(byId('button-tablet-more')).toBeInViewport({ ratio: 1 });
    await expect.poll(async () => (await canvas.boundingBox())?.width).toBe(size.width);
  }
  const floors = byId('button-toggle-floors');
  await expect(byId('link-editor-back')).toHaveCount(0);
  await floors.tap();
  await page.getByRole('button', { name: 'Show Second Floor' }).tap();
  await expect(floors).toContainText('Second Floor');
  await expect(byId('floors-panel')).toBeHidden();
  const before = await canvas.boundingBox();
  await byId('button-toggle-details').tap();
  await expect(byId('input-plan-name')).toBeVisible();
  await byId('button-toggle-details').tap();
  await expect(byId('tablet-panel')).toBeHidden();
  await byId('button-tablet-add').tap();
  expect(await canvas.boundingBox()).toEqual(before);
  await byId('palette-ceiling_speaker').tap();
  await expect(byId('tablet-panel')).toBeHidden();
  await tapPlan(page, 0.45, 0.5);
  await expect(byId('plan-device')).toHaveCount(1);
  await byId('bar-placing').getByRole('button', { name: 'Done' }).tap();
  await saved(page);

  await byId('button-fullscreen').tap();
  await expect.poll(() => canvas.boundingBox()).toEqual({ x: 0, y: 0, ...page.viewportSize() });
  await expect(byId('tablet-toolbar')).toBeHidden();
  await byId('button-labels').tap();
  await byId('labels-full').tap();
  await expect(byId('labels-full')).toHaveCount(0);
  await byId('button-labels').tap();
  await byId('labels-wire').tap();
  await expect(byId('labels-wire')).toHaveCount(0);
  await byId('button-labels').tap();
  await byId('labels-off').tap();
  await expect(byId('labels-off')).toHaveCount(0);
  if (browserName === 'chromium') {
    const session = await page.context().newCDPSession(page);
    const planId = page.url().split('/').pop()!;
    // ResizeObserver fits the PDF to the new viewport after the toolbar disappears.
    await expect.poll(async () => {
      const paper = (await canvas.locator('image').first().boundingBox())!;
      return Math.round(paper.y + paper.height / 2);
    }).toBe(417);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 8, y: 390 }] });
    for (const x of [40, 90, 155, 230]) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: 390 }] });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(page).toHaveURL(new RegExp(`/layout/jobs/${j.id}$`));
    await expect(byId('apps-panel')).toBeHidden();
    await session.detach();
    await byId('link-plan-' + planId).tap();
    await expect(canvas).toBeVisible();
    await floors.tap();
    await page.getByRole('button', { name: 'Show Second Floor' }).tap();
    await expect(byId('plan-device')).toHaveCount(1);
  }
  if (await byId('button-show-tools').isVisible()) await byId('button-show-tools').tap();
  await byId('button-tablet-more').tap();
  await byId('link-editor-back').tap();
  await expect(page).toHaveURL(new RegExp(`/layout/jobs/${j.id}$`));
  await expect(page.locator('[data-shell-header]')).toBeVisible();
  await expect(byId('button-sidebar-toggle')).toHaveCount(1);
  await byId('button-sidebar-toggle').tap();
  await expect(byId('apps-panel')).toHaveAttribute('data-state', 'open');
  await byId('apps-panel').getByRole('link', { name: 'ProTech home' }).tap();
  await expect(page.locator('[data-shell-header]')).toBeVisible();
  await expect(byId('sidebar')).toHaveCount(0);
});

test('technicians open plans read-only; virtual assistants have no Layout', async ({ page, browser }) => {
  const t = tag();
  const j = await job(t);
  // The project manager makes the plan through the API (as the editor would).
  const pmCtx = await browser.newContext();
  const pm = await pmCtx.newPage();
  await login(pm, 'pm@e2e.test');
  const plan = await (await pm.request.post(`${API}/jobs/${j.id}/plans`, { data: { name: 'Tech view' } })).json();
  const bytes = await planPdf();
  const up = await (await pm.request.post(`${API}/plans/${plan.id}/files`, { data: { name: 'Plan.pdf', size: bytes.length, contentType: 'application/pdf', pageCount: 2 } })).json();
  const file = await (await pm.request.put(up.url, { data: bytes, headers: { 'Content-Type': 'application/octet-stream' } })).json();
  const doc = { ...plan.doc, floors: [{ id: 'f1', name: 'First floor', fileId: file.id, pageIndex: 0, widthPt: 2592, heightPt: 1728, rotation: 0, legend: { x: 1990, y: 38, scale: 1, visible: true } }],
    devices: [{ id: 'd1', floorId: 'f1', type: 'ap', x: 1296, y: 864, rot: 0, size: 1.5, label: 'AP - Gym', wireLabel: 'GYM-AP1', note: 'Above the hall closet' }] };
  expect((await pm.request.put(`${API}/plans/${plan.id}`, { data: { expectedVersion: plan.version, doc } })).status()).toBe(200);
  await pmCtx.close();

  await login(page, 'tech@e2e.test');
  await page.goto(`/layout/plans/${plan.id}`);
  await expect(page.getByTestId('plan-device')).toHaveCount(1);
  await expect(page.getByTestId('palette-tv')).toHaveCount(0);
  const labels = page.getByTestId('button-labels');
  await labels.click();
  await page.getByTestId('labels-full').click();
  await expect(page.getByTestId('labels-full')).toHaveCount(0);
  await expect(page.locator('[data-plan-label]')).toHaveText('AP - Gym');
  await labels.click();
  await page.getByTestId('labels-wire').click();
  await expect(page.getByTestId('labels-wire')).toHaveCount(0);
  await expect(page.locator('[data-plan-label]')).toHaveText('GYM-AP1');
  await labels.click();
  await page.getByTestId('labels-off').click();
  await expect(page.getByTestId('labels-off')).toHaveCount(0);
  await expect(page.locator('[data-plan-label]')).toHaveCount(0);
  if (phone()) {
    await expect(page.getByTestId('button-phone-add')).toHaveCount(0);
    await checkToolCaptions(page, 3);
    await tapPlan(page, 0.5, 0.5);
    await expect(page.getByTestId('card-selection')).toContainText('Wireless Access Point');
    await expect(page.getByTestId('card-selection')).toContainText('Above the hall closet');
  } else {
    await expect(page.getByTestId('bar-read-only')).toBeVisible();
    await expect(page.getByTestId('tool-room')).toHaveCount(0);
    await tapPlan(page, 0.5, 0.5);
    await expect(page.getByTestId('text-selected-device')).toHaveText('Wireless Access Point');
    await expect(page.getByTestId('inspector-device')).toContainText('Above the hall closet');
  }
  // The server refuses a technician's save whatever the screen shows.
  expect((await page.request.put(`${API}/plans/${plan.id}`, { data: { expectedVersion: 2, doc } })).status()).toBe(403);

  await page.context().clearCookies();
  await login(page, 'va@e2e.test');
  expect((await page.request.get(`${API}/home`)).status()).toBe(403);
  await page.goto('/layout');
  await expect(page.getByTestId('layout-editor')).toHaveCount(0);
  await expect(page.getByTestId('tab-layout-plans')).toHaveCount(0);
});

test('a save that meets a newer save shows the conflict bar; Keep mine saves on top', async ({ page }) => {
  const t = tag();
  const j = await job(t);
  await login(page, 'pm@e2e.test');
  const planId = await newPlanFor(page, j);
  await page.getByTestId('input-plan-pdf-empty').setInputFiles({ name: 'Plan.pdf', mimeType: 'application/pdf', buffer: await planPdf() });
  await expect(page.getByTestId('plan-canvas')).toBeVisible({ timeout: 20_000 });
  await saved(page);
  // Someone else saves meanwhile.
  const now = await (await page.request.get(`${API}/plans/${planId}`)).json();
  expect((await page.request.put(`${API}/plans/${planId}`, { data: { expectedVersion: now.version, doc: { ...now.doc, designer: 'Someone else' } } })).status()).toBe(200);
  if (phone()) {
    await page.getByTestId('button-phone-add').tap();
    await page.getByTestId('palette-doorbell').tap();
    await expect(page.getByTestId('sheet-add')).toHaveCount(0);
  } else {
    await page.getByTestId('palette-doorbell').click();
  }
  await tapPlan(page, 0.5, 0.5);
  const bar = page.getByTestId('bar-conflict');
  await expect(bar).toContainText('saved this plan since you opened it');
  if (phone()) await page.setViewportSize({ width: 320, height: 568 });
  const reload = page.getByTestId('button-conflict-reload');
  const keep = page.getByTestId('button-conflict-keep');
  await expect(reload).toBeInViewport({ ratio: 1 });
  await expect(keep).toBeInViewport({ ratio: 1 });
  // Keep both choices together. On a narrow phone the message needs its own line
  // so it cannot collapse to a column taller than the remaining plan.
  const message = (await bar.locator('span').first().boundingBox())!;
  const actions = (await reload.boundingBox())!;
  expect(actions.y).toBeCloseTo((await keep.boundingBox())!.y, 0);
  if (phone()) expect(actions.y).toBeGreaterThanOrEqual(message.y + message.height);
  else expect(actions.x).toBeGreaterThanOrEqual(message.x + message.width);
  expect((await bar.boundingBox())!.height).toBeLessThan((await page.getByTestId('plan-canvas').boundingBox())!.height);
  await keep.click();
  await saved(page);
  const after = await (await page.request.get(`${API}/plans/${planId}`)).json();
  expect(after.doc.devices.map((d: { type: string }) => d.type)).toEqual(['doorbell']);
});

test('import stores room boundaries on each sheet and regroups a device across a wall', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const main = pdf.addPage([800, 600]);
  for (const [x, label] of [[80, 'KITCHEN'], [400, 'OFFICE']] as const) {
    main.drawRectangle({ x, y: 100, width: 320, height: 400, borderColor: rgb(0, 0, 0), borderWidth: 4 });
    main.drawText(label, { x: x + 120, y: 300, size: 14 });
  }
  main.drawText('PANTRY', { x: 150, y: 40, size: 12 });
  const upper = pdf.addPage([600, 800]);
  upper.setRotation(degrees(90));
  upper.drawRectangle({ x: 100, y: 80, width: 330, height: 410, borderColor: rgb(0, 0, 0), borderWidth: 4 });
  upper.drawText('BEDROOM 2', { x: 150, y: 200, size: 14 });
  const j = await job(tag());
  await login(page, 'pm@e2e.test');
  const id = await newPlanFor(page, j);
  const t = (s: string) => page.getByTestId(s);
  await t('input-plan-pdf-empty').setInputFiles({ name: 'Home.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await expect(t('plan-room')).toHaveCount(2, { timeout: 15000 });
  await saved(page);
  const read = async () => (await (await page.request.get(`${API}/plans/${id}`)).json()).doc as import('../../shared/layout/types').PlanDoc;
  const doc = await read();
  expect(doc.rooms).toHaveLength(4);
  const upperRoom = doc.rooms.find(r => r.floorId === doc.floors[1].id)!;
  expect(upperRoom.name).toBe('Bedroom 2');
  expect(upperRoom.points.length).toBeGreaterThanOrEqual(4);
  expect(doc.rooms.find(r => r.name === 'Pantry')?.points).toEqual([]);
  await page.reload();
  await expect(t('plan-room')).toHaveCount(2);
  if (phone()) await t('button-phone-add').click();
  await t('palette-tv').click();
  if (phone()) await expect(t('sheet-add')).toBeHidden();
  const paper = t('plan-canvas').locator('image').first();
  const box = (await paper.boundingBox())!;
  const start = { x: box.x + box.width * 0.3, y: box.y + box.height * 0.6 };
  await page.mouse.click(start.x, start.y);
  if (phone()) await t('bar-placing').getByRole('button', { name: 'Done' }).click();
  else await t('tool-select').click();
  await expect(t('plan-device')).toHaveCount(1);
  await saved(page);
  const { roomOf } = await import('../../shared/layout/geometry');
  expect(roomOf((await read()).devices[0], doc.rooms)?.name).toBe('Kitchen');
  // The placement bar closes on phones and the viewport refits the sheet.
  const tv = (await t('plan-device').boundingBox())!;
  const current = (await paper.boundingBox())!;
  await page.mouse.move(tv.x + tv.width / 2, tv.y + tv.height / 2);
  await page.mouse.down();
  await page.mouse.move(current.x + current.width * 0.7, current.y + current.height * 0.6, { steps: 8 });
  await page.mouse.up();
  await saved(page);
  await expect.poll(async () => roomOf((await read()).devices[0], doc.rooms)?.name).toBe('Office');
  if (phone()) await t('button-phone-floors').click();
  await expect(t('room-item').filter({ has: page.locator('input[value="Office"]') })).toContainText('TV');
  await expect(page.getByRole('button', { name: 'Outline Pantry' })).toBeVisible();
});
