// A real PDF in the editor, with all plan reads and saves kept local to the test.
import { expect, test as base, type Locator, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { emptyDoc } from '../../shared/layout/types';

const test = base.extend<{ crowded: boolean }>({ crowded: [false, { option: true }] });
test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page, baseURL, crowded }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([800, 600]).drawRectangle({ x: 80, y: 80, width: 640, height: 440, borderWidth: 2 });
  const body = Buffer.from(await pdf.save());
  const user = { id: 'designer', name: 'Designer', role: 'admin', isAdmin: true, access: { layout: 'edit' } };
  const doc = emptyDoc();
  doc.floors.push({ id: 'floor', name: 'Main', fileId: 'pdf', pageIndex: 0, widthPt: 800, heightPt: 600,
    rotation: 0, legend: { x: 0, y: 0, scale: 1, visible: false } });
  doc.devices.push({ id: 'tv', floorId: 'floor', type: 'tv', x: 400, y: 300, rot: 0, size: 1 });
  if (crowded) {
    doc.devices[0]!.label = 'Living Room Frame Television';
    doc.devices[0]!.size = 2;
    doc.devices.push(
      { id: 'left', floorId: 'floor', type: 'wall_speaker', label: 'Living Room Left Speaker', x: 400, y: 251, rot: 90, size: 0.7 },
      { id: 'right', floorId: 'floor', type: 'wall_speaker', label: 'Living Room Right Speaker', x: 400, y: 349, rot: 90, size: 0.7 },
      { id: 'wifi', floorId: 'floor', type: 'ap', label: 'AP - Gym', wireLabel: 'GYM-AP1', x: 290, y: 208, rot: 0, size: 1 },
      { id: 'sensor', floorId: 'floor', type: 'glass_break', label: 'Living Room Glass Break Sensor', x: 504, y: 300, rot: 0, size: 1 },
    );
  }
  const files = [{ id: 'pdf', name: 'Main.pdf', size: body.length, pageCount: 1, status: 'ready' }];

  await page.route('**/*', route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== new URL(baseURL!).origin) return route.abort();
    if (!pathname.startsWith('/api/')) return route.continue();
    if (pathname === '/api/auth/state') return route.fulfill({ json: { user } });
    if (pathname === '/api/layout/plans/p/files/pdf/content') return route.fulfill({ contentType: 'application/pdf', body });
    if (pathname === '/api/layout/plans/p') {
      if (route.request().method() === 'PUT') return route.fulfill({ json: { version: 2 } });
      return route.fulfill({ json: { id: 'p', name: 'Plan', version: 1, doc, files, job: null } });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto('/layout/plans/p');
  await expect(page.getByTestId('plan-canvas').locator('image')).toBeVisible();
});

async function drag(page: Page, x: number, y: number, dx: number, dy: number) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
}

async function position(element: Locator) {
  const box = (await element.boundingBox())!;
  return { x: Math.round(box.x), y: Math.round(box.y) };
}

test('clicking a device exits placement and blank space still supports repeated placement', async ({ page, hasTouch }) => {
  const devices = page.getByTestId('plan-device');
  const tv = page.locator('[data-dev="tv"]');
  const undo = page.getByTestId('button-undo');
  const palette = page.getByTestId('palette-ceiling_speaker');
  const placing = page.getByTestId('bar-placing');
  const chooseSpeaker = async () => {
    if (hasTouch) {
      await page.getByTestId('button-phone-add').tap();
      await palette.tap();
      await expect(page.getByTestId('sheet-add')).toHaveCount(0);
    } else await palette.click();
  };
  const selectTV = async () => {
    if (hasTouch) {
      await tv.tap();
      await expect(placing).toHaveCount(0);
      await expect(page.getByTestId('card-selection')).toContainText('TV');
    } else {
      await tv.click();
      await expect(page.getByTestId('tool-select')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('text-selected-device')).toHaveText('TV');
    }
    await expect(page.getByTestId('selection-box')).toBeVisible();
  };
  await chooseSpeaker();
  await selectTV();
  await expect(devices).toHaveCount(1);
  await expect(undo).toBeDisabled();

  // A blank click after selecting an item must only deselect it.
  const paper = page.getByTestId('plan-canvas').locator('image');
  const blank = (await paper.boundingBox())!;
  const x = blank.x + blank.width / 4, y = blank.y + blank.height / 2;
  if (hasTouch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await expect(page.getByTestId('selection-box')).toHaveCount(0);
  await expect(devices).toHaveCount(1);

  await chooseSpeaker();
  const pdf = (await paper.boundingBox())!;
  for (const fraction of [0.25, 0.75]) {
    const x = pdf.x + pdf.width * fraction, y = pdf.y + pdf.height / 2;
    if (hasTouch) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
  }
  await expect(page.locator('[data-dev][data-type="ceiling_speaker"]')).toHaveCount(2);

  // Return to the original TV after placing both speakers. Only the two placements are undoable.
  await selectTV();
  await expect(devices).toHaveCount(3);
  await undo.click();
  await undo.click();
  await expect(devices).toHaveCount(1);
  await expect(tv).toBeVisible();
  await expect(undo).toBeDisabled();
});

test('device handles resize and rotate the icon, with one undo per gesture', async ({ page, hasTouch }) => {
  const device = page.getByTestId('plan-device');
  const undo = page.getByTestId('button-undo');
  const pdf = page.getByTestId('plan-canvas').locator('image');
  const paper = await position(pdf);
  // Measure the artwork itself. The transparent hit area stays large for small icons.
  const artwork = () => device.locator('g[transform]').first().evaluate(el => {
    const { a, b, e, f } = (el as SVGGElement).getScreenCTM()!;
    return { x: e, y: f, size: Math.hypot(a, b), angle: Math.atan2(b, a) * 180 / Math.PI };
  });
  if (hasTouch) await device.tap();
  else await device.click();
  await expect(page.getByTestId('selection-box')).toBeVisible();
  for (const corner of ['nw', 'ne', 'sw', 'se']) {
    await expect(page.getByTestId(`handle-resize-${corner}`)).toBeVisible();
  }
  const initial = await artwork();
  const nw = page.getByTestId('handle-resize-nw');
  const anchor = await position(nw);
  const se = (await page.getByTestId('handle-resize-se').boundingBox())!;
  await drag(page, se.x + se.width / 2, se.y + se.height / 2, 24, 20);
  await expect.poll(async () => (await artwork()).size).toBeGreaterThan(initial.size);
  const larger = await artwork();
  expect(larger.angle).toBeCloseTo(initial.angle);
  const fixed = await position(nw);
  expect(Math.abs(fixed.x - anchor.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(fixed.y - anchor.y)).toBeLessThanOrEqual(1);

  // Turn the handle a quarter turn clockwise around the icon's current center.
  const rotate = (await page.getByTestId('handle-rotate').boundingBox())!;
  const x = rotate.x + rotate.width / 2, y = rotate.y + rotate.height / 2;
  const dx = x - larger.x, dy = y - larger.y;
  await drag(page, x, y, -dy - dx, dx - dy);
  await expect.poll(async () => Math.abs((await artwork()).angle - 90)).toBeLessThan(4);
  const turned = await artwork();
  expect(turned.size).toBeCloseTo(larger.size);
  await drag(page, turned.x, turned.y, 32, -20);
  await expect.poll(async () => Math.abs((await artwork()).x - turned.x - 32)).toBeLessThan(1);
  expect(Math.abs((await artwork()).y - turned.y + 20)).toBeLessThan(1);
  expect(await position(pdf)).toEqual(paper);
  await undo.click();
  await expect.poll(artwork).toEqual(turned);
  await undo.click();
  await expect.poll(artwork).toEqual(larger);
  await undo.click();
  await expect.poll(artwork).toEqual(initial);
  await device.click();
  await nw.click();
  await page.getByTestId('handle-rotate').click();
  await expect(undo).toBeDisabled();
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(artwork).toEqual(larger);
  await undo.click();
  await expect(undo).toBeDisabled();
});

test('the outline follows the artwork, with free edges, proportional resizing and an independent copy', async ({ page, hasTouch }) => {
  const marker = page.getByTestId('plan-device');
  await marker.click();
  const frame = page.getByTestId('selection-box');
  // The fixed screen stroke is outside the artwork dimensions.
  const measure = () => frame.evaluate(el => {
    const { x, y } = el.getBoundingClientRect();
    const box = (el as unknown as SVGRectElement).getBBox();
    return { x, y, width: box.width, height: box.height };
  });
  const initial = await measure();
  const art = (await marker.locator('g[transform]').last().locator('rect').first().boundingBox())!;
  expect(Math.abs(art.x - initial.x)).toBeLessThan(2);
  expect(Math.abs(art.y - initial.y)).toBeLessThan(2);

  const grip = async (side: string) => {
    const box = (await page.getByTestId('handle-resize-' + side).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const bottom = await grip('s');
  await drag(page, bottom.x, bottom.y, 0, 15);
  const taller = await measure();
  expect(taller.width).toBeCloseTo(initial.width, 0);
  expect(taller.y).toBeCloseTo(initial.y, 0);
  expect(taller.height).toBeCloseTo(initial.height + 15, 0);
  if (hasTouch) await page.getByTestId('button-canvas-lock').tap();
  const right = await grip('e');
  await page.mouse.move(right.x, right.y);
  await page.mouse.down();
  await page.mouse.move(right.x + 12, right.y);
  if (!hasTouch) {
    expect((await measure()).height).toBeCloseTo(taller.height, 0);
    await page.keyboard.down('Enter');
  }
  await page.mouse.up();
  if (!hasTouch) await page.keyboard.up('Enter');
  const larger = await measure();
  expect(larger.width).toBeGreaterThan(taller.width);
  expect(larger.width / larger.height).toBeCloseTo(taller.width / taller.height, 2);
  await page.getByTestId('button-canvas-duplicate').click();
  await expect(marker).toHaveCount(2);
  const copy = await measure();
  expect(copy.width).toBeCloseTo(larger.width, 0);
  expect(copy.x).not.toBeCloseTo(larger.x, 0);
  await page.getByTestId('button-undo').click();
  await expect(marker).toHaveCount(1);
});

test('dragging the PDF pans the plan and devices together without editing or clearing selection', async ({ page }) => {
  const pdf = page.getByTestId('plan-canvas').locator('image');
  const device = page.getByTestId('plan-device');
  const handle = page.getByTestId('handle-rotate');
  await device.click();
  await expect(handle).toBeVisible();
  const start = await position(pdf);
  const tv = await position(device);
  await drag(page, start.x + 40, start.y + 40, 48, 24);
  await expect.poll(() => position(pdf)).toEqual({ x: start.x + 48, y: start.y + 24 });
  expect(await position(device)).toEqual({ x: tv.x + 48, y: tv.y + 24 });
  await expect(handle).toBeVisible();
  await expect(page.getByTestId('button-undo')).toBeDisabled();

  // A tiny movement still counts as a click on the background.
  await drag(page, start.x + 80, start.y + 60, 1, 1);
  await expect(handle).toHaveCount(0);
  await page.getByTestId('button-fit').click();
  await expect.poll(() => position(pdf)).toEqual(start);
});

test('Shift-drag selects and dragging a device still moves only that device', async ({ page }) => {
  const pdf = page.getByTestId('plan-canvas').locator('image');
  const device = page.getByTestId('plan-device');
  const start = await position(pdf);
  const tv = (await device.boundingBox())!;
  const x = tv.x + tv.width / 2, y = tv.y + tv.height / 2;
  await page.keyboard.down('Shift');
  await drag(page, x - 50, y - 50, 100, 100);
  await page.keyboard.up('Shift');
  await expect(page.getByTestId('handle-rotate')).toBeVisible();
  await expect(page.getByTestId('button-undo')).toBeDisabled();
  const before = await position(device);
  await drag(page, x, y, 32, -20);
  await expect.poll(() => position(device)).toEqual({ x: before.x + 32, y: before.y - 20 });
  expect(await position(pdf)).toEqual(start);
  await expect(page.getByTestId('button-undo')).toBeEnabled();
});

test('Add a device scrolls vertically without resizing the phone toolbar', async ({ page, hasTouch }) => {
  test.skip(!hasTouch);
  const toolbar = page.getByTestId('phone-toolbar');
  const sheet = page.getByTestId('sheet-add');
  const search = page.getByTestId('input-device-search');
  for (const size of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
    await page.setViewportSize(size);
    await expect(toolbar).toBeInViewport({ ratio: 1 });
    const before = await toolbar.boundingBox();
    await page.getByTestId('button-phone-add').tap();
    await expect(search).toBeInViewport();
    await expect(page.getByTestId('device-palette')).toHaveCSS('touch-action', 'pan-y');
    await expect.poll(() => sheet.evaluate(root =>
      [root, ...root.querySelectorAll('div, section')].filter(el => el.scrollWidth > el.clientWidth + 1).length,
    )).toBe(0);
    await search.tap();
    expect(await search.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    await search.fill('speaker');
    await page.getByTestId('palette-ceiling_speaker').tap();
    await expect(sheet).toBeHidden();
    await expect(page.getByTestId('bar-placing')).toBeInViewport();
    expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(1);
    await expect.poll(() => toolbar.boundingBox()).toEqual(before);
    await page.getByTestId('bar-placing').getByRole('button', { name: 'Done' }).tap();
  }
});

test.describe('Device labels', () => {
  test.use({ crowded: true });

  test('device details protect existing wire codes when renaming', async ({ page, hasTouch }) => {
    await page.getByTestId('plan-device').first().click();
    if (hasTouch) await page.getByTestId('button-card-details').click();
    const wire = page.getByTestId('input-device-wire');
    await expect(wire).toHaveValue('LR-TV');
    await page.getByTestId('input-device-label').fill('TV - Kitchen');
    await expect(wire).toHaveValue('LR-TV');
    await wire.fill('gym-ap1');
    await wire.press('Enter');
    await expect(page.getByText('That wire code is already in use.')).toBeVisible();
    await wire.fill('kit-tv');
    await wire.press('Enter');
    await expect(wire).toHaveValue('KIT-TV');
    await expect(page.getByTestId('input-device-label')).toHaveValue('TV - Kitchen');
  });

  test('the top label control fits alongside export at narrow widths', async ({ page, hasTouch }) => {
    await page.setViewportSize({ width: hasTouch ? 320 : 768, height: 900 });
    const editor = page.getByTestId('layout-editor');
    const toggle = editor.getByTestId('button-labels');
    for (const choice of ['wire', 'full', 'off']) {
      await expect(toggle).toHaveText('Labels');
      await expect(toggle).toBeInViewport({ ratio: 1 });
      await expect(editor.getByTestId('button-export')).toBeInViewport({ ratio: 1 });
      expect(await editor.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await toggle.click();
      const option = page.getByTestId('labels-' + choice);
      await expect(option).toBeInViewport({ ratio: 1 });
      await option.click();
      await expect(option).toBeHidden();
    }
  });

  test.describe('Narrow window with a mouse', () => {
    test.use({ hasTouch: false, isMobile: false });
    test('keeps the drawing name, tools and export accessible at larger text sizes', async ({ page }) => {
      await page.setViewportSize({ width: 768, height: 900 });
      const editor = page.getByTestId('layout-editor');
      const name = editor.getByTestId('text-plan-name');
      for (const size of ['100%', '125%']) {
        await page.evaluate(value => { document.documentElement.style.fontSize = value; }, size);
        await expect(editor.getByTestId('button-export')).toBeInViewport({ ratio: 1 });
        await expect(editor.getByTestId('button-labels')).toBeInViewport({ ratio: 1 });
        await expect(name).toBeVisible();
        expect(await name.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
        expect(await editor.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      }
      await editor.getByRole('button', { name: 'Draw', exact: true }).click();
      for (const label of ['Room outline', 'Cable run', 'Scale'])
        await expect(page.getByRole('menuitem', { name: label, exact: true })).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Escape');
    });
  });

  test('full names stay legible beside mixed-size icons as the plan zooms', async ({ page, hasTouch }) => {
    const labels = page.locator('[data-plan-label]');
    const menu = page.getByTestId(hasTouch ? 'button-phone-more' : 'button-layers');
    const toggle = page.locator('header').getByTestId('button-labels');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(labels).toHaveCount(0);
    await menu.click();
    await expect(page.getByTestId('layer-rooms')).toBeVisible();
    await expect(page.getByRole('menuitemradio')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await toggle.click();
    await expect(page.getByTestId('labels-off')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('labels-full').click();
    await expect(toggle).toHaveAccessibleName('Labels, Full names');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(labels.first()).toHaveCSS('font-family', /mono|Menlo/i);
    for (const factor of [1, 2]) {
      if (factor > 1) await page.evaluate(() => window.dispatchEvent(new CustomEvent('layout-zoom', { detail: 2 })));
      await expect(labels).toHaveCount(5);
      await expect(labels.nth(3)).toHaveText('AP - Gym');
      await expect(labels.last()).toHaveText('Living Room Glass Break Sensor');
      const boxes = await labels.evaluateAll(elements => elements.map(el => {
        const style = getComputedStyle(el);
        const { left, top, right, bottom } = el.getBoundingClientRect();
        return { left, top, right, bottom, size: style.fontSize, background: style.backgroundColor,
          pointer: style.pointerEvents, fits: el.scrollWidth <= el.clientWidth };
      }));
      for (const [i, b] of boxes.entries()) {
        expect(b).toMatchObject({ size: '13px', background: 'rgb(255, 255, 255)', pointer: 'none', fits: true });
        for (const a of boxes.slice(i + 1)) {
          expect(a.left >= b.right || b.left >= a.right || a.top >= b.bottom || b.top >= a.bottom).toBeTruthy();
        }
      }
    }
    await labels.nth(3).getByRole('button').click();
    if (hasTouch) await expect(page.getByTestId('sheet-details')).toBeVisible();
    await expect(page.getByTestId('text-selected-device')).toHaveText('Wireless Access Point');
    if (hasTouch) {
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('sheet-details')).toBeHidden();
    }
    await page.keyboard.press('Escape');
    await toggle.press('Enter');
    await expect(page.getByTestId('labels-full')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('labels-off')).toBeFocused();
    await page.keyboard.press('End');
    await expect(page.getByTestId('labels-wire')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAccessibleName('Labels, Wire codes');
    await expect(labels).toHaveText(['LR-TV', 'LR-L', 'LR-R', 'GYM-AP1', 'LR-GB']);
    await expect(labels.first()).toHaveCSS('font-family', /mono|Menlo/i);
    await toggle.click();
    await expect(page.getByTestId('labels-wire')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('labels-off').click();
    await expect(toggle).toHaveAccessibleName('Labels, Off');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(labels).toHaveCount(0);
  });
});
