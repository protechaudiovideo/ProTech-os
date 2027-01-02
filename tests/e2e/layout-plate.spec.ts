import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { emptyDoc } from '../../shared/layout/types';

test.use({ serviceWorkers: 'block' });

test('builds a three-gang plate, cancels removing populated positions and reuses its preset', async ({ page, isMobile }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([800, 600]).drawText('Office', { x: 200, y: 240 });
  const body = Buffer.from(await pdf.save());
  let doc = emptyDoc();
  let version = 1;
  doc.floors.push({ id: 'main', name: 'Main', fileId: 'pdf', pageIndex: 0, widthPt: 800, heightPt: 600,
    rotation: 0, legend: { visible: false, scale: 1, x: 0, y: 0 } });
  const user = { id: 'designer', name: 'Designer', role: 'admin', isAdmin: true, access: { layout: 'manage' } };
  const files = [{ id: 'pdf', name: 'Main.pdf', size: body.length, pageCount: 1, status: 'ready' }];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/state') return route.fulfill({ json: { user } });
    if (path.endsWith('/files/pdf/content')) return route.fulfill({ contentType: 'application/pdf', body });
    if (path === '/api/layout/plans/p') {
      if (route.request().method() === 'PUT') {
        doc = route.request().postDataJSON().doc;
        return route.fulfill({ json: { version: ++version } });
      }
      return route.fulfill({ json: { id: 'p', name: 'Plan', version, doc, files, job: null } });
    }
    return route.fulfill({ json: [] });
  });

  const id = (name: string) => page.getByTestId(name);
  await page.goto('/layout/plans/p');
  if (isMobile) await id('button-phone-add').click();
  await id('quick-outlet').getByRole('button').click();
  if (isMobile) await expect(id('sheet-add')).toBeHidden();
  await id('plan-canvas').click();
  if (isMobile) {
    const box = (await id('plan-device').boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  }
  await expect(id('gang-kind')).toHaveValue('gfci');
  await expect(id('gang-face')).toHaveValue('decora');
  await id('plate-count').selectOption('3');
  await id('gang-kind').selectOption('lutron_dimmer');
  await id('gang-model').fill('Diva');
  await id('gang-notes').fill('Specific to this location');
  await id('plate-gang-1').click();
  await expect(id('gang-kind')).toHaveValue('gfci');
  await id('plate-count').selectOption('1');
  await page.getByRole('button', { name: 'Keep plate' }).click();
  await expect(id('plate-count')).toHaveValue('3');
  await id('save-plate-preset').click();
  await page.getByLabel('Preset name').fill('Office standard');
  await page.getByRole('dialog').filter({ hasText: 'Preset name' }).last().getByRole('button', { name: 'Save preset' }).click();
  await expect.poll(() => doc.devices[0]?.plate?.gangs[1].model).toBe('Diva');
  await page.reload();
  if (isMobile) await id('button-phone-add').click();
  await id('quick-devices').getByRole('button', { name: 'Office standard', exact: true }).click();
  if (isMobile) await expect(id('sheet-add')).toBeHidden();
  const area = (await id('plan-canvas').boundingBox())!;
  await id('plan-canvas').click({ position: { x: area.width * .75, y: area.height * .5 } });
  await expect.poll(() => doc.devices.length).toBe(2);
  expect(doc.devices[0].plate?.gangs[1].notes).toBe('Specific to this location');
  expect(doc.devices[1].plate?.gangs.map(g => g.kind)).toEqual(['gfci', 'lutron_dimmer', 'blank']);
  expect(doc.devices[1].plate?.gangs[1].notes).toBeUndefined();
});
