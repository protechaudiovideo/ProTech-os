import { expect, test } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { pointInPolygon } from '../../shared/layout/geometry';
import { emptyDoc } from '../../shared/layout/types';

test.use({ serviceWorkers: 'block' });

test('room names stay centered, uniform and within the walls during selection and zoom', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const p = pdf.addPage([940, 960]);
  const doc = emptyDoc();
  doc.floors.push({ name: 'Second Floor', id: 'main', fileId: 'pdf', pageIndex: 0, widthPt: 940, heightPt: 960,
    rotation: 0, legend: { x: 20, y: 20, scale: 1, visible: false } });
  const room = (id: string, name: string, points: [number, number][]) => {
    doc.rooms.push({ id, floorId: 'main', name, points });
    if (id !== 'outside') p.drawSvgPath('M ' + points.map(([x, y]) => x + ' ' + y).join(' L ') + ' Z',
      { x: 0, y: 960, borderColor: rgb(.4, .42, .45), borderWidth: 6 });
  };
  room('bed', 'Master Bedroom', [[80, 80], [380, 80], [380, 340], [360, 340], [360, 480], [80, 480], [80, 440], [30, 440], [30, 340], [80, 340]]);
  room('sitting', 'Sitting Room', [[380, 80], [620, 80], [620, 340], [380, 340]]);
  room('hall', 'Master Bedroom Hallway', [[290, 480], [360, 480], [360, 500], [430, 500], [430, 600], [360, 600], [360, 650], [290, 650]]);
  room('second', 'Dressing Room 2', [[80, 480], [290, 480], [290, 650], [80, 650]]);
  room('first', 'Dressing Room 1', [[80, 650], [430, 650], [430, 680], [360, 680], [360, 840], [80, 840]]);
  room('linen', 'Linen Closet', [[360, 600], [430, 600], [430, 650], [360, 650]]);
  room('bath', 'Master Bathroom', [[360, 340], [830, 340], [830, 680], [430, 680], [430, 500], [360, 500]]);
  room('outside', 'Right Exterior', [[625, 50], [655, 50], [655, 305], [865, 305], [865, 690], [835, 690], [835, 335], [625, 335]]);
  p.drawText('ATTIC', { x: 520, y: 175, size: 13, color: rgb(.35,.35,.35) });
  const body = Buffer.from(await pdf.save());
  const user = { id: 'designer', name: 'Designer', role: 'admin', isAdmin: true, access: { layout: 'manage' } };
  const file = { id: 'pdf', name: 'Main.pdf', size: body.length, pageCount: 1, status: 'ready' };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/state') return route.fulfill({ json: { user } });
    if (path.endsWith('/content')) return route.fulfill({ contentType: 'application/pdf', body });
    if (path === '/api/layout/plans/p') {
      return route.fulfill({ json: { id: 'p', name: 'Main house', version: 1, doc, files: [file], job: null } });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto('/layout/plans/p');
  const canvas = page.getByTestId('plan-canvas');
  await expect(canvas.locator('image').first()).toBeVisible();
  const first = canvas.locator('[data-room-label="first"]');
  await expect(first).toBeVisible();

  async function checkLabels() {
    const labels = await canvas.locator('[data-room-label]').evaluateAll(nodes => nodes.map(node => {
      const rect = node.getBoundingClientRect();
      const inverse = node.closest('[data-testid="plan-room"]')!.querySelector('polygon')!.getScreenCTM()!.inverse();
      const a = new DOMPoint(rect.left, rect.top).matrixTransform(inverse);
      const b = new DOMPoint(rect.right, rect.bottom).matrixTransform(inverse);
      return { id: node.getAttribute('data-room-label'), size: getComputedStyle(node).fontSize,
        left: a.x, top: a.y, right: b.x, bottom: b.y };
    }));
    expect(new Set(labels.map(l => l.size)).size).toBe(1);
    expect(labels.map(l => l.id)).toEqual(expect.arrayContaining(['first', 'bath', 'bed', 'sitting']));
    for (const label of labels) {
      const { left, top, right, bottom, id } = label;
      const points = doc.rooms.find(r => r.id === id)!.points;
      for (const x of [left, right]) for (const y of [top, bottom]) {
        expect(pointInPolygon([x, y], points), id!).toBe(true);
      }
      if (id === 'first') {
        // The little upper-right extension opens onto an attic. The main room spans x=80..360.
        expect(Math.abs((left + right) / 2 - 220)).toBeLessThan(4);
        expect(Math.abs((top + bottom) / 2 - 745)).toBeLessThan(8);
      }
    }
  }

  await checkLabels();
  const closet = canvas.getByTestId('plan-room').nth(5).locator('polygon');
  const box = (await closet.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(canvas.locator('[data-handle="vertex"][data-room="linen"]').first()).toBeAttached();
  await checkLabels();
  await page.keyboard.press('Escape');
  const width = (await closet.boundingBox())!.width;
  await canvas.dispatchEvent('wheel', { clientX: box.x, clientY: box.y, deltaY: -500 });
  await expect.poll(async () => (await closet.boundingBox())!.width).toBeGreaterThan(width * 1.5);
  await checkLabels();
});
