import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { emptyDoc } from '../../shared/layout/types';

test.use({ serviceWorkers: 'block' });

async function openPlan(page: Page, access: 'view' | 'edit', legendVisible: boolean, floors = ['Main']) {
  const user = { id: 'staff', name: 'Staff', role: 'staff', isAdmin: false, access: { layout: access } };
  const pdf = await PDFDocument.create();
  pdf.addPage([800, 600]);
  const body = Buffer.from(await pdf.save());
  const doc = emptyDoc();
  floors.forEach((name, i) => doc.floors.push({ id: i ? 'floor-' + i : 'floor', name, fileId: 'pdf', pageIndex: 0, widthPt: 800, heightPt: 600,
    rotation: 0, legend: { x: 12, y: 12, scale: 1, visible: legendVisible } }));
  doc.devices.push(
    { id: 'one', floorId: 'floor', type: 'tv', label: 'TV - Office', x: 200, y: 300, rot: 0, size: 2 },
    { id: 'two', floorId: 'floor', type: 'tv', label: 'TV - Kitchen', x: 600, y: 300, rot: 0, size: 2 },
    { id: 'wifi', floorId: 'floor', type: 'ap', label: 'AP - Gym', x: 400, y: 450, rot: 0, size: 2 },
  );
  const files = [{ id: 'pdf', name: 'Main.pdf', size: body.length, pageCount: 1, status: 'ready' }];
  const writes: string[] = [];
  await page.route('**/api/**', route => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (pathname.startsWith('/api/layout/') && req.method() !== 'GET') {
      writes.push(req.method() + ' ' + pathname);
      return route.fulfill({ json: { version: 2 } });
    }
    if (pathname === '/api/auth/state') return route.fulfill({ json: { user } });
    if (pathname === '/api/layout/plans/p/files/pdf/content') return route.fulfill({ contentType: 'application/pdf', body });
    if (pathname === '/api/layout/plans/p') return route.fulfill({ json: { id: 'p', name: 'Plan', version: 1, doc, files, job: null } });
    return route.fulfill({ json: [] });
  });
  await page.goto('/layout/plans/p');
  await expect(page.getByTestId('plan-canvas').locator('image').first()).toBeVisible();
  await expect(page.getByTestId('plan-device')).toHaveCount(3);
  return writes;
}

test('filtering removes markers and their labels but flags the original counts in the key', async ({ page }) => {
  const writes = await openPlan(page, 'edit', true);
  const id = (name: string) => page.getByTestId(name);
  const tv = id('legend-type-tv');
  const ap = id('legend-type-ap');
  await expect(tv).toContainText('(2) TV');
  await expect(ap).toContainText('(1) WIRELESS ACCESS POINT');
  const normal = await tv.evaluate(el => getComputedStyle(el).fill);
  await id('button-labels').click();
  await id('labels-full').click();
  await expect(id('labels-full')).toHaveCount(0);
  await expect(page.locator('[data-marker]')).toHaveCount(3);
  await page.locator('[data-dev="one"]').click();
  await expect(id('selection-box')).toBeVisible();
  await id('button-device-filter').click();
  await expect(id('filter-type-tv')).toBeChecked();
  await id('filter-type-tv').click();
  await expect(id('filter-type-tv')).not.toBeChecked();
  await expect(id('selection-box')).toHaveCount(0);
  await expect(id('plan-device')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(id('filter-type-tv')).toBeHidden();
  await expect(page.locator('[data-marker]')).toHaveText('AP - Gym');
  await expect(tv).toContainText('(2) TV');
  await expect(tv).toContainText(/hidden/i);
  await expect(tv).toHaveClass(/text-danger/);
  await expect(tv).not.toHaveCSS('fill', normal);
  await expect(ap).not.toContainText(/hidden/i);
  await expect(ap).toHaveCSS('fill', normal);
  await expect(id('filter-warning')).toBeInViewport();
  await expect(id('filter-warning')).toContainText('2 devices hidden');
  await id('button-show-all-devices').click();
  await expect(id('filter-warning')).toBeHidden();
  await expect(id('plan-device')).toHaveCount(3);
  await expect(page.locator('[data-marker]')).toHaveCount(3);
  await expect(tv).not.toContainText(/hidden/i);
  await expect(tv).toHaveCSS('fill', normal);
  await expect(id('button-undo')).toBeDisabled();
  expect(writes).toEqual([]);
});

test('a technician sees the warning even with the key off and reloads an unfiltered plan', async ({ page }) => {
  const writes = await openPlan(page, 'view', false);
  const id = (name: string) => page.getByTestId(name);
  await expect(id('plan-legend')).toHaveCount(0);
  await id('button-device-filter').click();
  await id('filter-only-tv').click();
  await expect(id('filter-type-tv')).toBeChecked();
  await expect(id('filter-type-ap')).not.toBeChecked();
  await expect(id('plan-device')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(id('filter-type-ap')).toBeHidden();
  await expect(id('filter-warning')).toBeInViewport();
  await expect(id('button-show-all-devices')).toBeInViewport();
  await page.reload();
  await expect(id('plan-device')).toHaveCount(3);
  await expect(id('filter-warning')).toBeHidden();
  expect(writes).toEqual([]);
});

test('tablet tools with a filter keep the plan title and More accessible at large text', async ({ page, hasTouch }) => {
  test.skip(!hasTouch, 'Touch tablet layout');
  await page.setViewportSize({ width: 768, height: 1024 });
  await openPlan(page, 'edit', true, ['First floor studio and hallway']);
  const tools = page.getByRole('navigation', { name: 'Plan tools' });
  const more = page.getByTestId('button-tablet-more');
  for (const size of ['100%', '125%']) {
    await page.evaluate(size => { document.documentElement.style.fontSize = size; }, size);
    await expect(more).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('text-plan-name')).toBeVisible();
    expect(await tools.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const status = await page.getByTestId('text-save-state').boundingBox();
    expect(status!.x + status!.width).toBeLessThanOrEqual((await tools.boundingBox())!.x);
  }
  await more.tap();
  await expect(page.getByTestId('button-export')).toBeVisible();
  await expect(page.getByTestId('link-editor-back')).toBeVisible();
});

test('filtered PDF actions remain visible with several floors and a short viewport', async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 320, height: 568 } : { width: 1440, height: 420 });
  await openPlan(page, 'edit', true, ['First floor studio and hallway', 'Kitchen', 'Second floor']);
  await page.getByTestId('button-device-filter').click();
  await page.getByTestId('filter-only-tv').click();
  await page.keyboard.press('Escape');
  await page.getByTestId('button-export').click();
  const dialog = page.getByTestId('dialog-export');
  const download = page.getByTestId('button-download-pdf');
  await expect(download).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeInViewport({ ratio: 1 });
  const last = dialog.getByRole('checkbox', { name: 'Second floor' });
  await last.uncheck();
  await expect(last).not.toBeChecked();
  await expect(download).toBeInViewport({ ratio: 1 });
});
