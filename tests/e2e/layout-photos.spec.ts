import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { emptyDoc } from '../../shared/layout/types';

test.use({ serviceWorkers: 'block' });

test('a marker links a private job photo, shows markup first and unlinks without deleting it', async ({ page, isMobile }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([800, 600]).drawText('Office');
  const body = Buffer.from(await pdf.save());
  let doc = emptyDoc(), version = 1;
  doc.floors.push({ id: 'main', name: 'Main', fileId: 'pdf', pageIndex: 0, widthPt: 800, heightPt: 600,
    rotation: 0, legend: { x: 15, y: 15, scale: 1, visible: false } });
  doc.devices.push({ id: 'one', floorId: 'main', type: 'tv', label: 'TV - Office', x: 400, y: 300, rot: 0, size: 2 });
  const files = [{ id: 'pdf', name: 'Main.pdf', size: body.length, pageCount: 1, status: 'ready' }];
  const user = { id: 'pm', name: 'Designer', role: 'project_manager', isAdmin: false,
    access: { layout: 'edit', photos: 'manage', crm: 'view' } };
  const caption = 'OfficeTVWallNorthElevationBeforeInstallationCablePathAndBlockingReference';
  const photo = { id: 'photo', jobId: 'office', caption, tags: [], hasMarkup: true, canEdit: true,
    takenAt: '2026-08-12T15:00:00Z', urls: { thumb: '/api/image/base', original: '/api/image/base', display: '/api/image/base', annotated: '/api/image/tape' } };
  const deleted: string[] = [];
  await page.route('**/api/**', route => {
    const request = route.request();
    const { pathname: path, searchParams } = new URL(request.url());
    if (request.method() === 'DELETE') deleted.push(path);
    if (path === '/api/auth/state') return route.fulfill({ json: { user } });
    if (path === '/api/layout/plans/p/files/pdf/content') return route.fulfill({ contentType: 'application/pdf', body });
    if (path === '/api/layout/plans/p') {
      if (request.method() === 'PUT') {
        doc = request.postDataJSON().doc;
        version++;
      }
      return route.fulfill({ json: { id: 'p', name: 'Plan', version, doc, files, job: { id: 'office', name: 'Office' } } });
    }
    if (path === '/api/layout/plans/p/photos') return route.fulfill({ json: { jobId: 'office', issued: false,
      photos: searchParams.get('ids') === photo.id ? [photo] : [] } });
    if (path === '/api/photos' && searchParams.get('jobId') === 'office') return route.fulfill({ json: { photos: [photo], total: 1 } });
    if (path === '/api/photos/photo') return route.fulfill({ json: { ...photo, markup: null } });
    if (path.startsWith('/api/image/')) return route.fulfill({ contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="#ded7c9"/>' +
        '<path d="M0 360H600V400H0Z" fill="#866b54"/><path d="M150 355V130H425V355" fill="none" stroke="#fff" stroke-width="15"/>' +
        (path.endsWith('tape') ? '<rect x="200" y="160" width="165" height="105" fill="none" stroke="#145be7" stroke-width="8"/>' : '') + '</svg>' });
    return route.fulfill({ json: [] });
  });
  const id = (name: string) => page.getByTestId(name);
  const capture = async (state: string) => {
    if (process.env.PLAN_PHOTO_SHOTS) await page.screenshot({ animations: 'disabled', path: process.env.PLAN_PHOTO_SHOTS + '/' + (isMobile ? 'phone-' : 'desktop-') + state + '.png' });
  };
  const openDevice = async () => {
    await page.goto('/layout/plans/p');
    await id('plan-device').click();
    if (isMobile && !doc.devices[0].photoIds?.length) await id('button-card-details').click();
  };
  await openDevice();
  await id('plan-link-photo').click();
  const tile = page.getByRole('button', { name: 'Photo 1 · ' + caption });
  await tile.click();
  await expect(tile).toHaveAttribute('aria-pressed', 'true');
  await capture('picker');
  await id('link-plan-photos').click();
  await expect.poll(() => doc.devices[0].photoIds).toEqual(['photo']);
  await openDevice();
  const preview = page.getByRole('button', { name: 'View photo 1 · ' + caption });
  await preview.scrollIntoViewIfNeeded();
  await capture('linked');
  await preview.click();
  await expect(id('img-photo-full')).toHaveAttribute('src', '/api/image/tape');
  await expect(id('button-delete-photo')).toHaveCount(0);
  await expect(id('img-photo-full')).toHaveCSS('opacity', '1');
  const viewer = id('photo-viewer');
  const label = viewer.getByText(caption, { exact: true });
  await expect(label).toBeVisible();
  expect(await label.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const center = (await id('text-viewer-date').boundingBox())!;
  const bounds = (await viewer.boundingBox())!;
  expect(Math.abs(center.x + center.width / 2 - (bounds.x + bounds.width / 2))).toBeLessThanOrEqual(1);
  await capture('viewer');
  await id('button-show-original').click();
  await expect(id('img-photo-full')).toHaveAttribute('src', '/api/image/base');
  await id('button-markup').click();
  await expect(id('markup-stage')).toBeVisible();
  await id('button-markup-cancel').click();
  await id('button-close-viewer').click();
  await expect(preview).toBeVisible();
  await page.getByRole('button', { name: 'Unlink photo 1' }).click();
  await id('button-confirm').click();
  await expect.poll(() => doc.devices[0].photoIds).toBeUndefined();
  if (!isMobile) {
    await id('button-undo').click();
    await expect.poll(() => doc.devices[0].photoIds).toEqual(['photo']);
    await id('button-redo').click();
    await expect.poll(() => doc.devices[0].photoIds).toBeUndefined();
  }
  expect(deleted).toEqual([]);
});
