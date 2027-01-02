import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { emptyDoc } from '../../shared/layout/types';

test.use({ serviceWorkers: 'block' });

test('select a specific Projects unit without renaming the marker and unlink after reload', async ({ page }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([800, 600]).drawText('Living Room');
  const body = Buffer.from(await pdf.save());
  let doc = emptyDoc();
  let version = 1;
  doc.floors.push({ id: 'f', name: 'Main', pageIndex: 0, fileId: 'pdf', widthPt: 800, heightPt: 600,
    rotation: 0, legend: { x: 0, y: 0, visible: false, scale: 1 } });
  doc.devices.push({ id: 'left', type: 'ceiling_speaker', label: 'Living Room Left', floorId: 'f', x: 220, y: 240, size: 1, rot: 0 });
  const files = [{ id: 'pdf', name: 'Main.pdf', size: body.length, pageCount: 1, status: 'ready' }];
  const user = { id: 'designer', name: 'Designer', role: 'admin', isAdmin: true, access: { layout: 'edit', projects: 'view' } };
  const line = { itemId: 'speaker', projectId: 'list', project: 'Home', name: 'Ceiling Speaker', brand: 'Origin', model: 'D81',
    quantity: 4, reserved: [1], revision: '1'.repeat(32), location: 'Living Room', system: 'Audio' };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/state') return route.fulfill({ json: { user } });
    if (path.endsWith('/files/pdf/content')) return route.fulfill({ contentType: 'application/pdf', body });
    if (path === '/api/layout/equipment/plans/p') return route.fulfill({ json: [line, { ...line, itemId: 'kitchen', location: 'Kitchen' }] });
    if (path === '/api/layout/plans/p') {
      if (route.request().method() === 'PUT') {
        doc = route.request().postDataJSON().doc;
        return route.fulfill({ json: { version: ++version } });
      }
      return route.fulfill({ json: { id: 'p', name: 'Plan', status: 'current', version, doc, files, job: null } });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto('/layout/plans/p?deviceId=left');
  await page.getByTestId('link-project-equipment').click();
  const picker = page.getByTestId('equipment-picker');
  await picker.getByRole('searchbox').fill('living D81');
  await expect(picker).not.toContainText('Kitchen');
  await picker.getByRole('button', { name: /Living Room.*3 of 4 left/ }).click();
  const unit = picker.getByRole('spinbutton');
  await expect(unit).toHaveValue('2');
  await unit.fill('1');
  const link = picker.getByText('Link unit', { exact: true });
  await expect(link).toBeDisabled();
  await unit.fill('3');
  await link.click();
  await expect.poll(() => doc.devices[0].equipment).toEqual([{ itemId: 'speaker', unit: 3, role: 'primary', revision: line.revision }]);
  expect(doc.devices[0].label).toBe('Living Room Left');
  await page.reload();
  await expect(page.getByTestId('plan-equipment').getByRole('link')).toHaveAttribute('href', '/jobs/projects/list?planItem=speaker');
  await page.getByRole('button', { name: /Unlink Living Room/ }).click();
  await expect.poll(() => doc.devices[0].equipment).toBeUndefined();
});
