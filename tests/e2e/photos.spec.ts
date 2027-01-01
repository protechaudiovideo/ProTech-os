import { revealCrmControl } from './crm-sections';
// Photos in the browser (docs/features/photos.md, PHO-xxx): a technician takes photos on a job (file input with a
// test JPEG carrying EXIF time and GPS), opens one in the full-screen viewer (swipe, info sheet, caption, tag chips),
// marks it up with a few strokes, then crops and turns it, and saves; swipe down closes the viewer. The customer's
// Photos tab with its job filter; the Photos home organised by project (search, scope, a project's page with its
// tag albums); All photos with filters, selection and saving; the global "Take photos" picker. Runs on desktop
// and phone (same database, one after the other).
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { DEVICES } from '../../shared/layout/devices';
import { frameHeader, MARKUP_WIDTHS } from '../../shared/photos';
import { login } from './login';

async function logout(page: Page) {
  await page.request.post('/api/auth/logout', { headers: { Origin: new URL(page.url()).origin } });
  await page.context().clearCookies();
}

async function theater(page: Page) {
  const res = await page.request.get('/api/crm/projects?q=Theater&status=all');
  const p = ((await res.json()).items as Array<{ id: string; name: string; customerId: string }>).find((x) => x.name === 'Theater')!;
  return p;
}

async function noSideScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

/** Drags across the viewer's stage (a swipe; the mouse drives the same pointer events as a finger). */
async function swipe(page: Page, dx: number, dy: number) {
  const box = (await page.getByTestId('photo-viewer-stage').boundingBox())!;
  const x = box.x + box.width / 2; const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 5 });
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
}

/** A phone-sized JPEG (3000 × 2000) with the EXIF time and GPS a phone camera writes. */
async function testJpeg(color: { r: number; g: number; b: number }) {
  return sharp({ create: { width: 3000, height: 2000, channels: 3, background: color } })
    .withExif({ IFD0: { Make: 'Test' }, IFD2: { DateTimeOriginal: '2026:12:01 09:30:00', OffsetTimeOriginal: '-05:00' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '40/1 2/1 30/1', GPSLongitudeRef: 'W', GPSLongitude: '75/1 18/1 0/1' } })
    .jpeg({ quality: 90 }).toBuffer();
}

test('a technician takes photos on a job, captions and tags one, and marks it up', async ({ page, isMobile, browserName }, info) => {
  test.setTimeout(60_000);
  const caption = `Rack wall before drywall ${info.project.name}`;
  await login(page, 'tech@e2e.test');
  const job = await theater(page);
  await page.goto(`/projects/${job.id}`);
  await revealCrmControl(page, 'tab-job-photos');
  await page.getByTestId('tab-job-photos').click();
  await expect(page.getByTestId('tab-content-photos')).toBeVisible();
  const before = Number((await page.getByTestId('text-photo-count').textContent())!.split(' ')[0]);

  // The camera input (capture="environment") takes several photos at once; they are resized here and uploaded.
  const camera = page.getByTestId('tab-content-photos').getByTestId('input-photo-camera');
  await expect(camera).toHaveAttribute('capture', 'environment');
  await camera.setInputFiles([
    { name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: await testJpeg({ r: 30, g: 90, b: 160 }) },
    { name: 'IMG_0002.jpg', mimeType: 'image/jpeg', buffer: await testJpeg({ r: 160, g: 90, b: 30 }) },
  ]);
  await expect(page.getByTestId('text-photo-count')).toHaveText(`${before + 2} photos`, { timeout: 30_000 });
  await expect(page.getByTestId('upload-dock')).toHaveCount(0);
  // The EXIF day groups them (Dec 1, 2026), and the server got all three copies, made in the browser.
  const list = await (await page.request.get(`/api/photos?jobId=${job.id}&limit=200`)).json();
  const mine = list.photos.filter((p: { takenByName: string; caption: string | null }) => p.takenByName === 'Terry Tech' && !p.caption);
  expect(mine.length).toBeGreaterThanOrEqual(2);
  const newest = mine[0];
  expect(newest.takenAt).toBe('2026-12-01T14:30:00.000Z');
  expect(newest.lat).toBeCloseTo(40.0417, 3);
  expect(newest.width).toBe(2560);
  const thumb = await page.request.get(newest.urls.thumb);
  expect(thumb.headers()['content-type']).toBe('image/jpeg');
  expect((await thumb.body()).length).toBeLessThan(80_000);

  // Open it full screen: a black viewer over everything, the page behind cannot scroll.
  await page.getByTestId(`photo-tile-${newest.id}`).click();
  const viewer = page.getByTestId('photo-viewer');
  await expect(viewer).toBeVisible();
  // The transient acknowledgement must not cover the viewer or markup picker.
  await expect(page.getByText('2 photos uploading', { exact: true })).toBeHidden({ timeout: 1500 });
  const vbox = (await viewer.boundingBox())!;
  expect(vbox.height).toBeGreaterThanOrEqual(page.viewportSize()!.height - 1);
  expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).toBe('hidden');
  // Hidden viewer actions must not receive a keystroke after a tap.
  const closeViewer = viewer.getByTestId('button-close-viewer');
  const infoButton = viewer.getByTestId('button-photo-info');
  await viewer.getByTestId('photo-viewer-stage').click();
  await expect(closeViewer.locator('xpath=ancestor::*[@inert]')).toHaveCount(1);
  await expect(infoButton.locator('xpath=ancestor::*[@inert]')).toHaveCount(1);
  await page.keyboard.press('Tab');
  await expect(closeViewer).toBeFocused();
  await expect(infoButton.locator('xpath=ancestor::*[@inert]')).toHaveCount(0);
  await closeViewer.press('Tab');
  await expect(viewer.locator('button:focus, a:focus')).toHaveCount(1);
  await expect(closeViewer).not.toBeFocused();
  await infoButton.focus();
  await page.keyboard.press('Enter');
  await expect(viewer.getByTestId('button-close-info')).toBeFocused();
  await expect(infoButton.locator('xpath=ancestor::*[@inert]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(infoButton).toBeFocused();
  // The info sheet: caption, tags as small chips with an add-a-tag chip, the map link from GPS.
  await viewer.getByTestId('button-photo-info').click();
  const sheet = viewer.getByTestId('photo-details');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('link-photo-map')).toHaveAttribute('href', /40\.04/);
  await sheet.getByTestId('input-photo-caption').fill(caption);
  await sheet.getByTestId('input-photo-caption').press('Enter');
  await expect(page.getByText('Caption saved').first()).toBeVisible();
  await sheet.getByTestId('input-photo-tag').fill('Rough-in');
  await sheet.getByTestId('button-add-tag').click();
  const chip = sheet.getByTestId('tag-rough-in');
  await expect(chip).toBeVisible();
  expect((await chip.boundingBox())!.height).toBeLessThanOrEqual(32); // a small chip, not a big box
  await sheet.getByTestId('input-photo-tag').fill('wall');
  await sheet.getByTestId('input-photo-tag').press('Enter');
  await expect(sheet.getByTestId('tag-wall')).toBeVisible();
  await sheet.getByRole('button', { name: 'Remove tag wall' }).click();
  await expect(sheet.getByTestId('tag-wall')).toHaveCount(0);
  await viewer.getByTestId('button-close-info').click();
  await expect(sheet).toHaveCount(0);
  await expect(viewer.getByTestId('text-viewer-caption')).toHaveText(caption);

  // Swipe to the next photo and back (arrow keys too on a keyboard).
  const position = viewer.getByTestId('text-viewer-position');
  const at = (await position.textContent())!;
  const [i, n] = at.split(' of ').map(Number) as [number, number];
  expect(n).toBeGreaterThanOrEqual(2);
  const towardOther = i < n ? -220 : 220;
  await swipe(page, towardOther, 0);
  await expect(position).not.toHaveText(at);
  await swipe(page, -towardOther, 0);
  await expect(position).toHaveText(at);
  await page.keyboard.press(i < n ? 'ArrowRight' : 'ArrowLeft');
  await expect(position).not.toHaveText(at);
  await page.keyboard.press(i < n ? 'ArrowLeft' : 'ArrowRight');
  await expect(position).toHaveText(at);
  // Double-tap zooms in, again zooms out.
  const stage = viewer.getByTestId('photo-viewer-stage');
  await stage.dblclick({ position: { x: 150, y: 300 } });
  await expect(stage).toHaveAttribute('data-zoomed', 'true');
  await stage.dblclick({ position: { x: 150, y: 300 } });
  await expect(stage).not.toHaveAttribute('data-zoomed', 'true');

  // Mark up: a pen stroke, an arrow and a box in red, then save.
  await viewer.getByTestId('button-markup').click();
  const editor = page.getByTestId('markup-editor');
  const canvas = editor.getByTestId('markup-canvas');
  await expect(canvas).toBeVisible();
  const stroke = async (x1: number, y1: number, x2: number, y2: number) => {
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width * x1, box.y + box.height * y1);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * ((x1 + x2) / 2), box.y + box.height * ((y1 + y2) / 2), { steps: 4 });
    await page.mouse.move(box.x + box.width * x2, box.y + box.height * y2, { steps: 4 });
    await page.mouse.up();
  };
  await stroke(0.1, 0.1, 0.4, 0.3); // No tool selected initially. A drag cannot add a mark.
  await expect(canvas).toHaveAttribute('data-shapes', '0');
  await editor.getByTestId('tool-pen').click();
  await stroke(0.1, 0.1, 0.4, 0.3);
  await editor.getByTestId('tool-arrow').click();
  await stroke(0.5, 0.5, 0.8, 0.6);
  await editor.getByTestId('tool-rect').click();
  await editor.getByTestId('color-3').click();
  await stroke(0.2, 0.6, 0.4, 0.9);
  await expect(canvas).toHaveAttribute('data-shapes', '3');
  await editor.getByTestId('button-markup-undo').click();
  await expect(canvas).toHaveAttribute('data-shapes', '2');
  await editor.getByTestId('button-markup-redo').click();
  await expect(canvas).toHaveAttribute('data-shapes', '3');
  await editor.getByTestId('button-markup-save').click();
  await expect(editor).toHaveCount(0);
  await expect(viewer.getByTestId('img-photo-full')).toHaveAttribute('data-variant', 'annotated');
  await viewer.getByTestId('button-show-original').click();
  await expect(viewer.getByTestId('img-photo-full')).toHaveAttribute('data-variant', 'display');
  await noSideScroll(page);
  // The drawing is kept as shapes to edit again.
  let detail = await (await page.request.get(`/api/photos/${newest.id}`)).json();
  expect(detail.markup.shapes.map((s: { t: string }) => s.t)).toEqual(['pen', 'arrow', 'rect']);
  expect(detail.hasMarkup).toBe(true);
  // Before and after, side by side under a handle.
  await viewer.getByTestId('button-show-original').click(); // back to the marked-up copy
  await viewer.getByTestId('button-compare').click();
  await expect(viewer.getByTestId('photo-compare')).toBeVisible();
  await viewer.getByTestId('button-compare-done').click();

  // Crop and turn: a quarter turn to the left, the box pulled in from a corner; the shapes move with the photo.
  await viewer.getByTestId('button-markup').click();
  await expect(canvas).toHaveAttribute('data-shapes', '3');
  await editor.getByTestId('tool-crop').click();
  await editor.getByTestId('button-rotate').click();
  const handle = (await editor.getByTestId('crop-handle-se').boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x - 40, handle.y - 60, { steps: 6 });
  await page.mouse.up();
  await editor.getByTestId('button-crop-done').click();
  await expect(editor.getByTestId('markup-stage')).toHaveAttribute('data-rotate', '270');
  await expect(editor.getByTestId('markup-stage')).toHaveAttribute('data-cropped', 'true');
  await editor.getByTestId('button-markup-save').click();
  await expect(editor).toHaveCount(0);
  detail = await (await page.request.get(`/api/photos/${newest.id}`)).json();
  expect(detail.markup).toMatchObject({ v: 2, rotate: 270 });
  expect(detail.markup.crop.w).toBeLessThan(1);
  expect(detail.markup.shapes).toHaveLength(3);

  // Multiline text, highlighting and Floorplan icons stay editable after saving.
  const savedNotice = page.getByText('Markup saved', { exact: true }).first();
  await expect(savedNotice).toBeVisible();
  await viewer.getByTestId('button-markup').click();
  // Reopening immediately must free the canvas before the previous toast's normal expiry.
  await expect(savedNotice).toBeHidden({ timeout: 1_500 });
  await expect(canvas).toHaveAttribute('data-shapes', '3');
  page.once('dialog', d => d.accept());
  await editor.getByTestId('button-markup-clear').click();
  const tap = async (x: number, y: number) => {
    const { width, height } = (await canvas.boundingBox())!;
    await canvas.click({ position: { x: width * x, y: height * y } });
  };
  const textTool = editor.getByTestId('tool-text');
  await textTool.click();
  await expect(textTool).toHaveAttribute('aria-pressed', 'true');
  await textTool.click();
  await expect(textTool).toHaveAttribute('aria-pressed', 'false');
  await textTool.click();
  const beforeTyping = await canvas.boundingBox();
  await tap(0.1, 0.12);
  const input = editor.getByTestId('input-markup-text');
  const viewport = page.viewportSize()!;
  // Simulate the loss of layout height on browsers that resize for the keyboard.
  await page.setViewportSize({ ...viewport, height: Math.round(viewport.height * 0.6) });
  await input.fill('Rack');
  await input.press('Enter');
  await input.pressSequentially('Wall');
  await expect(input).toHaveValue('Rack\nWall');
  expect(await canvas.boundingBox()).toEqual(beforeTyping);
  await page.setViewportSize(viewport);
  await editor.getByTestId('button-markup-text-add').click();
  await expect(textTool).toHaveAttribute('aria-pressed', 'false');
  await stroke(0.14, 0.14, 0.26, 0.26);
  await editor.getByTestId('button-markup-larger').click();
  await editor.getByTestId('button-markup-rotate-right').click();
  await editor.getByTestId('button-markup-done').click();

  const highlighter = editor.getByTestId('tool-highlighter');
  await highlighter.click();
  await stroke(0.15, 0.8, 0.85, 0.8);
  await highlighter.click();
  await editor.getByTestId('tool-icons').click();
  const picker = page.getByTestId('markup-icon-picker');
  await expect(picker.locator('button[data-testid^="markup-icon-"]')).toHaveCount(DEVICES.length);
  await picker.getByTestId('input-markup-icon-search').fill('tv');
  await expect(picker.getByTestId('markup-icon-ceiling_speaker')).toHaveCount(0);
  await picker.getByTestId('markup-icon-tv').click();
  await editor.getByTestId('button-markup-smaller').click();
  await editor.getByTestId('button-markup-label-larger').click();
  await editor.getByTestId('button-markup-save').click();
  await expect(editor).toHaveCount(0);
  detail = await (await page.request.get(`/api/photos/${newest.id}`)).json();
  expect(detail.markup.shapes).toMatchObject([
    { t: 'text', text: 'Rack\nWall' }, { t: 'highlighter' }, { t: 'icon', key: 'tv' },
  ]);
  let [label, highlight, icon] = detail.markup.shapes;
  expect(icon.labelScale).toBeGreaterThan(1);
  expect(label.x).toBeGreaterThan(0.16);
  expect(label.y).toBeGreaterThan(0.18);
  expect(label.w).toBeGreaterThan(MARKUP_WIDTHS[1]);
  expect(label.angle).toBeGreaterThan(0);

  await viewer.getByTestId('button-markup').click();
  await expect(canvas).toHaveAttribute('data-shapes', '3');
  if (isMobile && browserName === 'chromium') {
    // Both fingers start on blank pixels. The selection at gesture start owns the whole pinch.
    const session = await page.context().newCDPSession(page);
    const photo = editor.getByTestId('markup-stage');
    const view = () => photo.evaluate(el => {
      const m = new DOMMatrix(getComputedStyle(el).transform);
      return { zoom: Math.hypot(m.a, m.b), angle: Math.atan2(m.b, m.a) * 180 / Math.PI, x: m.e, y: m.f };
    });
    const originalView = await view();
    const box = (await canvas.boundingBox())!;
    const fingers = (scale: number, angle: number) => [1, -1].map((side, id) => ({
      id, x: box.x + box.width * (0.5 + side * 0.2 * scale * Math.cos(angle)),
      y: box.y + box.height / 2 + side * 0.2 * box.width * scale * Math.sin(angle),
    }));
    const pinchAndTwist = async () => {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(1, 0) });
      for (const t of [0.5, 1]) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(1 + 0.5 * t, t * Math.PI / 6) });
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };

    await tap(label.x + 0.06, label.y + 0.05);
    await pinchAndTwist();
    expect(await view()).toEqual(originalView);
    const undo = editor.getByTestId('button-markup-undo');
    await undo.click();
    await expect(undo).toBeDisabled(); // All the movement was a single edit.
    await editor.getByTestId('button-markup-redo').click();
    await tap(icon.x, icon.y);
    await pinchAndTwist();
    expect(await view()).toEqual(originalView);
    await editor.getByTestId('button-markup-done').click();

    await pinchAndTwist();
    await expect.poll(async () => (await view()).zoom).toBeCloseTo(1.5, 1);
    expect((await view()).angle).toBeCloseTo(30, 0);
    await editor.getByTestId('button-markup-fit').click();
    await expect.poll(view).toEqual(originalView);
    await session.detach();

    await editor.getByTestId('button-markup-save').click();
    await expect(editor).toHaveCount(0);
    detail = await (await page.request.get(`/api/photos/${newest.id}`)).json();
    expect(detail.markup.rotate).toBe(270);
    const [newLabel, sameHighlight, newIcon] = detail.markup.shapes;
    expect(sameHighlight).toEqual(highlight);
    expect(newIcon.labelScale).toBe(icon.labelScale);
    for (const [prior, changed] of [[label, newLabel], [icon, newIcon]]) {
      expect(changed.w / prior.w).toBeCloseTo(1.5, 1);
      expect(changed.angle - (prior.angle ?? 0)).toBeCloseTo(30, 0);
    }
    label = newLabel;
    icon = newIcon;
    await viewer.getByTestId('button-markup').click();
    await expect(canvas).toHaveAttribute('data-shapes', '3');
  }
  const highlightAlpha = () => canvas.evaluate((c: HTMLCanvasElement) =>
    c.getContext('2d')!.getImageData(0.5 * c.width, 0.8 * c.height, 1, 1).data[3]);
  await expect.poll(highlightAlpha).toBeGreaterThan(0);
  expect(await highlightAlpha()).toBeLessThan(255);
  await tap(0.5, 0.8);
  await editor.getByTestId('button-markup-delete').click();
  await expect(canvas).toHaveAttribute('data-shapes', '2');
  await expect.poll(highlightAlpha).toBe(0);
  await editor.getByTestId('button-markup-undo').click();
  await expect(canvas).toHaveAttribute('data-shapes', '3');
  await tap(label.x + 0.06, label.y + 0.05);
  await editor.getByTestId('button-markup-delete').click();
  await tap(icon.x, icon.y);
  await editor.getByTestId('button-markup-larger').click();
  await editor.getByTestId('button-markup-save').click();
  await expect(editor).toHaveCount(0);
  detail = await (await page.request.get(`/api/photos/${newest.id}`)).json();
  expect(detail.markup.shapes).toMatchObject([highlight, { t: 'icon', key: 'tv' }]);
  expect(detail.markup.shapes[1].w).toBeGreaterThan(icon.w);

  // Swipe down closes the viewer; the tile carries the caption.
  await swipe(page, 0, 260);
  await expect(viewer).toHaveCount(0);
  await expect(page.getByTestId(`photo-tile-${newest.id}`)).toHaveAttribute('title', caption);

  const original = await page.request.get(detail.urls.original);
  expect((await original.body()).length).toBeGreaterThan(10_000);
  // No prices anywhere in Photos.
  expect(JSON.stringify(list)).not.toMatch(/price|cents/i);
  await noSideScroll(page);
});

test('site import is native-only, uses one destination and refreshes photos on completion', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  const job = await theater(page);
  const site = page.getByTestId('button-import-site');
  await page.goto(`/projects/${job.id}?tab=photos`);
  await expect(page.getByTestId('take-photos')).toBeVisible();
  await expect(site).toHaveCount(0);

  // Simulate only the iPhone app's capability marker and completion event, never a library read.
  await page.addInitScript(() => {
    const enable = () => { document.documentElement.dataset.photoImport = '1'; };
    if (document.documentElement) enable();
    else document.addEventListener('readystatechange', enable, { once: true });
  });
  await page.reload();
  await expect(site).toHaveAttribute('data-site-job', job.id);
  await expect(site).not.toHaveAttribute('data-site-customer');
  await expect(page.getByTestId('text-photo-count')).toBeVisible();
  await noSideScroll(page);
  const refreshed = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/photos' && url.searchParams.get('jobId') === job.id && response.ok();
  });
  await page.evaluate(() => window.dispatchEvent(new Event('protech:site-imported')));
  await refreshed;

  await page.goto(`/customers/${job.customerId}`);
  const actions = page.getByTestId('customer-quick-actions');
  await expect(actions).toBeVisible();
  const more = actions.getByTestId('crm-more-actions');
  if (await more.isVisible()) await more.click();
  await actions.getByTestId('button-take-photos').click();
  const dialog = page.getByTestId('dialog-take-photos');
  await expect(dialog.getByTestId('pick-no-job')).toBeVisible();
  await expect(site).toHaveCount(0);
  await dialog.getByTestId(`pick-job-${job.id}`).click();
  await expect(site).toHaveAttribute('data-site-job', job.id);
  await expect(site).not.toHaveAttribute('data-site-customer');
  await dialog.getByTestId('button-change-job').click();
  await dialog.getByTestId('pick-no-job').click();
  await expect(site).toHaveAttribute('data-site-customer', job.customerId);
  await expect(site).not.toHaveAttribute('data-site-job');
  await noSideScroll(page);
  await page.evaluate(() => window.dispatchEvent(new Event('protech:site-imported')));
  await expect(dialog).toHaveCount(0);

  await page.goto('/photos');
  await page.getByTestId('button-take-photos').click();
  await dialog.getByTestId('input-job-search').fill('Theater');
  await dialog.getByTestId(`pick-job-${job.id}`).click();
  await expect(site).toHaveAttribute('data-site-job', job.id);
  await page.evaluate(() => window.dispatchEvent(new Event('protech:site-interrupted')));
  await expect(dialog).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('protech:site-imported')));
  await expect(page.getByTestId('photo-project-page')).toHaveAttribute('data-project', 'job-' + job.id);
});

test('the customer’s Photos tab shows every job’s photos with a job filter; the Photos page filters and selects', async ({ page }, info) => {
  await login(page, 'pm@e2e.test');
  const job = await theater(page);
  // The selectable pair and caption belong to this test even when run alone.
  const caption = 'Rack cable labels ' + crypto.randomUUID();
  await addFilterPhotos(page, job.id, caption);
  await page.goto(`/customers/${job.customerId}`);
  await revealCrmControl(page, 'tab-photos');
  await page.getByTestId('tab-photos').click();
  await expect(page.getByTestId('tab-content-photos')).toBeVisible();
  const jobFilters = page.getByRole('group', { name: 'Filter photos by job' });
  await expect(jobFilters).toHaveAttribute('data-slot', 'segmented');
  const allJobs = jobFilters.getByTestId('filter-job-all');
  const thisJob = jobFilters.getByTestId(`filter-job-${job.id}`);
  await expect(allJobs).toHaveAttribute('aria-pressed', 'true');
  await thisJob.click();
  await expect(thisJob).toHaveAttribute('aria-pressed', 'true');
  await expect(allJobs).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[data-testid^="photo-tile-"]').first()).toBeVisible();
  await noSideScroll(page);

  // The customer's camera button asks which job first (or none); the photo lands on the customer with no job.
  const quickActions = page.getByTestId('customer-quick-actions');
  const more = quickActions.getByTestId('crm-more-actions');
  if (await more.isVisible()) await more.click();
  await quickActions.getByTestId('button-take-photos').click();
  const dialog = page.getByTestId('dialog-take-photos');
  await expect(dialog.getByTestId(`pick-job-${job.id}`)).toBeVisible();
  await dialog.getByTestId('pick-no-job').click();
  await dialog.getByTestId('input-photo-library').setInputFiles({ name: 'site.jpg', mimeType: 'image/jpeg', buffer: await testJpeg({ r: 20, g: 160, b: 60 }) });
  await expect(dialog).toHaveCount(0);
  const noJob = jobFilters.getByTestId('filter-job-none');
  await expect(noJob).toBeVisible({ timeout: 30_000 });
  await noJob.press('Enter');
  await expect(noJob).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-testid^="photo-tile-"]').first()).toBeVisible();
  await allJobs.press('Space');
  await expect(allJobs).toHaveAttribute('aria-pressed', 'true');
  await expect(jobFilters.locator('[aria-pressed=true]')).toHaveCount(1);

  // Photos opens on Worked with. Both folders belong to the same client with a D-Tools project.
  await page.goto('/photos');
  await expect(page.getByTestId('text-page-title')).toHaveText('Projects');
  const scopes = page.getByRole('group', { name: 'Which projects' }).getByRole('button');
  const phone = (info.project.use as { isMobile?: boolean }).isMobile;
  const workedScope = scopes.first();
  const allScope = scopes.last();
  await expect(scopes).toHaveCount(5);
  await expect(workedScope).toHaveText('Worked with');
  await expect(workedScope).toHaveAttribute('aria-pressed', 'true');
  await expect(allScope).toHaveText('All');
  await expect(allScope).toHaveAttribute('aria-pressed', 'false');
  const row = (key: string) => page.getByTestId(phone ? `project-${key}` : `project-card-${key}`);
  await expect(row(`job-${job.id}`)).toBeVisible();
  await expect(row(`job-${job.id}`)).toContainText('Theater');
  await expect(row(`job-${job.id}`)).toContainText(/\d+ photos/);
  await expect(row(`job-${job.id}`).locator('img')).toHaveAttribute('src', /\/api\/photos\/.+\/image\/thumb/);
  await expect(row(`customer-${job.customerId}`)).toBeVisible();
  // Other clients can legitimately have consultation photos. Check the
  // worked client's two folders against the empty state for that client.
  await page.getByTestId('input-project-search').fill('Smith Residence');
  await page.getByTestId('filter-scope-consultations').click();
  await expect(page.getByTestId('text-no-projects')).toBeVisible();
  await expect(row(`customer-${job.customerId}`)).toHaveCount(0);
  await expect(row(`job-${job.id}`)).toHaveCount(0);
  await page.getByTestId('filter-scope-all').click();
  await expect(allScope).toHaveAttribute('aria-pressed', 'true');
  await expect(workedScope).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('input-project-search').fill('Beach Ave');
  await expect(row(`job-${job.id}`)).toBeVisible();
  await page.getByTestId('input-project-search').fill('no such project anywhere');
  await expect(page.getByTestId('text-no-projects')).toBeVisible();
  await page.getByTestId('button-clear-project-search').click();
  await page.getByTestId('button-project-sort').click();
  await page.getByTestId('sort-name').click();
  await row(`job-${job.id}`).click();
  // The project's page: name, customer and address, its photos by day, its tags as albums.
  await expect(page.getByTestId('text-project-name')).toHaveText('Theater');
  await expect(page.getByTestId('photo-project-page')).toContainText('4 Beach Ave'); // the site, not the billing address
  await expect(page.locator('[data-testid^="photo-day-"]').first()).toBeVisible();
  const all = Number((await page.getByTestId('text-photo-count').textContent())!.split(' ')[0]);
  await page.getByTestId('album-rough-in').click();
  await expect(page.getByTestId('text-photo-count')).not.toHaveText(`${all} photos`);
  await page.getByTestId('album-all').click();
  await expect(page.getByTestId('text-photo-count')).toHaveText(`${all} photos`);
  await noSideScroll(page);
  await page.getByRole('button', { name: 'Go back', exact: true }).click();
  await expect(page.getByTestId('photo-projects')).toBeVisible();

  // All photos: filter by tag and by person, search captions, select and save originals.
  await page.goto('/photos/all');
  await expect(page.getByTestId('text-page-title')).toHaveText('All photos');
  // Phones fold the filters behind a "Filters" button.
  if (await page.getByTestId('button-photo-filters').isVisible()) await page.getByTestId('button-photo-filters').click();
  const order = page.getByTestId('select-photo-order');
  await expect(order).toHaveValue('');
  await order.selectOption('oldest');
  await page.getByTestId('button-clear-photo-filters').click();
  await expect(order).toHaveValue('');
  await page.getByTestId('select-photo-tag').selectOption('rough-in');
  const tiles = page.locator('[data-testid^="photo-tile-"]');
  await expect(tiles.first()).toBeVisible();
  const tagged = await tiles.count();
  expect(tagged).toBeGreaterThanOrEqual(1);
  await page.getByTestId('input-photo-search').fill(caption);
  await expect(tiles).toHaveCount(1);
  await page.getByTestId('button-clear-photo-filters').click();
  const facets = await (await page.request.get('/api/photos/facets')).json();
  await page.getByTestId('select-photo-person').selectOption(facets.people.find((x: { name: string }) => x.name === 'Pat Manager').id);
  await expect(tiles.first()).toBeVisible();
  await page.getByTestId('button-clear-photo-filters').click();
  await page.getByTestId('select-photo-job').selectOption(job.id);
  await page.getByTestId('button-select-photos').click();
  await tiles.first().click();
  await tiles.nth(1).click();
  await expect(page.getByTestId('text-selected-count')).toHaveText('2 selected');
  const save = page.getByTestId('button-save-photos');
  await expect(save).toBeEnabled();
  await expect(page.getByTestId('bar-photo-selection').getByTestId('button-save-photos')).toBeVisible();
  await save.click();
  await expect(page.getByTestId('dialog-save-photos')).toBeVisible();
  await page.keyboard.press('Escape');
  await noSideScroll(page);

  // The global "Take photos": recent jobs on top, then search; it uploads to the chosen job.
  await page.getByTestId('button-select-photos').click();
  const camera = page.getByTestId('button-take-photos');
  await expect(camera).toHaveAccessibleName('Take photos');
  await expect(camera).toHaveText('');
  await expect.poll(() => camera.evaluate(el => el.getBoundingClientRect().width - el.getBoundingClientRect().height)).toBe(0);
  await camera.click();
  const pick = page.getByTestId('dialog-take-photos');
  await pick.getByTestId('input-job-search').fill('Theater');
  await pick.getByTestId(`pick-job-${job.id}`).click();
  await expect(pick.getByTestId('button-open-camera')).toBeVisible();
  const count = Number((await page.getByTestId('text-photo-count').textContent())!.split(' ')[0]);
  await pick.getByTestId('input-photo-camera').setInputFiles({ name: 'more.jpg', mimeType: 'image/jpeg', buffer: await testJpeg({ r: 90, g: 90, b: 90 }) });
  await expect(page.getByTestId('text-photo-count')).toHaveText(`${count + 1} photos`, { timeout: 30_000 });
});

test('a job with no direct photos opens all client photos without reassigning another job’s work', async ({ page, isMobile }) => {
  await login(page, 'pm@e2e.test');
  const job = await theater(page);
  await addFilterPhotos(page, job.id, 'Theater only ' + crypto.randomUUID());
  const clientTotal = (await (await page.request.get(`/api/photos/count?customerId=${job.customerId}`)).json()).count;
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const sibling = crypto.randomUUID();
  try {
    await db.query("insert into core.projects(id,customer_id,name,status) values ($1,$2,'Patio speakers','completed')", [sibling, job.customerId]);
    await page.goto(`/photos/job-${sibling}`);
    await expect(page.getByTestId('photos-all-client')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('text-photo-count')).toHaveText(`${clientTotal} photos`);
    await expect(page.getByTestId('link-project-client')).toHaveAttribute('href', `/customers/${job.customerId}`);
    await page.getByTestId('link-project-job').click();
    await expect(page).toHaveURL(`/projects/${sibling}?tab=photos&photoScope=client`);
    await expect(page.getByTestId('job-display-name')).toHaveText('Patio speakers');
    await expect(page.getByTestId('photos-all-client')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('text-photo-count')).toHaveText(`${clientTotal} photos`);
    await expect(page.locator('[data-testid^="photo-tile-"]').first()).toBeVisible();
    if (!isMobile) await expect(page.getByTestId('tab-job-photos')).toHaveText(`Photos ${clientTotal}`);
    await page.getByTestId('photos-this-job').click();
    await expect(page.getByTestId('photos-this-job')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('No photos assigned to this job yet.')).toBeVisible();
    if (!isMobile) await expect(page.getByTestId('tab-job-photos')).toHaveText('Photos 0');
    await expect(page.getByTestId('link-job-client')).toHaveAttribute('href', `/customers/${job.customerId}`);
    await noSideScroll(page);
    expect((await db.query('select id from core.photos where job_id = $1', [sibling])).rowCount).toBe(0);
  } finally {
    await db.query('delete from core.projects where id = $1', [sibling]);
    await db.end();
  }
});

async function addFilterPhotos(page: Page, jobId: string, caption: string) {
  for (const tagged of [true, false]) {
    const image = await sharp({ create: { width: 320, height: 240, channels: 3,
      background: tagged ? '#2c5078' : '#50884c' } }).jpeg().toBuffer();
    const parts = ['original', 'display', 'thumbnail'].map(name => ({ name, size: image.length, type: 'image/jpeg' }));
    const header = frameHeader({
      clientId: crypto.randomUUID(), jobId, customerId: null, takenAt: null, parts,
      ...(tagged && { caption, tags: ['rough-in'] }),
    });
    const response = await page.request.post('/api/photos/upload', {
      headers: { Origin: new URL(page.url()).origin, 'Content-Type': 'application/octet-stream' },
      data: Buffer.concat([header, image, image, image]),
    });
    expect(response.status()).toBe(201);
    expect((await response.json()).photo.jobId).toEqual(jobId);
  }
}

test('technicians cannot delete; an admin deletes and restores a photo', async ({ page, isMobile }) => {
  await login(page, 'tech@e2e.test');
  const job = await theater(page);
  await page.goto(`/projects/${job.id}?tab=photos`);
  await page.locator('[data-testid^="photo-tile-"]').first().click();
  await expect(page.getByTestId('photo-viewer')).toBeVisible();
  if (isMobile) {
    // D-51: the viewer covers the whole screen, the floating bar included (it stepped aside under the viewer).
    const vh = page.viewportSize()!.height;
    const box = (await page.getByTestId('photo-viewer').boundingBox())!;
    expect([Math.round(box.y), Math.round(box.height)]).toEqual([0, vh]);
    await expect(page.getByTestId('bottom-tab-bar')).toBeHidden();
    const onTop = await page.evaluate(() => {
      const hit = document.elementFromPoint(window.innerWidth / 2, window.innerHeight - 30);
      return !!hit?.closest('[data-testid="photo-viewer"]');
    });
    expect(onTop).toBe(true);
  }
  await expect(page.getByTestId('button-delete-photo')).toHaveCount(0);
  await logout(page);

  await login(page, 'admin@e2e.test');
  await page.goto(`/projects/${job.id}?tab=photos`);
  const count = Number((await page.getByTestId('text-photo-count').textContent())!.split(' ')[0]);
  await page.locator('[data-testid^="photo-tile-"]').first().click();
  page.once('dialog', (d) => d.accept());
  await page.getByTestId('button-delete-photo').click();
  await expect(page.getByTestId('photo-viewer')).toHaveCount(0);
  await expect(page.getByTestId('text-photo-count')).toHaveText(`${count - 1} photo${count - 1 === 1 ? '' : 's'}`);
  await page.goto('/photos/all');
  await page.getByTestId('toggle-deleted-photos').click();
  await page.locator('[data-testid^="photo-tile-"]').first().click();
  await page.getByTestId('button-restore-photo').click();
  await expect(page.getByText('Photo restored').first()).toBeVisible();
});
