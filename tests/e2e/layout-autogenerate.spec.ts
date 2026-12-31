// The editor reads a synthetic PDF's real text layer. All plan data stays in this test.
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, rgb, moveTo, lineTo, stroke, type PDFPage } from 'pdf-lib';
import { emptyDoc, type PlanDoc } from '../../shared/layout/types';

test.use({ serviceWorkers: 'block' });

async function openPlan(page: Page, baseURL: string, draw?: (sheet: PDFPage) => void, twoFloors = false) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([800, 600]);
  sheet.drawRectangle({ x: 80, y: 80, width: 640, height: 440, borderColor: rgb(0, 0, 0), borderWidth: 2 });
  draw?.(sheet);
  const body = Buffer.from(await pdf.save());
  const user = { id: 'designer', name: 'Designer', role: 'admin', isAdmin: true, access: { layout: 'edit' } };
  const doc = emptyDoc();
  doc.floors.push({ id: 'floor', name: 'Sheet', fileId: 'pdf', pageIndex: 0, widthPt: 800, heightPt: 600,
    rotation: 0, legend: { x: 0, y: 0, scale: 1, visible: false } });
  if (twoFloors) {
    doc.floors.push({ ...doc.floors[0], id: 'upper', name: 'Upper', pageIndex: 1 });
    for (const f of doc.floors) {
      doc.rooms.push({ id: 'outline-' + f.id, name: 'Footprint', floorId: f.id, points: [[130, 120], [670, 120], [670, 480], [130, 480]] });
    }
  }
  const files = [{ id: 'pdf', name: 'Main.pdf', size: body.length, pageCount: pdf.getPageCount(), status: 'ready' }];
  const writes: PlanDoc[] = [];
  await page.route('**/*', route => {
    const req = route.request();
    const { origin, pathname } = new URL(req.url());
    if (origin !== new URL(baseURL).origin) return route.abort();
    if (!pathname.startsWith('/api/')) return route.continue();
    if (pathname === '/api/auth/state') return route.fulfill({ json: { user } });
    if (pathname === '/api/layout/plans/p/files/pdf/content') return route.fulfill({ contentType: 'application/pdf', body });
    if (pathname === '/api/layout/plans/p') {
      if (req.method() === 'PUT') {
        writes.push(req.postDataJSON().doc);
        return route.fulfill({ json: { version: 1 + writes.length } });
      }
      return route.fulfill({ json: { id: 'p', name: 'Plan', version: 1, doc, files, job: null } });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto('/layout/plans/p');
  await expect(page.getByTestId('plan-canvas').locator('image')).toBeVisible();
  return writes;
}

async function openPreview(page: Page) {
  const add = page.getByTestId('button-phone-add');
  if (await add.isVisible()) await add.click();
  await page.getByTestId('button-auto-generate').click();
  await expect(page.getByTestId('sheet-add')).toBeHidden();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

test('a room label previews a speaker pair, applied only on confirmation and undone together', async ({ page, baseURL }) => {
  const writes = await openPlan(page, baseURL!, sheet => sheet.drawText('KITCHEN', { x: 368, y: 294, size: 14 }));
  const devices = page.getByTestId('plan-canvas').getByTestId('plan-device');
  const undo = page.getByTestId('button-undo');
  const preview = await openPreview(page);
  await expect(preview).toContainText(/kitchen/i);
  await expect(devices).toHaveCount(0);
  await preview.getByRole('button', { name: 'Cancel' }).click();
  await expect(preview).toBeHidden();
  await expect(devices).toHaveCount(0);
  await expect(undo).toBeDisabled();
  await expect(page.getByTestId('text-save-state')).toHaveAttribute('data-state', 'saved');
  expect(writes).toHaveLength(0);

  const draft = await openPreview(page);
  await expect(draft).toContainText(/kitchen/i);
  await draft.getByTestId('button-apply-suggestions').click();
  await expect(draft).toBeHidden();
  await expect(devices).toHaveCount(2);
  await expect.poll(() => writes.length).toBe(1);
  const speakers = writes[0]!.devices;
  expect(speakers).toHaveLength(2);
  expect(speakers.map(d => d.wireLabel)).toEqual(['KIT-SP1', 'KIT-SP2']);
  expect(speakers.map(d => d.label)).toEqual([expect.stringMatching(/kitchen .*speaker 1/i), expect.stringMatching(/kitchen .*speaker 2/i)]);
  for (const d of speakers) expect(d).toMatchObject({ floorId: 'floor', type: 'ceiling_speaker', flagged: true });
  expect(speakers[0]!.id).not.toBe(speakers[1]!.id);
  await undo.click();
  await expect(devices).toHaveCount(0);
  await expect(undo).toBeDisabled();
});

test('Rooms and Device type show the same selections, and only checked devices are added', async ({ page, baseURL }) => {
  const writes = await openPlan(page, baseURL!, sheet => {
    sheet.drawRectangle({ x: 200, y: 160, width: 200, height: 280, borderColor: rgb(0, 0, 0), borderWidth: 2 });
    sheet.drawText('Family Room', { x: 264, y: 296, size: 12 });
  });
  const preview = await openPreview(page);
  const rooms = preview.getByRole('button', { name: 'Rooms', exact: true });
  const types = preview.getByRole('button', { name: 'Device type', exact: true });
  const family = preview.getByRole('group', { name: 'Family Room', exact: true });
  const room = family.getByRole('checkbox', { name: /^Family Room/ });
  const ceiling = preview.getByRole('group', { name: 'Ceiling speakers', exact: true });
  const speakers = ceiling.getByRole('checkbox', { name: /^Ceiling speakers/ });
  const add = preview.getByTestId('button-apply-suggestions');
  await expect(rooms).toHaveAttribute('aria-pressed', 'true');
  await expect(types).toHaveAttribute('aria-pressed', 'false');
  await expect(add).toHaveText('Add 4 devices');
  await room.uncheck();
  await expect(add).toBeDisabled();
  await room.check();
  await types.click();
  await expect(types).toHaveAttribute('aria-pressed', 'true');
  await expect(rooms).toHaveAttribute('aria-pressed', 'false');
  await expect(family).toBeHidden();
  const panel = preview.getByRole('group', { name: 'Group suggested devices by' }).locator('..');
  await expect.poll(() => panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThan(2);
  await speakers.uncheck();
  await expect(add).toHaveText('Add 2 devices');
  await speakers.check();
  await ceiling.getByRole('button', { name: 'Expand Ceiling speakers' }).click();
  await ceiling.getByRole('checkbox', { name: /^Ceiling speaker 1/i }).uncheck();
  await expect(speakers).toBeChecked({ indeterminate: true });
  await rooms.click();
  await expect(ceiling).toBeHidden();
  await expect(room).toBeChecked({ indeterminate: true });
  await family.getByRole('button', { name: 'Expand Family Room' }).click();
  await expect(family.getByRole('checkbox', { name: /^Ceiling speaker 1/i })).not.toBeChecked();
  await family.getByRole('checkbox', { name: /^Soundbar/ }).uncheck();
  await expect(family.getByRole('checkbox', { name: /^TV/ })).toBeChecked();
  await family.getByRole('button', { name: 'Collapse Family Room' }).click();
  await expect(room).toBeChecked({ indeterminate: true });
  await expect(add).toHaveText('Add 2 devices');
  expect(writes).toHaveLength(0);
  await add.click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].devices.map(d => d.type).sort()).toEqual(['ceiling_speaker', 'tv']);
});

function familyAndStudy(sheet: PDFPage) {
  // PDF heights start at the bottom. In editor coordinates the bath ends at y=244.
  const wall = { borderColor: rgb(0.2, 0.24, 0.26), borderWidth: 2 };
  sheet.drawRectangle({ x: 200, y: 160, width: 200, height: 280, ...wall });
  sheet.drawRectangle({ x: 400, y: 356, width: 150, height: 84, ...wall });
  sheet.drawRectangle({ x: 400, y: 160, width: 150, height: 196, ...wall });
  sheet.drawText('Family Room', { x: 264, y: 296, size: 12 });
  sheet.drawText('Bath', { x: 462, y: 394, size: 12 });
  sheet.drawText('Study', { x: 459, y: 254, size: 12 });
}

test('a device type selects across rooms, then a room can be excluded independently', async ({ page, baseURL }) => {
  const writes = await openPlan(page, baseURL!, familyAndStudy);
  const preview = await openPreview(page);
  const add = preview.getByTestId('button-apply-suggestions');
  await preview.getByRole('button', { name: 'Clear all' }).click();
  await preview.getByRole('button', { name: 'Device type', exact: true }).click();
  await expect(add).toBeDisabled();
  const speakers = preview.getByRole('checkbox', { name: /^Ceiling speakers/ });
  await speakers.check();
  await expect(add).toHaveText('Add 4 devices');
  await preview.getByRole('button', { name: 'Rooms', exact: true }).click();
  await expect(preview.getByRole('checkbox', { name: /^Family Room/ })).toBeChecked({ indeterminate: true });
  const study = preview.getByRole('checkbox', { name: /^Study/ });
  await study.check();
  await study.uncheck();
  await expect(add).toHaveText('Add 2 devices');
  await preview.getByRole('button', { name: 'Device type', exact: true }).click();
  await expect(speakers).toBeChecked({ indeterminate: true });
  expect(writes).toHaveLength(0);
  await add.click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].devices).toHaveLength(2);
  expect(writes[0].devices.every(d => d.type === 'ceiling_speaker' && d.x < 400)).toBe(true);
});

test('the TV wall controls the soundbar and rear pair, with study speakers clear of the bath', async ({ page, baseURL }) => {
  const writes = await openPlan(page, baseURL!, familyAndStudy);
  const preview = await openPreview(page);
  await expect(preview).toContainText(/family room/i);
  await expect(preview).toContainText(/study/i);
  await preview.getByRole('button', { name: 'Expand Family Room' }).click();
  await preview.getByLabel('TV wall').selectOption('right');
  expect(writes).toHaveLength(0);
  await preview.getByTestId('button-apply-suggestions').click();
  await expect.poll(() => writes.length).toBe(1);
  const devices = writes[0]!.devices;
  const tvs = devices.filter(d => d.type === 'tv');
  const bars = devices.filter(d => d.type === 'soundbar');
  expect(tvs).toHaveLength(1);
  expect(bars).toHaveLength(1);
  const tv = tvs[0]!, bar = bars[0]!;
  expect(tv.x).toBeGreaterThan(350);
  expect(tv.x).toBeLessThan(400);
  expect(bar.x).toBeLessThan(tv.x);
  expect(bar.x).toBeGreaterThan(300);
  expect(Math.abs(tv.y - bar.y)).toBeLessThan(1);

  const speakers = devices.filter(d => d.type === 'ceiling_speaker');
  const rears = speakers.filter(d => d.x < 400);
  const study = speakers.filter(d => d.x >= 400);
  expect(rears).toHaveLength(2);
  expect(rears.every(d => d.x > 200 && d.x < 300 && d.y > 160 && d.y < 440)).toBe(true);
  expect(Math.abs(rears[0]!.y - rears[1]!.y)).toBeGreaterThan(120);
  expect(study).toHaveLength(2);
  expect(study.every(d => d.x < 550 && d.y > 254 && d.y < 430)).toBe(true);
  expect(Math.abs(study[0]!.y - study[1]!.y)).toBeGreaterThan(95);
  expect(devices.some(d => d.x >= 400 && d.x <= 550 && d.y >= 160 && d.y <= 244)).toBe(false);
  await page.getByTestId('button-undo').click();
  await expect(page.getByTestId('plan-device')).toHaveCount(0);
  await expect(page.getByTestId('button-undo')).toBeDisabled();
});

test('an unlabeled sheet without room outlines prompts for drawing instead of guessing', async ({ page, baseURL }) => {
  const writes = await openPlan(page, baseURL!);
  const preview = await openPreview(page);
  await expect(preview).toContainText(/draw/i);
  await expect(preview.getByTestId('button-apply-suggestions').and(page.locator(':enabled'))).toHaveCount(0);
  await preview.getByRole('button', { name: 'Cancel' }).click();
  await expect(preview).toBeHidden();
  await expect(page.getByTestId('plan-device')).toHaveCount(0);
  await expect(page.getByTestId('button-undo')).toBeDisabled();
  expect(writes).toHaveLength(0);
});

test('the wheel zooms the preview around a pending mark and ignores the device list', async ({ page, baseURL, hasTouch }) => {
  const writes = await openPlan(page, baseURL!, familyAndStudy);
  const preview = await openPreview(page);
  const sheet = preview.getByTestId('placement-sheet');
  const image = sheet.locator('image');
  const width = async () => (await image.boundingBox())!.width;
  await preview.getByTestId('mark-zone').selectOption('shade');
  await sheet.scrollIntoViewIfNeeded();
  const bounds = (await image.boundingBox())!;
  const x = Math.round(bounds.x + bounds.width * 0.35);
  const y = Math.round(bounds.y + bounds.height * 0.65);
  await page.mouse.click(x, y);
  await expect(preview).toContainText('Tap the other end of the window');
  const wheel = async (deltaY: number) => {
    // Playwright's mobile WebKit does not support native wheel input.
    if (hasTouch) await image.evaluate((el, init) => el.dispatchEvent(new WheelEvent('wheel', init)),
      { deltaY, clientX: x, clientY: y, bubbles: true, cancelable: true });
    else await page.mouse.wheel(0, deltaY);
  };
  const error = async () => {
    const dot = (await sheet.locator(':scope > circle').boundingBox())!;
    return Math.hypot(dot.x + dot.width / 2 - x, dot.y + dot.height / 2 - y);
  };
  await wheel(-120);
  await expect.poll(width).toBeGreaterThan(bounds.width + 1);
  await expect.poll(error).toBeLessThan(2);
  const enlarged = await width();
  await preview.getByRole('group', { name: 'Family Room', exact: true }).evaluate(async el => {
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }));
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  expect(await width()).toBeCloseTo(enlarged, 0);
  await wheel(120);
  await expect.poll(width).toBeLessThan(enlarged - 1);
  await expect.poll(error).toBeLessThan(2);
  // A trackpad often emits many deltas smaller than one pixel of pan.
  await image.evaluate((el, point) => {
    for (let i = 0; i < 140; i++) el.dispatchEvent(new WheelEvent('wheel',
      { ...point, deltaY: -1, bubbles: true, cancelable: true }));
  }, { clientX: x, clientY: y });
  await expect.poll(error).toBeLessThan(2);
  await wheel(-2000);
  await preview.getByRole('button', { name: 'Fit preview' }).click();
  await expect.poll(width).toBeCloseTo(bounds.width, 0);
  await expect.poll(error).toBeLessThan(2);
  await expect(preview).toContainText('Tap the other end of the window');
  await expect(preview.getByRole('button', { name: 'Undo last area' })).toHaveCount(0);
  await preview.getByRole('button', { name: 'Cancel' }).click();
  expect(writes).toHaveLength(0);
});

test('dragging a zoomed preview pans both axes without placing or losing a mark', async ({ page, baseURL, hasTouch }) => {
  const writes = await openPlan(page, baseURL!);
  const preview = await openPreview(page);
  await preview.getByRole('button', { name: 'Zoom preview' }).click();
  await preview.getByTestId('mark-zone').selectOption('shade');
  const viewport = preview.getByTestId('placement-sheet').locator('..');
  await viewport.scrollIntoViewIfNeeded();
  const bounds = (await viewport.boundingBox())!;
  const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
  const scroll = () => viewport.evaluate(el => [el.scrollLeft, el.scrollTop]);
  const drag = async (dx: number, dy: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 6 });
    await page.mouse.up();
  };
  const mark = (px: number, py: number) => hasTouch ? page.touchscreen.tap(px, py) : page.mouse.click(px, py);
  const [left, top] = await scroll();
  await drag(-48, -36);
  await expect.poll(scroll).toEqual([left + 48, top + 36]);
  await expect(preview).toContainText('Tap one end of the window');
  await mark(x - 60, y);
  await expect(preview).toContainText('Tap the other end of the window');
  await drag(48, 36);
  await expect.poll(scroll).toEqual([left, top]);
  await expect(preview).toContainText('Tap the other end of the window');
  await mark(x + 60, y + 36);
  await expect(preview.getByTestId('button-apply-suggestions')).toHaveText('Add 1 device');
  await preview.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('plan-device')).toHaveCount(0);
  expect(writes).toHaveLength(0);
});

test('a marked exterior previews cameras on a blank sheet and respects area undo and inclusion', async ({ page, baseURL }) => {
  const writes = await openPlan(page, baseURL!);
  const preview = await openPreview(page);
  const sheet = preview.getByTestId('placement-sheet');
  const add = preview.getByTestId('button-apply-suggestions');
  await expect(sheet).toBeVisible();
  const mark = async () => {
    await preview.getByTestId('mark-zone').selectOption('exterior');
    const bounds = (await sheet.boundingBox())!;
    const size = Math.min(bounds.width, bounds.height);
    for (const f of [-0.25, 0.25]) {
      await sheet.click({ position: { x: bounds.width / 2 + size * f, y: bounds.height / 2 + size * f } });
    }
    await expect(add).toHaveText('Add 4 devices');
  };
  await mark();
  await preview.getByRole('button', { name: 'Undo last area' }).click();
  await expect(add).toBeDisabled();
  await mark();
  await preview.getByRole('checkbox').uncheck();
  await expect(add).toBeDisabled();
  await preview.getByRole('checkbox').check();
  expect(writes).toHaveLength(0);
  await add.click();
  await expect(page.locator('[data-dev][data-type="camera"]')).toHaveCount(4);
});

test('a short kitchen wall inside a larger sheet keeps both speakers indoors and clear of the pantry', async ({ page, baseURL }) => {
  const writes = await openPlan(page, baseURL!, sheet => {
    // A bay with a short window wall, island and pantry on the lower right.
    const line = (x: number, y: number, endX: number, endY: number, thickness = 1) =>
      sheet.drawLine({ start: { x, y: 600 - y }, end: { x: endX, y: 600 - endY }, thickness });
    for (const y of [150, 153]) line(272, y, 328, y);
    line(272, 150, 254, 168);
    line(328, 150, 346, 168);
    for (const x of [254, 346]) line(x, 168, x, 254, 3);
    line(254, 254, 346, 254, 3);
    line(300, 254, 300, 232);
    line(300, 232, 329, 232);
    line(329, 232, 329, 254);
    line(284, 185, 316, 185);
    line(284, 214, 316, 214);
    sheet.drawText('Kitchen', { x: 287, y: 424, size: 7 });
    sheet.drawText('Pantry', { x: 306, y: 354, size: 5 });
  });
  const preview = await openPreview(page);
  await expect(preview).toContainText(/kitchen/i);
  await preview.getByTestId('button-apply-suggestions').click();
  await expect.poll(() => writes.length).toBe(1);
  const pair = writes[0]!.devices.filter(d => d.type === 'ceiling_speaker');
  expect(pair).toHaveLength(2);
  expect(pair[0].x).toBeCloseTo(pair[1].x);
  expect(pair[1].y - pair[0].y).toBeGreaterThan(53);
  for (const d of pair) {
    expect(d.x).toBeGreaterThan(262);
    expect(d.x).toBeLessThan(293);
    expect(d.y).toBeGreaterThan(160);
    expect(d.y).toBeLessThan(247);
  }
});

test('recognizes a floor title, changes AP counts and reviews each second-floor corner before adding', async ({ page, baseURL }) => {
  const writes = await openPlan(page, baseURL!, sheet => {
    sheet.drawText('SECOND FLOOR PLAN', { x: 80, y: 42, size: 14 });
    sheet.drawText('Bedroom', { x: 152, y: 414, size: 10 });
    sheet.drawText('Landing', { x: 385, y: 305, size: 10 });
    sheet.drawText('Bedroom 2', { x: 595, y: 160, size: 10 });
  });
  const preview = await openPreview(page);
  const level = preview.getByLabel('Floor level');
  await expect(level).toHaveValue('second');
  const direction = preview.getByLabel('Camera direction');
  await expect(direction).toHaveValue('outward');
  await direction.selectOption('along');
  await direction.selectOption('outward');
  await expect(preview).toContainText('2 of 2 recommended APs');
  const area = preview.getByLabel('Total home size in square feet');
  await area.fill('8,000');
  await expect(preview).toContainText('2 of 2 recommended APs');
  await area.fill('8,001');
  await expect(preview).toContainText('3 of 3 recommended APs');
  await level.selectOption('first');
  await expect(preview.getByText('Exterior corner 1')).toHaveCount(0);
  await level.selectOption('second');
  // A scan can have room names but insufficient evidence of exterior corners.
  const mark = preview.getByTestId('mark-zone');
  await mark.selectOption('exterior');
  const sheet = preview.getByTestId('placement-sheet');
  await sheet.scrollIntoViewIfNeeded();
  const bounds = (await sheet.boundingBox())!;
  for (const f of [-0.28, 0.28]) {
    const offset = Math.min(bounds.width, bounds.height) * f;
    await sheet.click({ position: { x: bounds.width / 2 + offset, y: bounds.height / 2 + offset } });
  }
  await expect(preview.getByText(/Exterior corner [1-4]/)).toHaveCount(4);
  await preview.getByRole('checkbox', { name: /Exterior corner 1/ }).uncheck();
  expect(writes).toHaveLength(0);
  await preview.getByTestId('button-apply-suggestions').click();
  await expect.poll(() => writes.length).toBe(1);
  const devices = writes[0]!.devices;
  expect(writes[0].homeSqft).toBe(8001);
  expect(devices.filter(d => d.type === 'camera')).toHaveLength(6);
  const aps = devices.filter(d => d.type === 'ap');
  expect(aps).toHaveLength(3);
  for (const ap of aps) {
    expect(ap.label).toMatch(/^AP - (Bedroom|Landing)/);
    expect(ap.wireLabel).toBe(ap.label);
  }
  expect(devices.every(d => d.flagged)).toBe(true);
  await page.getByTestId('button-undo').click();
  await expect(page.getByTestId('plan-device')).toHaveCount(0);
});

test('a basement preview suggests a rack and a single AP, and cancelling does not save', async ({ page, baseURL }) => {
  const writes = await openPlan(page, baseURL!, sheet => {
    sheet.drawText('BASEMENT PLAN', { x: 80, y: 42, size: 14 });
    sheet.drawText('Mechanical Room', { x: 165, y: 395, size: 10 });
    sheet.drawText('Rec Room', { x: 548, y: 255, size: 10 });
  });
  const preview = await openPreview(page);
  await expect(preview.getByLabel('Floor level')).toHaveValue('basement');
  await expect(preview).toContainText('1 of 1 recommended APs');
  await expect(preview.getByRole('checkbox', { name: /Mechanical Room.*Rack/i })).toBeChecked();
  await preview.getByRole('button', { name: 'Cancel' }).click();
  await expect(preview).toBeHidden();
  expect(writes).toHaveLength(0);
});

test('uses two different printed scales for one automatic home total, with review and manual override', async ({ page, baseURL }) => {
  const writes = await openPlan(page, baseURL!, sheet => {
    sheet.drawText('FIRST FLOOR PLAN', { x: 80, y: 46, size: 10 });
    sheet.drawText('SCALE: 1/4" = 1\'-0"', { x: 80, y: 26, size: 10 });
    sheet.drawText('Office', { x: 150, y: 410, size: 10 });
    sheet.drawText('Living Room', { x: 550, y: 175, size: 10 });
    const upper = sheet.doc.addPage([800, 600]);
    upper.drawText('SECOND FLOOR PLAN', { x: 80, y: 46, size: 10 });
    upper.drawText('SCALE: 1/8" = 1\'-0"', { x: 80, y: 26, size: 10 });
  }, true);
  const preview = await openPreview(page);
  const home = preview.getByLabel('Total home size in square feet');
  // Both test footprints are 540 x 360 PDF points. 600 + 2,400 sq ft.
  await expect(home).toHaveValue('3000');
  await preview.getByTestId('home-measurement').click();
  await expect(preview.locator('details')).toContainText('2,400 sq ft');
  await preview.getByLabel('Drawing scale for Upper').selectOption('18');
  await expect(home).toHaveValue('1200');
  await home.fill('8500');
  await expect(preview).toContainText('of 3 recommended APs');
  await preview.getByRole('button', { name: 'Use automatic size' }).click();
  await expect(home).toHaveValue('1200');
  await preview.getByRole('button', { name: 'Cancel' }).click();
  expect(writes).toHaveLength(0);
});

test('fits shades to two top windows and one side window on an unmarked bedroom PDF', async ({ page, baseURL }) => {
  const writes = await openPlan(page, baseURL!, sheet => {
    sheet.drawText('SECOND FLOOR PLAN', { x: 80, y: 42, size: 12 });
    sheet.drawText('Master Bedroom', { x: 317, y: 355, size: 7 });
    const ink = rgb(0.24, 0.29, 0.31);
    const wall = rgb(0.83, 0.85, 0.86);
    sheet.drawRectangle({ x: 286, y: 306, width: 116, height: 93, borderColor: ink, borderWidth: 0.6 });
    const panel = (x: number, y: number, width: number, height: number, glass = false) => {
      sheet.drawRectangle({ x, y, width, height, color: glass ? rgb(1, 1, 1) : wall, borderColor: ink, borderWidth: 0.65 });
      if (glass) {
        const dx = width > height ? width / 2 : 0;
        const dy = height > width ? height / 2 : 0;
        x += width / 2;
        y += height / 2;
        sheet.drawLine({ start: { x: x - dx, y: y - dy }, end: { x: x + dx, y: y + dy }, thickness: 0.6, color: ink });
      }
    };
    panel(286, 396, 116, 3);
    panel(286, 352, 3, 47);
    panel(297, 396, 15, 3, true);
    panel(376, 396, 15, 3, true);
    panel(286, 369, 3, 15, true);
  });
  const preview = await openPreview(page);
  await expect(preview.getByLabel('Floor level')).toHaveValue('second');
  await preview.getByTestId('button-apply-suggestions').click();
  await expect.poll(() => writes.length).toBe(1);
  const shades = writes[0].devices.filter(d => d.type === 'shade');
  const top = shades.filter(d => d.rot === 0).sort((a, b) => a.x - b.x);
  expect(top).toHaveLength(2);
  expect(Math.abs(top[0].x - 304.5)).toBeLessThan(2);
  expect(Math.abs(top[1].x - 383.5)).toBeLessThan(2);
  const side = shades.filter(d => d.rot === 90);
  expect(side).toHaveLength(1);
  expect(Math.abs(side[0].y - 223.5)).toBeLessThan(2);
});

test('fits a shade exactly to vector jambs on a fractional PDF grid', async ({ page, baseURL }) => {
  const writes = await openPlan(page, baseURL!, sheet => {
    sheet.drawText('SECOND FLOOR PLAN', { x: 80, y: 42, size: 12 });
    sheet.drawText('Primary Bedroom', { x: 317, y: 355, size: 7 });
    sheet.drawRectangle({ x: 286, y: 306, width: 116, height: 93, borderColor: rgb(0, 0, 0), borderWidth: 1 });
    const left = 319.25, right = 365.75;
    for (const y of [396, 397.5, 399]) sheet.pushOperators(moveTo(left, y), lineTo(right, y), stroke());
    for (const x of [left, right]) sheet.pushOperators(moveTo(x, 396), lineTo(x, 399), stroke());
  });
  const preview = await openPreview(page);
  await expect(preview.getByLabel('Floor level')).toHaveValue('second');
  await preview.getByTestId('button-apply-suggestions').click();
  await expect.poll(() => writes.length).toBe(1);
  const shades = writes[0].devices.filter(d => d.type === 'shade');
  expect(shades).toHaveLength(1);
  expect(shades[0].x).toBeCloseTo(342.5);
  expect(shades[0].y).toBeCloseTo(202.5);
  expect(shades[0].size * (800 / 55) * 2.5).toBeCloseTo(46.5);
});
