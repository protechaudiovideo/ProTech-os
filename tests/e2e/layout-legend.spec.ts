import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, rgb } from 'pdf-lib';
import { defaultLegendPos } from '../../shared/layout/geometry';
import { emptyDoc } from '../../shared/layout/types';

test.use({ serviceWorkers: 'block' });

for (const full of [false, true]) {
  test(full ? 'a full sheet keeps its drawing scale and adds legend space' : 'the legend clears PDF ink and drawn rooms and can still be dragged', async ({ page, isMobile }) => {
    const pdf = await PDFDocument.create();
    pdf.addPage([800, 600]).drawRectangle({ x: 0, y: 0, width: 800, height: full ? 600 : 490, color: rgb(.8, .8, .8) });
    const body = Buffer.from(await pdf.save());
    const doc = emptyDoc();
    doc.floors.push({ id: 'f', fileId: 'pdf', pageIndex: 0, name: 'Main', widthPt: 800, heightPt: 600,
      rotation: 0, legend: defaultLegendPos(800) });
    doc.rooms.push({ id: 'entry', floorId: 'f', name: 'Entry', points: [[200, 0], [800, 0], [800, 110], [200, 110]] });
    doc.devices.push({ id: 'a', floorId: 'f', type: 'ap', x: 300, y: 220, rot: 0, size: 1 });
    const user = { id: 'designer', name: 'Designer', role: 'admin', isAdmin: true, access: { layout: 'edit' } };
    const files = [{ id: 'pdf', name: 'Main.pdf', size: body.length, pageCount: 1, status: 'ready' }];
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/auth/state') return route.fulfill({ json: { user } });
      if (path.endsWith('/files/pdf/content')) return route.fulfill({ contentType: 'application/pdf', body });
      if (path === '/api/layout/plans/p') return route.fulfill({ json: { id: 'p', name: 'Plan', version: 1, doc, files, job: null } });
      return route.fulfill({ json: [] });
    });
    await page.goto('/layout/plans/p');
    const key = page.getByTestId('plan-legend');
    await expect(key).toBeVisible();
    const box = await key.evaluate(el => (el as unknown as SVGGElement).getBBox().x);
    if (full) expect(box).toBeGreaterThan(800);
    else expect(box).toBeLessThan(60);
    await page.getByTestId('button-export').click();
    const download = page.waitForEvent('download');
    await page.getByTestId('button-download-pdf').click();
    const output = await PDFDocument.load(await readFile(await (await download).path()));
    const sheet = output.getPage(0);
    expect(sheet.getHeight()).toBe(600);
    if (full) expect(sheet.getWidth()).toBeGreaterThan(935);
    else expect(sheet.getWidth()).toBe(800);
    if (!full && !isMobile) {
      const start = (await key.boundingBox())!;
      await page.mouse.move(start.x + 8, start.y + 8);
      await page.mouse.down();
      await page.mouse.move(start.x + 28, start.y + 18, { steps: 5 });
      await page.mouse.up();
      expect(Math.abs((await key.boundingBox())!.x - start.x - 20)).toBeLessThan(1.5);
    }
  });
}
