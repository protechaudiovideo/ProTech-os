import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { emptyDoc } from '../../shared/layout/types';

test.use({ serviceWorkers: 'block' });

test('the current device filter is optional for both PDF versions and resets on reopen', async ({ page }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([800, 600]).drawText('Main');
  const body = Buffer.from(await pdf.save());
  const doc = emptyDoc();
  doc.floors.push({ id: 'main', name: 'Main', fileId: 'pdf', pageIndex: 0, widthPt: 800, heightPt: 600,
    rotation: 0, legend: { x: 15, y: 15, scale: 1, visible: true } });
  doc.devices.push(
    { id: 'one', floorId: 'main', type: 'tv', label: 'TV - Office', x: 200, y: 300, rot: 0, size: 2 },
    { id: 'wifi', floorId: 'main', type: 'ap', label: 'AP - Gym', x: 400, y: 450, rot: 0, size: 2 },
  );
  const files = [{ id: 'pdf', name: 'Main.pdf', size: body.length, pageCount: 1, status: 'ready' }];
  const user = { id: 'tech', name: 'Tech', role: 'technician', isAdmin: false, access: { layout: 'view' } };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/state') return route.fulfill({ json: { user } });
    if (path === '/api/layout/plans/p/files/pdf/content') return route.fulfill({ contentType: 'application/pdf', body });
    if (path === '/api/layout/plans/p') return route.fulfill({ json: { id: 'p', name: 'Plan', version: 1, doc, files, job: null } });
    return route.fulfill({ json: [] });
  });

  const id = (name: string) => page.getByTestId(name);
  const apply = id('check-export-filter');
  await page.goto('/layout/plans/p');
  await id('button-export').click();
  await expect(id('dialog-export')).toBeVisible();
  await expect(apply).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(id('dialog-export')).toHaveCount(0);
  await id('button-device-filter').click();
  await id('filter-only-tv').click();
  await page.keyboard.press('Escape');
  await expect(id('filter-only-tv')).toBeHidden();
  await id('button-export').click();
  await expect(apply).not.toBeChecked();
  await apply.check();
  await expect(id('dialog-export')).toContainText('1 device hidden');
  await id('segmented-export').getByText('Client version').click();
  await expect(apply).toBeChecked();
  const download = page.waitForEvent('download');
  await id('button-download-pdf').click();
  expect((await download).suggestedFilename()).toBe('Plan - Design Plan - Filtered.pdf');
  await expect(id('dialog-export')).toHaveCount(0);
  await expect(id('plan-device')).toHaveCount(1);
  await id('button-export').click();
  await expect(apply).not.toBeChecked();
});
