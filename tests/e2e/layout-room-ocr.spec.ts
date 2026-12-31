import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { roomOf } from '../../shared/layout/geometry';
import { emptyDoc } from '../../shared/layout/types';

test.use({ serviceWorkers: 'block' });

test('image-only plans import room outlines locally and ignore notes containing room names', async ({ page, baseURL }) => {
  // The only PDF content is a bitmap. No text or vector coordinates are available to the importer.
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 1600;
    c.height = 1200;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.lineWidth = 6;
    ctx.strokeRect(100, 100, 700, 860);
    ctx.strokeRect(800, 100, 700, 860);
    ctx.font = 'bold 32px Arial';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'black';
    ctx.fillText('KITCHEN', 450, 530);
    ctx.fillText('OFFICE', 1150, 530);
    ctx.fillText('SEE BEDROOM ELEVATION', 800, 1100);
    return c.toDataURL();
  });
  const pdf = await PDFDocument.create();
  const bitmap = await pdf.embedPng(png);
  pdf.addPage([800, 600]).drawImage(bitmap, { x: 0, y: 0, width: 800, height: 600 });
  const body = Buffer.from(await pdf.save());
  const file = { id: 'pdf', name: 'Scan.pdf', size: body.length, pageCount: 1, status: 'ready' };
  const user = { id: 'staff', name: 'Designer', role: 'admin', isAdmin: true, access: { layout: 'manage' } };
  let saved = emptyDoc();
  const external: string[] = [];
  await page.context().route('**/*', route => {
    const req = route.request();
    const { origin, pathname } = new URL(req.url());
    if (origin !== new URL(baseURL!).origin) {
      external.push(origin);
      return route.abort();
    }
    if (!pathname.startsWith('/api/')) return route.continue();
    if (pathname === '/api/auth/state') return route.fulfill({ json: { user } });
    if (pathname === '/api/layout/plans/p/files') return route.fulfill({ json: { id: 'pdf', mode: 'server', url: '/api/upload' } });
    if (pathname === '/api/upload') return route.fulfill({ json: file });
    if (pathname.endsWith('/content')) return route.fulfill({ contentType: 'application/pdf', body });
    if (pathname === '/api/layout/plans/p') {
      if (req.method() === 'PUT') {
        saved = req.postDataJSON().doc;
        return route.fulfill({ json: { version: 2 } });
      }
      return route.fulfill({ json: { id: 'p', name: 'Plan', version: 1, doc: emptyDoc(), files: [], job: null } });
    }
    return route.fulfill({ json: [] });
  });

  await page.goto('/layout/plans/p');
  await page.getByTestId('input-plan-pdf-empty').setInputFiles({ name: file.name, mimeType: 'application/pdf', buffer: body });
  await expect.poll(() => saved.floors.length, { timeout: 25_000 }).toBe(1);
  expect(saved.rooms.map(r => r.name).sort()).toEqual(['Kitchen', 'Office']);
  const at = (x: number) => roomOf({ x, y: 150, floorId: saved.floors[0]!.id }, saved.rooms)?.name;
  expect(at(375)).toBe('Kitchen');
  expect(at(425)).toBe('Office');
  expect(at(780)).toBeUndefined();
  expect(external).toEqual([]);
});
