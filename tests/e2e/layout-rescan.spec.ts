import { expect, test } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { emptyDoc, type PlanDoc } from '../../shared/layout/types';
import { roomOf } from '../../shared/layout/geometry';

test.use({ serviceWorkers: 'block' });

test('scan existing floors once, preserve traced rooms and all device fields, undo as one change', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const doc = emptyDoc();
  for (const floorId of ['main', 'upper']) {
    const sheet = pdf.addPage([800, 600]);
    sheet.drawText('BASEMENT', { x: 670, y: 550, size: 14 });
    sheet.drawText('PLAN', { x: 670, y: 530, size: 14 });
    const wall = rgb(.18, .21, .24);
    sheet.drawRectangle({ x: 80, y: 100, width: 275, height: 200, borderColor: wall, borderWidth: 4 });
    sheet.drawText('STUDY', { x: 160, y: 190, size: 13 });
    sheet.drawSvgPath('M 355 300 H 630 V 500 H 455 V 425 H 355 Z', { x: 0, y: 600, borderColor: wall, borderWidth: 4 });
    sheet.drawText('KITCHEN', { x: 470, y: 205, size: 13 });
    doc.floors.push({ id: floorId, name: floorId, fileId: 'pdf', pageIndex: doc.floors.length, widthPt: 800, heightPt: 600,
      rotation: 0, legend: { x: 15, y: 15, scale: 1, visible: true } });
    doc.devices.push({ id: floorId, floorId, type: 'tv', x: 535, y: 362, size: 1, rot: 0,
      label: 'Custom screen', wireLabel: floorId === 'main' ? 'KIT-TV' : 'UP-TV' });
  }
  doc.rooms.push({ id: 'manual', floorId: 'main', name: 'Office', points: [[80, 300], [355, 300], [355, 500], [80, 500]] });
  const body = Buffer.from(await pdf.save());
  const files = [{ id: 'pdf', name: 'Plans.pdf', size: body.length, pageCount: 2, status: 'ready' }];
  const user = { id: 'designer', name: 'Designer', role: 'admin', isAdmin: true, access: { layout: 'manage' } };
  const saves: PlanDoc[] = [];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/state') return route.fulfill({ json: { user } });
    if (path === '/api/layout/plans/p/files/pdf/content') return route.fulfill({ contentType: 'application/pdf', body });
    if (path === '/api/layout/plans/p') {
      if (route.request().method() === 'PUT') {
        saves.push(route.request().postDataJSON().doc);
        return route.fulfill({ json: { version: saves.length + 1 } });
      }
      return route.fulfill({ json: { id: 'p', name: 'Plan', version: 1, doc, files, job: null } });
    }
    return route.fulfill({ json: [] });
  });

  const id = (name: string) => page.getByTestId(name);
  await page.goto('/layout/plans/p');
  await expect(id('plan-canvas').locator('image').first()).toBeVisible();
  const phone = await id('button-phone-floors').isVisible();
  if (phone) await id('button-phone-floors').click();
  await id('button-scan-rooms').click();
  await expect(id('room-scan-status')).toContainText('Added 3 rooms. 2 devices linked.');
  await expect.poll(() => saves.length).toBe(1);
  const saved = saves[0]!;
  expect(saved.devices).toEqual(doc.devices);
  expect(saved.rooms[0]).toEqual(doc.rooms[0]);
  expect(saved.rooms).toHaveLength(4);
  for (const d of doc.devices) {
    expect(roomOf(d, saved.rooms)?.name).toBe('Kitchen');
    expect(roomOf({ ...d, x: 400, y: 455 }, saved.rooms)).toBeNull();
  }
  await id('button-scan-rooms').click();
  await expect(id('room-scan-status')).toContainText('No new rooms found.');
  if (phone) await page.keyboard.press('Escape');
  await id('button-undo').click();
  await expect.poll(() => saves.length).toBe(2);
  expect(saves[1]?.rooms).toEqual(doc.rooms);
  expect(saves[1]?.devices).toEqual(doc.devices);
});
