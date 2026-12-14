// Photos in the browser (docs/features/photos.md, PHO-xxx): a technician takes photos on a job (file input with a
// test JPEG carrying EXIF time and GPS), captions and tags one, marks it up with a few strokes and saves; the
// customer's Photos tab with its job filter; the Photos page with filters, selection and the zip link; the global
// "Take photos" picker. Runs on desktop and phone (same database, one after the other).
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { PASSWORD } from './users';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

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

/** A phone-sized JPEG (3000 × 2000) with the EXIF time and GPS a phone camera writes. */
async function testJpeg(color: { r: number; g: number; b: number }) {
  return sharp({ create: { width: 3000, height: 2000, channels: 3, background: color } })
    .withExif({ IFD0: { Make: 'Test' }, IFD2: { DateTimeOriginal: '2026:12:01 09:30:00', OffsetTimeOriginal: '-05:00' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '40/1 2/1 30/1', GPSLongitudeRef: 'W', GPSLongitude: '75/1 18/1 0/1' } })
    .jpeg({ quality: 90 }).toBuffer();
}

test('a technician takes photos on a job, captions and tags one, and marks it up', async ({ page }, info) => {
  const caption = `Rack wall before drywall ${info.project.name}`;
  await login(page, 'tech@e2e.test');
  const job = await theater(page);
  await page.goto(`/projects/${job.id}`);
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

  // Open it full screen: caption and tag inline, the map link from GPS.
  await page.getByTestId(`photo-tile-${newest.id}`).click();
  const viewer = page.getByTestId('photo-viewer');
  await expect(viewer).toBeVisible();
  await expect(viewer.getByTestId('link-photo-map')).toHaveAttribute('href', /40\.04/);
  await viewer.getByTestId('input-photo-caption').fill(caption);
  await viewer.getByTestId('input-photo-caption').press('Enter');
  await expect(page.getByText('Caption saved').first()).toBeVisible();
  await viewer.getByTestId('input-photo-tag').fill('Rough-in');
  await viewer.getByTestId('button-add-tag').click();
  await expect(viewer.getByTestId('tag-rough-in')).toBeVisible();

  // Swipe or arrow to the next photo and back.
  const position = viewer.getByTestId('text-viewer-position');
  const at = await position.textContent();
  const [first, second] = (await viewer.getByTestId('button-next-photo').isEnabled()) ? ['button-next-photo', 'button-prev-photo'] : ['button-prev-photo', 'button-next-photo'];
  await viewer.getByTestId(first).click();
  await expect(position).not.toHaveText(at!);
  await viewer.getByTestId(second).click();
  await expect(position).toHaveText(at!);

  // Mark up: a pen stroke, an arrow and a box in red, then save.
  await viewer.getByTestId('button-markup').click();
  const editor = page.getByTestId('markup-editor');
  const canvas = editor.getByTestId('markup-canvas');
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  const stroke = async (x1: number, y1: number, x2: number, y2: number) => {
    await page.mouse.move(box.x + box.width * x1, box.y + box.height * y1);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * ((x1 + x2) / 2), box.y + box.height * ((y1 + y2) / 2), { steps: 4 });
    await page.mouse.move(box.x + box.width * x2, box.y + box.height * y2, { steps: 4 });
    await page.mouse.up();
  };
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
  await viewer.getByTestId('button-close-viewer').click();
  await expect(page.getByTestId(`photo-tile-${newest.id}`)).toContainText(caption);

  // The original is untouched; the drawing is kept as shapes to edit again.
  const detail = await (await page.request.get(`/api/photos/${newest.id}`)).json();
  expect(detail.markup.shapes.map((s: { t: string }) => s.t)).toEqual(['pen', 'arrow', 'rect']);
  expect(detail.hasMarkup).toBe(true);
  const original = await page.request.get(detail.urls.original);
  expect((await original.body()).length).toBeGreaterThan(10_000);
  // No prices anywhere in Photos.
  expect(JSON.stringify(list)).not.toMatch(/price|cents/i);
  await noSideScroll(page);
});

test('the customer’s Photos tab shows every job’s photos with a job filter; the Photos page filters and selects', async ({ page }, info) => {
  await login(page, 'pm@e2e.test');
  const job = await theater(page);
  await page.goto(`/customers/${job.customerId}`);
  await page.getByTestId('tab-photos').click();
  await expect(page.getByTestId('tab-content-photos')).toBeVisible();
  await expect(page.getByTestId(`filter-job-${job.id}`)).toBeVisible();
  await page.getByTestId(`filter-job-${job.id}`).click();
  await expect(page.locator('[data-testid^="photo-tile-"]').first()).toBeVisible();
  await noSideScroll(page);

  // The customer's camera button asks which job first (or none); the photo lands on the customer with no job.
  await page.getByTestId('customer-quick-actions').getByTestId('button-take-photos').click();
  const dialog = page.getByTestId('dialog-take-photos');
  await expect(dialog.getByTestId(`pick-job-${job.id}`)).toBeVisible();
  await dialog.getByTestId('pick-no-job').click();
  await dialog.getByTestId('input-photo-library').setInputFiles({ name: 'site.jpg', mimeType: 'image/jpeg', buffer: await testJpeg({ r: 20, g: 160, b: 60 }) });
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('filter-job-none')).toBeVisible({ timeout: 30_000 });

  // The Photos page: filter by tag and by person, search captions, select and download a zip.
  await page.goto('/photos');
  await expect(page.getByTestId('text-page-title')).toHaveText('Photos');
  // Phones fold the filters behind a "Filters" button.
  if (await page.getByTestId('button-photo-filters').isVisible()) await page.getByTestId('button-photo-filters').click();
  await page.getByTestId('select-photo-tag').selectOption('rough-in');
  const tiles = page.locator('[data-testid^="photo-tile-"]');
  await expect(tiles.first()).toBeVisible();
  const tagged = await tiles.count();
  expect(tagged).toBeGreaterThanOrEqual(1);
  await page.getByTestId('input-photo-search').fill(`before drywall ${info.project.name}`);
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
  const href = await page.getByTestId('button-download-zip').getAttribute('href');
  expect(href).toMatch(/^\/api\/photos\/zip\?ids=[0-9a-f-]{36},[0-9a-f-]{36}$/);
  const zip = await page.request.get(href!);
  expect(zip.headers()['content-type']).toBe('application/zip');
  await noSideScroll(page);

  // The global "Take photos": recent jobs on top, then search; it uploads to the chosen job.
  await page.getByTestId('button-select-photos').click();
  await page.locator('[data-page-header]').getByTestId('button-take-photos').click();
  const pick = page.getByTestId('dialog-take-photos');
  await pick.getByTestId('input-job-search').fill('Theater');
  await pick.getByTestId(`pick-job-${job.id}`).click();
  await expect(pick.getByTestId('button-open-camera')).toBeVisible();
  const count = Number((await page.getByTestId('text-photo-count').textContent())!.split(' ')[0]);
  await pick.getByTestId('input-photo-camera').setInputFiles({ name: 'more.jpg', mimeType: 'image/jpeg', buffer: await testJpeg({ r: 90, g: 90, b: 90 }) });
  await expect(page.getByTestId('text-photo-count')).toHaveText(`${count + 1} photos`, { timeout: 30_000 });
});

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
  await page.goto('/photos');
  await page.getByTestId('toggle-deleted-photos').click();
  await page.locator('[data-testid^="photo-tile-"]').first().click();
  await page.getByTestId('button-restore-photo').click();
  await expect(page.getByText('Photo restored').first()).toBeVisible();
});
