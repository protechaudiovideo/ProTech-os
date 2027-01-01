import { test, expect } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { emptyDoc } from '../../shared/layout/types';

test.use({ serviceWorkers:'block' });

test('a rack link selects the correct floor and symbol, checks the revision and never edits the drawing', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const doc = emptyDoc();
  for (const [index, name] of ['First','Second'].entries()) {
    pdf.addPage([750,750]);
    doc.floors.push({ id:name, name, fileId:'pdf', pageIndex:index, widthPt:750, heightPt:750, rotation:0,
      legend:{ x:20, y:20, scale:1, visible:false } });
    doc.devices.push({ id:'tv' + index, type:'tv', floorId:name, label:'Samsung TV', x:260, y:310, rot:0, size:1 });
  }
  const body = Buffer.from(await pdf.save());
  const files = [{ id:'pdf', name:'House.pdf', size:body.length, pageCount:2, status:'ready' }];
  const access = { layout:'view', rackbuilder:'view' };
  const writes: string[] = [];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith('/api/layout/') && route.request().method() !== 'GET') writes.push(path);
    if (path === '/api/auth/state') return route.fulfill({ json:{ user:{ id:'u', name:'Installer', role:'technician', access } } });
    if (path.endsWith('/content')) return route.fulfill({ contentType:'application/pdf', body });
    if (path === '/api/layout/plans/p') return route.fulfill({ json:{ id:'p', name:'Plan', version:2, doc, files, job:null } });
    return route.fulfill({ json:[] });
  });
  const rack = 'b9565f63-4ac5-4cae-b9bd-6458551183f1';
  const url = '/layout/plans/p?device=tv1&version=2&rack=';
  const back = page.getByTestId('link-editor-back');
  await page.goto(url + rack);
  await expect(page.locator('[data-dev="tv1"]')).toBeVisible();
  await expect(page.getByTestId('selection-box')).toHaveCount(1);
  await expect(page.getByTestId('handle-rotate')).toHaveCount(0);
  await expect(back).toHaveAttribute('href', '/rack-builder/racks/' + rack + '?wiring=1');
  await page.goto(url.replace('version=2','version=1') + rack);
  await expect(page.getByText('The floor plan changed').first()).toBeVisible();
  await expect(page.locator('[data-dev="tv0"]')).toBeVisible();
  await expect(page.getByTestId('selection-box')).toHaveCount(0);
  await page.goto(url + 'https://example.invalid');
  await expect(back).toHaveAttribute('href', '/layout/');
  access.rackbuilder = 'none';
  await page.goto(url + rack);
  await expect(back).toHaveAttribute('href', '/layout/');
  expect(writes).toEqual([]);
});
