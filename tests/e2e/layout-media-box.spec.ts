import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { emptyDoc } from '../../shared/layout/types';
import { emptyMediaBox } from '../../shared/media-box';

test.use({ serviceWorkers: 'block' });

test('pin a box from the designer, review an update and reopen the issued plan at the exact saved version', async ({ page }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([800, 600]).drawText('Living room', { x: 180, y: 260 });
  const body = Buffer.from(await pdf.save());
  let doc = emptyDoc();
  doc.floors.push({ id: 'f', name: 'Main', pageIndex: 0, fileId: 'pdf', widthPt: 800, heightPt: 600,
    rotation: 0, legend: { x: 0, y: 0, visible: false, scale: 1 } });
  doc.devices.push({ id: 'tv', type: 'media_box', label: 'Behind TV', floorId: 'f', x: 380, y: 240, size: 1, rot: 0 });
  const files = [{ id: 'pdf', name: 'Main.pdf', size: body.length, pageCount: 1, status: 'ready' }];
  const user = { id: 'designer', name: 'Designer', role: 'admin', isAdmin: true, access: { layout: 'edit', rackbuilder: 'edit' } };
  const job = { id: 'j', name: 'Portside Residence' };
  const box = { id: 'b', jobId: 'j', name: 'Living room main television and control system media box', version: 2 };
  let version = 1;
  let issued = false;
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/api/auth/state') return route.fulfill({ json: { user } });
    if (path.endsWith('/files/pdf/content')) return route.fulfill({ contentType: 'application/pdf', body });
    if (path === '/api/layout/plans/p') {
      if (route.request().method() === 'PUT') {
        expect(issued).toBe(false);
        doc = route.request().postDataJSON().doc;
        return route.fulfill({ json: { version: ++version } });
      }
      return route.fulfill({ json: { id: 'p', name: 'Plan', version, issued, doc, files, job } });
    }
    if (path === '/api/rackbuilder/media-boxes') return route.fulfill({ json: [box, { ...box, id: 'bad', jobId: 'elsewhere', name: 'Other job' }] });
    if (path === '/api/rackbuilder/media-boxes/b') {
      const v = Number(url.searchParams.get('version'));
      const drawing = emptyMediaBox({ id: 'pro', name: 'Strong ' + v, width: 14.25, height: 20, depth: 3.9 });
      return route.fulfill({ json: { ...box, viewingVersion: v, doc: drawing } });
    }
    return route.fulfill({ json: [] });
  });
  const panel = page.getByTestId('plan-media-box');
  await page.goto('/layout/plans/p?deviceId=tv&mediaBoxId=b&mediaBoxVersion=2');
  await expect(panel).not.toContainText('Other job');
  const linkBox = panel.getByRole('button', { name: 'Link ' + box.name + ' · v2' });
  await expect(linkBox).toBeVisible();
  await expect.poll(() => panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await linkBox.click();
  await expect(panel).toContainText('Strong 2');
  await expect(panel.locator('svg').first()).toBeVisible();
  await expect.poll(() => doc.devices[0].mediaBoxVersion).toBe(2);
  expect(doc.devices[0].mediaBoxId).toBe('b');
  box.version = 3;
  await page.reload();
  await expect(panel).toContainText('Strong 2');
  await panel.getByRole('button', { name: 'Use latest version · v3' }).click();
  await expect.poll(() => doc.devices[0].mediaBoxVersion).toBe(3);
  issued = true;
  box.version = 4;
  await page.reload();
  await expect(panel).toContainText('Strong 3');
  await expect(panel.getByRole('link', { name: 'View layout' })).toHaveAttribute('href', /media-boxes\/b\?.*version=3$/);
  await expect(panel.getByRole('button')).toHaveCount(0);
});
