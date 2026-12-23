import { expect, test } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { login } from './login';

test('preview the linked sheet, placements and route while pricing and refuse a replaced drawing', async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(60000);
  const phone = info.project.name === 'phone';
  await page.setViewportSize(phone ? { width: 393, height: 852 } : { width: 1440, height: 980 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const headers = { Origin: baseURL! };
  const post = async (url: string, data: object) => {
    const res = await page.request.post(url, { headers, data });
    expect(res.ok(), await res.text()).toBeTruthy();
    return res.json();
  };
  const customer = await post('/api/crm/customers', { displayName: 'Park Lane' });
  const { quoteId } = await post('/api/proposals/os/proposals', { customerId: customer.id, name: 'Theater wiring' });
  const { coreProjectId } = await post('/api/proposals/os/quotes/' + quoteId + '/job', {});
  const plan = await post('/api/layout/jobs/' + coreProjectId + '/plans', { name: 'Equipment locations' });
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([900, 500]);
  const ink = rgb(0.19, 0.26, 0.35);
  sheet.drawRectangle({ x: 50, y: 50, width: 800, height: 400, borderWidth: 5, borderColor: ink });
  const divider = (x: number, y: number, endX: number, endY: number) =>
    sheet.drawLine({ start: { x, y }, end: { x: endX, y: endY }, thickness: 4, color: ink });
  divider(610, 50, 610, 228);
  divider(610, 315, 610, 450);
  divider(610, 192, 778, 192);
  for (const [name, x, y] of [
    ['THEATER', 280, 245],
    ['ENTRY', 685, 320],
    ['CLOSET', 672, 105],
  ] as const)
    sheet.drawText(name, { x, y, size: 23, color: ink });
  const bytes = Buffer.from(await pdf.save());
  const path = '/api/layout/plans/' + plan.id;
  const up = await post(path + '/files', {
    name: 'Locations.pdf',
    size: bytes.length,
    contentType: 'application/pdf',
    pageCount: 1,
  });
  const file = await page.request.put(up.url, {
    data: bytes,
    headers: { ...headers, 'Content-Type': 'application/octet-stream' },
  });
  expect(file.ok(), await file.text()).toBeTruthy();
  const floorId = 'floor1';
  const doc = {
    ...plan.doc,
    floors: [
      {
        id: floorId,
        name: 'Main floor',
        fileId: (await file.json()).id,
        pageIndex: 0,
        widthPt: 900,
        heightPt: 500,
        rotation: 0,
        legend: { x: 30, y: 30, scale: 1, visible: false },
      },
    ],
    devices: [
      { id: 'tv', floorId, type: 'tv', x: 316, y: 86, size: 2.5, rot: 0, note: 'Private conditions' },
      { id: 'door', floorId, type: 'doorbell', x: 812, y: 113, size: 2.5, rot: 0, flagged: true },
    ],
    cables: [
      {
        id: 'route1',
        floorId,
        color: '#206ace',
        points: [
          [808, 360],
          [808, 243],
          [812, 243],
          [812, 113],
        ],
      },
    ],
  };
  const save = async (expectedVersion: number) => {
    const result = await page.request.put(path, { headers, data: { expectedVersion, doc } });
    expect(result.ok(), await result.text()).toBeTruthy();
    return result.json();
  };
  const updated = await save(plan.version);
  const snapshot = await page.request.get(
    '/api/proposals/os/engineering/quotes/' + quoteId + '/layout/' + plan.id + '?version=' + updated.version,
  );
  expect(snapshot.ok(), await snapshot.text()).toBeTruthy();
  expect(await snapshot.text()).not.toContain('Private conditions');
  await page.goto('/proposals/quotes/' + quoteId + '?tab=engineering');
  const card = page.getByRole('region', { name: 'Before you present' });
  await card.locator('summary').filter({ hasText: 'Drawings and sizing' }).click();
  const open = card.getByRole('button', { name: 'Preview locations' });
  await open.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('img', { name: 'Main floor with 2 devices and 1 cable route' })).toBeVisible();
  await expect(dialog).toContainText('Check the marked location on site.');
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  if (process.env.DESIGN_PROOF)
    await page.screenshot({
      path: process.env.DESIGN_PROOF + '/' + info.project.name + '-layout-after.png',
      animations: 'disabled',
    });
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await save(updated.version);
  await open.click();
  await expect(dialog).toContainText('This drawing changed or is unavailable.');
  await expect(dialog.getByRole('img')).toHaveCount(0);
});
