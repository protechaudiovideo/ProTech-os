// Rack Builder in the browser (D-42, plan 5.10; docs/features/rack-builder.md), desktop and phone: job → new 24U rack →
// Add all from the job → Auto-arrange → Lock → Print in about 10 taps; tap-to-place, undo and remove; the device form;
// technicians look and print only. Jobs and their equipment lines are written straight to the e2e database (the e2e
// server has no D-Tools keys). Nothing reaches an outside host.
import pg from 'pg';
import { PDFParse } from 'pdf-parse';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

const API = '/api/rackbuilder';
const tag = () => `${test.info().project.name}-${Date.now().toString(36)}`;
const phone = () => test.info().project.use.isMobile === true;

test('the physical fit is separate from usable expansion space and the install lock', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  const t = tag();
  const controller = await device(page, { manufacturer: 'Studio', model: `Source-${t}` });
  const jobId = await jobWithLines(t, []);
  const created = await page.request.post(`${API}/jobs/${jobId}/racks`, {
    data: { name: 'Media room', heightU: 21, depthIn: 18, type: 'floor' },
  });
  const { id, doc, version } = await created.json();
  const devices = Array.from({ length: 17 }, (_, i) =>
    ({ id: String(i), name: 'Source', modelId: controller.id, uBottom: i + 5 }));
  const save = () => page.request.put(`${API}/racks/${id}`, { data: { doc: { ...doc, devices }, expectedVersion: version } });
  expect((await save()).ok()).toBe(true);
  await page.goto(`/rack-builder/racks/${id}`);
  if (phone()) {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '125%'; });
    const job = page.locator('p:has(a[href="/rack-builder/jobs/' + jobId + '"])');
    await expect(job).toBeVisible();
    expect(await job.evaluate(el => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight))).toBeLessThanOrEqual(4);
    await page.getByTestId('button-summary').click();
  }
  await expect(page.getByTestId('check-fits').filter({ visible: true })).toHaveAttribute('data-ok', 'true');
  const spare = page.getByTestId('total-free').filter({ visible: true });
  await expect(spare).toHaveText('1U short');
  await expect(page.getByTestId('button-lock')).toBeDisabled();
  devices.pop();
  expect((await save()).ok()).toBe(true);
  await page.reload();
  if (phone()) await page.getByTestId('button-summary').click();
  await expect(spare).toHaveText('5U free');
  await expect(page.getByTestId('button-lock')).toBeEnabled();
});

test('managers can increase the minimum reserve but cannot reduce it', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/rack-builder/devices');
  await page.getByTestId('button-rack-rules').click();
  await page.getByText('Rack size and weight').click();
  const percent = page.getByTestId('input-reserve-percent');
  const units = page.getByTestId('input-reserve-min');
  await expect(percent).toHaveAttribute('min', '20');
  await expect(units).toHaveAttribute('min', '2');
  await percent.fill('19');
  await page.getByText('Rack size and weight').click();
  await expect(percent).toBeHidden();
  await page.getByTestId('button-save-rules').click();
  await expect(percent).toBeVisible();
  await expect(percent).toBeFocused();
  await expect(percent).toHaveValue('19');
  await percent.fill('25');
  await units.fill('3');
  await page.getByText('Wire labels',{exact:true}).click();
  await page.getByLabel('Camera Cat6').selectOption('Green');
  await page.getByLabel('Access point Cat6').selectOption('Blue');
  await page.getByTestId('button-save-rules').click();
  await expect(percent).toBeHidden();
  const settings = await page.request.get(API + '/settings');
  expect(await settings.json()).toMatchObject({ reservePercent: 25, reserveMinU: 3, cameraCat6Color:'Green', accessPointCat6Color:'Blue' });
  await page.getByTestId('button-rack-rules').click();
  await page.getByText('Rack size and weight').click();
  await percent.fill('20');
  await units.fill('2');
  await page.getByText('Wire labels',{exact:true}).click();
  await expect(page.getByLabel('Camera Cat6')).toHaveValue('Green');
  await page.getByLabel('Camera Cat6').selectOption('');
  await page.getByLabel('Access point Cat6').selectOption('');
  await page.getByTestId('button-save-rules').click();
  await expect(units).toBeHidden();
});

async function device(page: Page, fields: Record<string, unknown>) {
  const res = await page.request.post(`${API}/devices`, { data: { category: 'source', ru: 1, depthIn: 12, watts: 20, weightLb: 5, ...fields } });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as { id: string; manufacturer: string; model: string };
}

/** A job (as the D-Tools import leaves it) with a Projects-module job holding its equipment lines. */
async function jobWithLines(t: string, lines: { name: string; brand: string; model: string; qty: number }[]) {
  const c = new pg.Client({ connectionString: E2E_DB });
  await c.connect();
  try {
    const { rows: [cust] } = await c.query(`select id from core.customers where display_name = 'Smith Residence' limit 1`);
    const { rows: [job] } = await c.query(
      `insert into core.projects (customer_id, name, number, status, dtools_id) values ($1, $2, $3, 'active', $4) returning id`,
      [cust.id, `Theater ${t}`, `E2E-${t}`, `e2e-rb-${t}`]);
    const { rows: [fj] } = await c.query(`insert into projects.projects (name, dtools_project_number) values ($1, $2) returning id`, [`Theater ${t}`, `E2E-${t}`]);
    for (const l of lines) {
      await c.query(`insert into projects.items (project_id, item_name, brand, model_part_sku, qty_required, item_type) values ($1, $2, $3, $4, $5, 'Equipment')`,
        [fj.id, l.name, l.brand, l.model, l.qty]);
    }
    return job.id as string;
  } finally {
    await c.end();
  }
}

async function pdfPages(bytes: Buffer) {
  const parser = new PDFParse({ data: bytes, isEvalSupported: false } as any);
  try { return { pages: (await parser.getInfo()).total, text: (await parser.getText()).text }; } finally { await parser.destroy(); }
}

test('job → new 24U rack → Add all → Auto-arrange → Lock → Print, in about 10 taps', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  const t = tag();
  const ups = await device(page, { manufacturer: 'WattBox', model: `WB-800-${t}`, category: 'power', ru: 2, weightLb: 35, outletCount: 12 });
  await device(page, { manufacturer: 'Episode', model: `AMP-${t}`, category: 'amplification', ru: 2, weightLb: 28, watts: 600 });
  await device(page, { manufacturer: 'Araknis', model: `SW-${t}`, category: 'networking', ru: 1, poeBudgetW: 150 });
  const jobId = await jobWithLines(t, [
    { name: 'Episode amp', brand: 'Episode', model: `AMP-${t}`, qty: 2 },
    { name: 'Switch', brand: 'Araknis', model: `SW-${t}`, qty: 1 },
    { name: 'WattBox', brand: 'WattBox', model: `WB-800-${t}`, qty: 1 },
    { name: 'Speaker wire', brand: 'Generic', model: '16/4', qty: 500 },
  ]);

  // Opened from the job (the job page links here).
  await page.goto(`/rack-builder/jobs/${jobId}`);
  await expect(page.getByTestId('text-page-title')).toHaveText(`Theater ${t}`);
  await expect(page.getByTestId('list-job-equipment').locator('li')).toHaveCount(3);
  let taps = 0;
  const tap = async (testId: string) => { taps++; await page.getByTestId(testId).click(); };
  await tap('button-job-new-rack');
  await expect(page.getByTestId('rack-type-floor')).toBeChecked();
  await expect(page.getByTestId('select-rack-units')).toHaveValue('24');
  await expect(page.getByTestId('rack-depth')).toHaveText('Fit reference · Strong SR-FS · 18.25″ rail to rail');
  await tap('button-create-rack');
  await expect(page).toHaveURL(/\/rack-builder\/racks\/[0-9a-f-]+$/);
  const rackId = page.url().split('/').pop()!;
  await expect(page.getByTestId('text-rack-name')).toHaveText('Rack 1');

  if (phone()) await tap('button-add-device');
  taps++;
  await page.getByTestId('button-add-all').filter({ visible: true }).click();
  const placed = page.getByTestId('rack-mount').locator('[data-testid^="device-"]');
  await expect(placed).toHaveCount(14);
  await tap(phone() ? 'button-auto-arrange' : 'button-auto-arrange-desktop');
  await tap('button-arrange-confirm');
  // The rear power group sits behind two vents on the front.
  const devices = page.getByTestId('rack-mount').locator('[data-testid^="device-"]');
  await expect(devices.filter({ hasText: 'SR-VENT-2U' })).toHaveCount(8);
  await expect(devices.filter({ hasText: `WB-800-${t}` })).toHaveCount(0);
  await expect(devices.filter({ hasText: `SW-${t}` })).toHaveAttribute('data-u', '24');
  await expect(page.getByTestId('text-save-state')).toHaveText('Saved');
  if (phone()) await page.getByTestId('button-summary').click();
  for (const c of ['fits', 'vent', 'heavy']) await expect(page.getByTestId(`check-${c}`).filter({ visible: true })).toHaveAttribute('data-ok', 'true');
  await expect(page.getByTestId('total-ru').filter({ visible: true })).toHaveText('11U of 24U');

  await tap('button-lock');
  await expect(page.getByTestId('badge-locked')).toContainText('Locked for install · Pat Manager');
  const popup = page.waitForEvent('popup');
  await tap(phone() ? 'button-print' : 'button-print-desktop');
  // Project managers have edit access, so only the unpriced copy is available.
  await expect(page.getByTestId('menu-print-office')).toHaveCount(0);
  await tap('menu-print-technician');
  await (await popup).close();
  expect(taps).toBeLessThanOrEqual(10);

  const pdf = await page.request.get(`${API}/racks/${rackId}/print.pdf`);
  expect(pdf.status()).toBe(200);
  const { pages, text } = await pdfPages(Buffer.from(await pdf.body()));
  expect(pages).toBeGreaterThanOrEqual(4);
  expect(text).not.toContain('Avery 5160');
  expect(text).toContain('Power wiring');
  await page.getByTestId('rack-rear').click();
  await page.getByTestId('rack-labels').click();
  await devices.filter({ hasText: `WB-800-${t}` }).click();
  await expect(page.getByTestId('wiring-panel')).toBeVisible();
  await expect(page.getByTestId('connection-12')).toBeVisible();
  await expect(page.getByTestId('edit-wiring-label')).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect(text).toContain('Locked for install by Pat Manager');
  expect(text).toContain(`Theater ${t}`);
  expect(text).not.toMatch(/\$/);

  // The rack is listed under its job on the Rack Builder home; the saved version is in the history.
  await page.goto('/rack-builder');
  await page.getByTestId('input-rack-search').fill(`E2E-${t}`);
  await expect(page.getByTestId(`group-job-${jobId}`)).toContainText('Rack 1');
  await expect(page.getByTestId(`link-rack-${rackId}`)).toContainText('Locked');
  void ups;
});

test('wall rack uses the Strong wall depth and an unset device height can be resolved while placing', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  const t = tag();
  const item = await device(page, { manufacturer: 'Example', model: `MODEL-${t}`, ru: null });
  const jobId = await jobWithLines(t, [{ name: 'Receiver', brand: item.manufacturer, model: item.model, qty: 2 }]);
  await page.goto(`/rack-builder/jobs/${jobId}`);
  await page.getByTestId('button-job-new-rack').click();
  await page.getByTestId('rack-type-wall').check();
  await page.getByTestId('select-rack-units').selectOption('10');
  await expect(page.getByTestId('rack-depth')).toHaveText('Fit reference · Strong SR-WMS · 14″ rail to rail');
  await page.getByTestId('button-create-rack').click();
  await expect(page.getByTestId('text-rack-name')).toBeVisible();
  const rackId = page.url().split('/').pop()!;
  const rack = await (await page.request.get(`${API}/racks/${rackId}`)).json();
  expect(rack.doc.rack).toMatchObject({ heightU: 10, type: 'wall', depthIn: 14 });

  if (phone()) await page.getByTestId('button-add-device').click();
  const project = page.getByRole('tab', { name: 'This project' });
  await expect(project).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('input-device-search')).toBeHidden();
  const line = page.getByTestId('list-from-job').filter({ visible: true }).getByRole('button');
  await expect(line).toContainText('Set height');
  await line.click();
  await expect(page.getByTestId('button-save-height')).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect((await (await page.request.get(`${API}/devices/${item.id}`)).json()).ru).toBeNull();

  await page.getByRole('tab', { name: 'All devices' }).click();
  await expect(line).toBeHidden();
  await page.getByTestId(`library-item-${item.id}`).filter({ visible: true }).click();
  await page.getByTestId('select-device-height').selectOption('2');
  await page.getByTestId('button-save-height').click();
  await expect(page.getByTestId('banner-armed')).toBeVisible();
  await page.getByTestId('slot-u5').click();
  await expect(page.getByTestId('text-save-state')).toHaveText('Saved');
  expect((await (await page.request.get(`${API}/devices/${item.id}`)).json()).ru).toBe(2);
  await page.getByTestId('slot-u1').click();
  if (phone()) await page.getByTestId('button-add-device').click();
  else await project.click();
  await expect(line).toContainText('1 of 2 placed');
  await expect(line).not.toContainText('Set height');
});

test('tap a device then a U; move, undo and remove; autosaved to the server', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  const t = tag();
  const ctrl = await device(page, { manufacturer: 'Control4', model: `CORE-${t}`, category: 'control', ru: 1 });
  const jobId = await jobWithLines(t, []);
  const created = await page.request.post(`${API}/jobs/${jobId}/racks`, { data: { name: 'Closet rack', heightU: 12, depthIn: 18, type: 'wall' } });
  const rack = (await created.json()) as { id: string };
  await page.goto(`/rack-builder/racks/${rack.id}`);
  if (phone()) await page.getByTestId('button-add-device').click();
  await page.getByTestId('input-device-search').filter({ visible: true }).fill(`CORE-${t}`);
  await page.getByTestId(`library-item-${ctrl.id}`).filter({ visible: true }).click();
  await expect(page.getByTestId('banner-armed')).toBeVisible();
  await page.getByTestId('slot-u5').click();
  const placed = page.getByTestId('rack-mount').locator('[data-testid^="device-"]');
  await expect(placed).toHaveCount(1);
  await expect(placed.first()).toHaveAttribute('data-u', '5');
  // A touch target taller than one slot would cover the neighboring device's logo.
  const row = (await page.getByTestId('slot-u5').locator('..').boundingBox())!;
  const unit = (await placed.first().boundingBox())!;
  expect(Math.abs(row.y - unit.y)).toBeLessThan(1);
  expect(Math.abs(row.height - unit.height)).toBeLessThan(1);
  await expect(page.getByTestId('text-save-state')).toHaveText('Saved');

  // Move it: Move, then tap another U.
  await page.getByTestId('button-move').filter({ visible: true }).click();
  await page.getByTestId('slot-u9').click();
  await expect(placed.first()).toHaveAttribute('data-u', '9');
  await page.getByTestId('button-undo').click();
  await expect(placed.first()).toHaveAttribute('data-u', '5');
  await expect(page.getByTestId('text-save-state')).toHaveText('Saved');

  // It is on the server (no browser draft): a reload shows it.
  await page.reload();
  await expect(placed).toHaveCount(1);
  await placed.first().click();
  await page.getByTestId('button-remove').filter({ visible: true }).click();
  await expect(placed).toHaveCount(0);
  await expect(page.getByTestId('text-save-state')).toHaveText('Saved');
  const view = await (await page.request.get(`${API}/racks/${rack.id}`)).json();
  expect(view.doc.devices).toEqual([]);
});

test('device list: 8-field form with a clear duplicate message; technicians look and print only', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  const t = tag();
  await page.goto('/rack-builder/devices');
  await page.getByTestId('button-add-device').click();
  await page.getByTestId('input-device-brand').fill('Triad');
  await page.getByTestId('input-device-model').fill(`PAMP-${t}`);
  const categories = page.getByRole('radiogroup', { name: 'Category' });
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('chip-category-source')).toBeFocused();
  for (const [key, value] of [
    ['End', 'accessories'], ['ArrowRight', 'power'], ['ArrowLeft', 'accessories'],
    ['Home', 'power'], ['ArrowUp', 'accessories'], ['ArrowDown', 'power'], ['ArrowRight', 'amplification'],
  ] as const) {
    await page.keyboard.press(key);
    const choice = page.getByTestId(`chip-category-${value}`);
    await expect(choice).toBeFocused();
    await expect(choice).toBeChecked();
    await expect(categories.locator('[tabindex="0"]')).toHaveCount(1);
  }
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('input-device-ru')).toBeFocused();
  await page.getByTestId('input-device-ru').fill('1');
  await page.getByTestId('input-device-depthIn').fill('14');
  await page.getByTestId('input-device-watts').fill('400');
  await page.getByTestId('input-device-weightLb').fill('18');
  await page.getByTestId('button-device-more').click();
  await page.getByTestId('input-device-networkPorts').fill('1');
  await page.getByTestId('button-save-device').click();
  await expect(page.getByText(`Triad PAMP-${t}`)).toBeVisible();
  // Keep the duplicate error and retry action together on short screens.
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 568 });
  await page.getByTestId('button-add-device').click();
  await page.getByTestId('input-device-brand').fill('Triad');
  await page.getByTestId('input-device-model').fill(`PAMP-${t}`);
  await page.getByTestId('button-save-device').click();
  await expect(page.getByTestId('text-device-error')).toHaveText('A device with this manufacturer and model is already in the library.');
  await expect(page.getByTestId('text-device-error')).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('button-save-device')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await page.setViewportSize(viewport);

  const jobId = await jobWithLines(t, []);
  const rack = (await (await page.request.post(`${API}/jobs/${jobId}/racks`, { data: { heightU: 6, depthIn: 16, type: 'wall' } })).json()) as { id: string };
  await page.context().clearCookies();
  await login(page, 'tech@e2e.test');
  await page.goto(`/rack-builder/racks/${rack.id}`);
  await expect(page.getByTestId('text-rack-name')).toHaveText('Rack 1');
  await expect(page.getByTestId('button-lock')).toHaveCount(0);
  await expect(page.getByTestId('button-undo')).toHaveCount(0);
  await expect(page.getByTestId('button-add-device')).toHaveCount(0);
  await page.getByTestId(phone() ? 'button-print' : 'button-print-desktop').click();
  await expect(page.getByTestId('menu-print-technician')).toBeVisible();
  await expect(page.getByTestId('menu-print-office')).toHaveCount(0);
  const popup = page.waitForEvent('popup');
  await page.getByTestId('menu-print-technician').click();
  await (await popup).close();
  expect((await page.request.get(`${API}/racks/${rack.id}/print.pdf`)).status()).toBe(200);
  expect((await page.request.get(`${API}/racks/${rack.id}/print.pdf?copy=office`)).status()).toBe(403);
});

test('WattBox and Araknis tap targets and wiring labels persist through a move, reload and reset', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  const job = await jobWithLines(tag(), []);
  const devices = await (await page.request.get(API + '/devices')).json() as { id: string; model: string }[];
  const rack = await (await page.request.post(API + '/jobs/' + job + '/racks', {
    data: { name: 'Media rack', heightU: 24, depthIn: 18, type: 'floor' },
  })).json();
  const items = ['AN-220-SW-R-16-POE', 'WB-800-IPVM-12', 'WB-800-IPVM-6', 'WB-100-RSW-8', 'Core Nano',
    'AN-220-SW-R-24-POE', 'USW-16-POE'];
  const doc = { ...rack.doc, devices: items.map((model, i) => ({
    id: model, modelId: devices.find(d => d.model === model)!.id, name: model, uBottom: 22 - 3 * i,
    ...(model.startsWith('WB-') ? { face: 'rear' } : {}),
  })) };
  const put = await page.request.put(API + '/racks/' + rack.id, { data: { expectedVersion: rack.version, doc } });
  expect(put.status()).toBe(200);
  await page.goto('/rack-builder/racks/' + rack.id);
  const wiring = page.getByTestId('rack-wiring');
  await wiring.click();
  const panel = page.getByLabel('Wiring device');
  const map = page.getByTestId('wattbox-map');
  const edit = page.getByTestId('edit-wiring-label');
  const input = page.getByTestId('wiring-label');
  const rename = async (label: string) => {
    await edit.click();
    await input.fill(label);
    await input.press('Enter');
    await expect(input).toBeHidden();
  };
  for (const [id, count] of [[items[2], 6], [items[3], 8], [items[1], 12]] as const) {
    await panel.selectOption(id);
    await expect(map.locator('button[data-testid^="socket-"]')).toHaveCount(count);
    await expect(map.locator('button[data-testid^="control-"]')).toHaveCount(count===8?0:3);
    await map.getByTestId('panel-power').click();
    await expect(page.getByTestId('power-connection')).toContainText(count===8?'AC power cord':'AC power input');
    await expect(edit).toHaveCount(0);
    if (count!==8) {
      await map.getByTestId('control-accessory-1').click();
      await expect(page.getByTestId('network-port-accessory-1')).toHaveAttribute('aria-pressed','true');
      await page.getByRole('button',{name:'Outlets',exact:true}).click();
    }
    for (const n of [count, 1]) {
      // Wait for the sliding sheet to settle before reading absolute coordinates.
      await page.getByTestId('socket-' + n).click({ trial: true });
      // Tap the picture at the socket itself, independent of button coordinates.
      const box = (await map.locator('[data-outlet="' + n + '"]').boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(page.getByTestId('connection-' + n)).toHaveAttribute('aria-pressed', 'true');
    }
  }
  const original = await page.getByTestId('socket-1').getAttribute('aria-label');
  await edit.click();
  await input.fill(' ');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByTestId('socket-1')).toHaveAttribute('aria-label', original!);
  await rename('Switch – Theater');
  await expect(page.getByTestId('connection-1')).toContainText('Switch – Theater');
  await page.getByRole('button', { name: 'Move', exact: true }).click();
  await page.getByLabel('Move to').selectOption('12');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByTestId('connection-12')).toContainText('Switch – Theater');
  const araknis = page.getByTestId('araknis-map');
  await panel.selectOption('USW-16-POE');
  await expect(araknis).toHaveCount(0);
  await page.getByTestId('socket-3').click();
  await expect(page.getByTestId('connection-3')).toHaveAttribute('aria-pressed', 'true');
  for (const count of [24, 16]) {
    await panel.selectOption('AN-220-SW-R-' + count + '-POE');
    await expect(araknis.locator('button[data-testid^="socket-"]')).toHaveCount(count + 2);
    await araknis.getByTestId('panel-power').click();
    await expect(page.getByTestId('power-connection')).toContainText('AC power input');
    await expect(edit).toHaveCount(0);
    for (const n of [count + 1, count + 2]) {
      await araknis.getByTestId('socket-' + n).click();
      await expect(page.getByTestId('connection-' + n)).toHaveAttribute('aria-pressed','true');
      await expect(page.getByTestId('connection-' + n)).toContainText('SFP ' + n);
      await expect(edit).toBeVisible();
    }
    await araknis.getByTestId('socket-' + count).click({ trial: true });
    // Use the artwork coordinates, not the hit targets, across both rows including the reserved uplink.
    for (let n = count; n >= 1; n--) {
      const box = (await araknis.locator('[data-port="' + n + '"]').boundingBox())!;
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      if (phone()) await page.touchscreen.tap(x, y);
      else await page.mouse.click(x, y);
      await expect(page.getByTestId('connection-' + n)).toHaveAttribute('aria-pressed', 'true');
      if (n === count) {
        await expect(page.getByTestId('connection-' + n)).toContainText('Reserved uplink');
        await expect(page.getByTestId('wiring-panel').getByRole('button', { name: 'Move', exact: true })).toHaveCount(0);
      }
    }
  }
  await rename('Processor – Theater');
  await page.reload();
  await wiring.click();
  await panel.selectOption(items[0]);
  await expect(page.getByTestId('connection-1')).toContainText('Processor – Theater');
  await panel.selectOption(items[1]);
  await page.getByTestId('socket-12').click();
  await expect(page.getByTestId('connection-12')).toContainText('Switch – Theater');
  await edit.click();
  await page.getByRole('button', { name: 'Reset label' }).click();
  await expect(page.getByTestId('socket-12')).toHaveAttribute('aria-label', original!.replace('Outlet 1,', 'Outlet 12,'));
});

test('a speaker assignment and an IR cable share the project schematic', async ({page})=>{
  await login(page,'pm@e2e.test');
  const job = await jobWithLines(tag(),[
    {brand:'Binary',name:'HDMI balun',model:'B-540-EXT-70-SLIM',qty:1},
    {brand:'Origin Acoustics',name:'Kitchen ceiling speaker',model:'D65',qty:2},
    {brand:'Origin Acoustics',name:'Dining ceiling speaker',model:'D65',qty:8},
  ]);
  const catalog = await (await page.request.get(API+'/devices')).json() as {model:string;id:string}[];
  const rack = await (await page.request.post(API+'/jobs/'+job+'/racks',{data:{
    name:'Main rack',heightU:18,depthIn:18,type:'floor',
  }})).json();
  const devices = ['CORE 3','Amp Multi'].map((model,index)=>({
    id:'rack-'+index,name:model,modelId:catalog.find(d=>d.model===model)!.id,uBottom:10-4*index,
  }));
  expect((await page.request.put(API+'/racks/'+rack.id,{data:{expectedVersion:rack.version,doc:{...rack.doc,devices}}})).ok()).toBe(true);
  await page.goto('/rack-builder/racks/'+rack.id);
  await page.getByTestId('rack-wiring').click();
  const dialog = page.getByRole('dialog');
  // Phone sheets stay bottom-aligned. Wider screens keep the full dialog centered.
  await expect.poll(() => dialog.evaluate(el=>{
    const box=el.getBoundingClientRect();
    return window.matchMedia('(min-width: 40rem)').matches ?
      Math.max(Math.abs(box.left+box.width/2-innerWidth/2),Math.abs(box.top+box.height/2-innerHeight/2)) :
      Math.abs(box.bottom-innerHeight);
  })).toBeLessThanOrEqual(1);
  async function select(name:string, pattern:RegExp){
    const control = dialog.getByLabel(name,{exact:true});
    const option = control.locator('option').filter({hasText:pattern}).first();
    await control.selectOption((await option.getAttribute('value'))!);
  }
  for (const [deviceName, button, destination, label] of [
    [/Amp Multi/,'speaker-out7',/Kitchen ceiling speaker/i,'Kitchen left'],
    [/CORE 3/,'core-ir-1',/Transmitter.*IR in/i,'Living room IR'],
  ] as const) {
    await select('Wiring device',deviceName);
    await dialog.getByTestId(button).click();
    await dialog.getByRole('button',{name:'Assign',exact:true}).click();
    const field = dialog.getByRole('combobox',{name:'Connect to'});
    const results = page.getByRole('listbox',{name:'Matching destinations'});
    await field.click();
    await expect(results).toBeVisible();
    if (button === 'speaker-out7') {
      const save = dialog.getByRole('button',{name:'Save',exact:true});
      await expect(results.getByRole('option')).toHaveCount(10);
      await field.fill('speaker kitchen');
      await expect(results.getByRole('option')).toHaveCount(2);
      await field.press('ArrowDown');
      await field.press('Enter');
      await expect(field).toHaveValue(destination);
      await expect(save).toBeEnabled();
      await field.fill('no-room-here');
      await expect(results).toContainText('No matching destinations');
      await expect(save).toBeDisabled();
      await field.press('Escape');
      await expect(results).toBeHidden();
      await expect(dialog).toBeVisible();
      await field.fill('Kitchen');
    }
    await results.getByRole('option',{name:destination}).first().click();
    await expect(field).toHaveValue(destination);
    if (button==='speaker-out7') await dialog.getByLabel('Speaker cable',{exact:true}).selectOption('14/4');
    await dialog.getByLabel('Cable label (optional)').fill(label);
    await dialog.getByRole('button',{name:'Save',exact:true}).click();
    await expect(dialog.getByRole('button',{name:'Change',exact:true})).toBeVisible();
  }
  await expect(dialog.getByTestId('terminal-serial-1')).toContainText('In use');
  await page.reload();
  await page.getByTestId('rack-wiring').click();
  await dialog.getByRole('button',{name:'Schematic',exact:true}).click();
  const map = dialog.getByTestId('schematic');
  await expect(map).toContainText('Living Room IR');
  await expect(map).toContainText('Kitchen Left');
  const review = map.getByTestId('wiring-review');
  await review.locator('summary').first().click();
  await review.getByRole('button',{name:/Plan cable from .*Binary/}).click();
  await expect(map.getByTestId('field-check')).toHaveCount(3);
  const field = map.getByTestId('field-check').filter({hasText:'Kitchen Left'});
  await field.locator('summary').click();
  await field.locator('select').selectOption('landed');
  await field.getByLabel('Installer note').fill('Check kitchen polarity');
  await field.getByRole('button',{name:'Save status'}).click();
  await expect(field.locator('summary')).toContainText('Landed');
  await page.reload();
  await page.getByTestId('rack-wiring').click();
  await dialog.getByRole('button',{name:'Schematic',exact:true}).click();
  await map.getByLabel('Find a device, room or cable').fill('polarity');
  await expect(map.getByTestId('field-check')).toHaveCount(1);
  await expect(field.locator('summary')).toContainText('Landed');
  await map.getByRole('button').filter({hasText:'Output 7'}).click();
  await expect(dialog.getByTestId('speaker-out7')).toHaveAttribute('aria-pressed','true');

  // The installer's label must not hide the cable type or make it unsearchable.
  await dialog.getByRole('button', { name: 'Schematic', exact: true }).click();
  const diagram = map.getByTestId('cable-diagram');
  const search = map.getByLabel('Find a device, room or cable');
  await expect(map.getByRole('tab',{name:'List',exact:true})).toHaveCount(0);
  await expect(map.getByRole('tab',{name:'Rack',exact:true})).toHaveAttribute('aria-selected','true');
  await search.fill('14/4 speaker cable');
  await expect(diagram.getByTestId('field-check')).toHaveCount(1);
  await expect(diagram).toContainText('14/4 Speaker Cable');
  await expect(field.locator('summary')).toContainText('Kitchen Left');
  await expect(field.locator('summary')).toContainText('Landed');
  await expect(diagram).not.toContainText('Living Room IR');
  // One source of assignments, two views. Preserve the rack query when returning.
  await map.getByRole('tab',{name:'Project Flow'}).click();
  const flow = map.getByTestId('project-flow');
  await expect(flow).toBeVisible();
  await flow.getByLabel('Wiring layer').selectOption('speaker');
  const find = flow.getByLabel('Find a device, room or cable');
  await find.fill('14/4 Kitchen');
  const cable = flow.locator('g[data-cable]');
  await expect(cable).toHaveCount(1);
  await expect(cable).toHaveAccessibleName(/14\/4 Speaker Cable/);
  await flow.getByRole('button',{name:'Zoom in'}).click();
  await flow.getByRole('button',{name:'Fit width'}).click();
  await cable.locator('text').first().click();
  const details=flow.getByTestId('trace-connection');
  await expect(details).toContainText('Kitchen Left');
  await expect(details).toContainText('Output 7');
  await expect(details).toContainText('Landed');
  await flow.getByRole('button',{name:'Back',exact:true}).click();
  await expect(find).toHaveValue('14/4 Kitchen');
  await cable.focus();
  await page.keyboard.press('Enter');
  await expect(details).toContainText('14/4 Speaker Cable');
  await details.getByRole('button').first().click();
  await expect(flow.getByTestId('flow-trace')).toContainText('Sonos Amp Multi');
  await flow.getByRole('button',{name:'Back',exact:true}).click();
  await find.fill('room that is not here');
  await expect(flow).toContainText('No matching connections.');
  await flow.getByRole('button',{name:'Clear filters'}).click();
  await expect(find).toHaveValue('');
  await map.getByRole('tab',{name:'Rack',exact:true}).click();
  await expect(search).toHaveValue('14/4 speaker cable');
  await search.fill('16/2');
  await expect(diagram).toContainText('No matching connections');
  await page.goto('/rack-builder/racks/'+rack.id+'?wiring=flow');
  await expect(flow).toBeVisible();
  for (const view of ['list','diagram']) {
    await page.goto('/rack-builder/racks/'+rack.id+'?wiring='+view);
    await expect(diagram).toBeVisible();
    await expect(diagram).toContainText('Kitchen Left');
  }
  await diagram.getByRole('button', { name: /Output 7/i }).click();
  await expect(dialog.getByTestId('speaker-out7')).toHaveAttribute('aria-pressed', 'true');
});

async function signalRack(page: Page) {
  await login(page, 'pm@e2e.test');
  const job = await jobWithLines(tag(), []);
  const catalog = await (await page.request.get(API + '/devices')).json() as { id: string; model: string }[];
  const rack = await (await page.request.post(API + '/jobs/' + job + '/racks', {
    data: { name: 'Media rack', heightU: 24, depthIn: 20, type: 'floor' },
  })).json();
  const devices = ['AN-620-SW-R-24-POE', 'CORE 3', 'Core Nano', 'Amp Multi', 'Amp', 'WB-800-IPVM-12'].map((model, i) => ({
    id: 'device-' + i, name: model, modelId: catalog.find(d => d.model === model)!.id, uBottom: 22 - 4 * i,
    ...(model.startsWith('WB-') ? { face:'rear' } : {}),
  }));
  const put = await page.request.put(API + '/racks/' + rack.id, {
    data: { expectedVersion: rack.version, doc: { ...rack.doc, devices } },
  });
  expect(put.status(), await put.text()).toBe(200);
  return rack;
}

test('rack views and wiring controls remain distinct with large text on a narrow phone', async ({ page }) => {
  const rack = await signalRack(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/rack-builder/racks/' + rack.id);
  await page.evaluate(() => { document.documentElement.style.fontSize = '125%'; });
  for (const id of ['rack-front', 'rack-rear']) {
    const side = page.getByTestId(id);
    await expect(side).toBeVisible();
    expect(await side.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  await page.getByTestId('rack-wiring').click();
  const tools = page.getByTestId('network-assignment');
  const move = tools.getByRole('button', { name: 'Move', exact: true });
  const disconnect = tools.getByRole('button', { name: 'Disconnect', exact: true });
  await expect(disconnect).toBeVisible();
  const a = (await move.boundingBox())!;
  const b = (await disconnect.boundingBox())!;
  expect(a.x + a.width <= b.x || a.y + a.height <= b.y).toBe(true);
  await move.click();
  await expect(page.getByLabel('Move to')).toBeVisible();
});

test('rear-panel jacks open the exact signal or network port and preserve both cable assignments for technicians', async ({ page }) => {
  const rack = await signalRack(page);
  const dialog = page.getByRole('dialog');
  const device = dialog.getByLabel('Wiring device');
  const signals = dialog.getByTestId('signal-panel');
  const network = dialog.getByTestId('network-editor');
  const assignment = network.getByTestId('network-assignment');
  const amp = /Sonos Amp$/;
  async function selectRack(model: RegExp) {
    const option = device.locator('optgroup[label="Rack"] option').filter({ hasText: model });
    await device.selectOption((await option.getAttribute('value'))!);
    await expect(signals).toBeVisible();
  }
  async function openAmp() {
    await page.goto('/rack-builder/racks/' + rack.id);
    await page.getByTestId('rack-wiring').click();
    await selectRack(amp);
  }
  // Measure the physical drawing independently of the overlaid button. A displaced
  // target, or a neighboring control intercepting a touch, should fail this test.
  async function tap(jack: Locator) {
    await jack.scrollIntoViewIfNeeded();
    const box = (await jack.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    if (phone()) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
  }
  const jack = (kind: string, index = 0) => signals.locator('svg [data-jack="' + kind + '"]').nth(index);
  async function signalJack(kind: string, id: string, index = 0) {
    await tap(jack(kind, index));
    await expect(signals.getByTestId('terminal-' + id)).toHaveAttribute('aria-pressed', 'true');
  }
  async function networkJack(drawing: Locator, id: string, label: string) {
    await tap(drawing);
    await expect(network.getByTestId('network-port-' + id)).toHaveAttribute('aria-pressed', 'true');
    await expect(assignment.getByText(label, { exact: true })).toBeVisible();
  }
  async function backToSignals(model: RegExp) {
    await dialog.getByRole('button', { name: 'Signal ports', exact: true }).click();
    await expect(signals).toBeVisible();
    await expect(device.locator('option:checked')).toHaveText(model);
  }
  async function connect(query: string, destination: RegExp) {
    await dialog.getByRole('combobox', { name: 'Connect to' }).fill(query);
    await page.getByRole('listbox', { name: 'Matching destinations' }).getByRole('option', { name: destination }).click();
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  }

  await openAmp();
  // Select Sub between the two RCA inputs so a dead second jack cannot pass.
  await signalJack('hdmi', 'arc');
  await signalJack('rca', 'line-in', 0);
  await signalJack('rca', 'sub', 2);
  await signalJack('rca', 'line-in', 1);
  await signals.getByRole('button', { name: 'Assign', exact: true }).click();
  const feed = /CORE 3.*Audio Out 1/i;
  await connect('Audio out 1', feed);
  await expect(signals.getByTestId('terminal-line-in')).toContainText(feed);
  await networkJack(jack('ethernet', 1), 'network-2', 'Ethernet 2');
  await tap(network.locator('svg [data-jack="rca"]').nth(2));
  await expect(signals.getByTestId('terminal-sub')).toHaveAttribute('aria-pressed','true');
  await networkJack(jack('ethernet', 0), 'network-1', 'Ethernet 1');
  await assignment.getByRole('button', { name: 'Change', exact: true }).click();
  const patch = /AN-620-SW-R-24-POE.*Port 12\b/;
  await connect('Port 12', patch);
  await expect(network.getByTestId('network-port-network-1')).toContainText(patch);
  await backToSignals(amp);

  await selectRack(/Amp Multi/);
  await signalJack('rca', 'line-in', 0);
  await signalJack('rca', 'sub', 2);
  await signalJack('rca', 'line-in', 1);
  await signalJack('usb-c', 'adapter');
  await networkJack(jack('ethernet'), 'network-1', 'Network');
  await backToSignals(/Amp Multi/);

  await selectRack(/CORE 3/);
  await expect(signals.getByTestId('terminal-analog-out-1')).toContainText('Line In L/R');
  await networkJack(jack('ethernet', 0), 'lan-1', 'ENET out');
  await backToSignals(/CORE 3/);
  await networkJack(jack('ethernet', 1), 'network-1', 'ENET / PoE+ in');
  await backToSignals(/CORE 3/);

  await selectRack(/Core Nano/);
  const lanB = signals.getByTestId('terminal-face').locator('svg text').filter({ hasText: /^LAN B$/ }).locator('..');
  await networkJack(lanB, 'network-2', 'LAN B');
  await backToSignals(/Core Nano/);
  await dialog.getByRole('button',{name:'Schematic',exact:true}).click();
  await dialog.getByLabel('Find a device, room or cable').fill('Power cord');
  await dialog.getByTestId('cable-diagram').getByRole('button',{name:/Sonos Amp Multi/}).click();
  await expect(signals.getByTestId('face-power-in')).toHaveAttribute('aria-pressed','true');
  await signals.getByTestId('power-connection').getByRole('button',{name:/WattBox.*Outlet/}).click();
  await expect(dialog.locator('[data-testid^="connection-"][aria-pressed="true"]')).toContainText('Amp Multi');

  await page.context().clearCookies();
  await login(page, 'tech@e2e.test');
  await openAmp();
  await signalJack('rca', 'line-in', 0);
  await expect(signals.getByTestId('terminal-line-in')).toContainText(feed);
  await expect(signals.getByRole('button', { name: /^(Assign|Change|Disconnect)$/ })).toHaveCount(0);
  await networkJack(jack('ethernet'), 'network-1', 'Ethernet 1');
  await expect(assignment).toContainText(patch);
  await expect(assignment.getByRole('button')).toHaveCount(0);
});
