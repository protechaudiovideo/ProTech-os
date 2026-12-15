// The editor reads a synthetic PDF's real text layer. All plan data stays in this test.
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { emptyDoc, type PlanDoc } from '../../shared/layout/types';

test.use({ serviceWorkers: 'block' });

async function openPlan(page: Page, baseURL: string, label?: string) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([800, 600]);
  sheet.drawRectangle({ x: 80, y: 80, width: 640, height: 440, borderColor: rgb(0, 0, 0), borderWidth: 2 });
  if (label) sheet.drawText(label, { x: 368, y: 294, size: 14 });
  const body = Buffer.from(await pdf.save());
  const user = { id: 'designer', name: 'Designer', role: 'admin', isAdmin: true, access: { layout: 'edit' } };
  const doc = emptyDoc();
  doc.floors.push({ id: 'floor', name: 'Main', fileId: 'pdf', pageIndex: 0, widthPt: 800, heightPt: 600,
    rotation: 0, legend: { x: 0, y: 0, scale: 1, visible: false } });
  const files = [{ id: 'pdf', name: 'Main.pdf', size: body.length, pageCount: 1, status: 'ready' }];
  const writes: PlanDoc[] = [];
  await page.route('**/*', route => {
    const req = route.request();
    const { origin, pathname } = new URL(req.url());
    if (origin !== new URL(baseURL).origin) return route.abort();
    if (!pathname.startsWith('/api/')) return route.continue();
    if (pathname === '/api/auth/state') return route.fulfill({ json: { user } });
    if (pathname === '/api/layout/plans/p/files/pdf/content') return route.fulfill({ contentType: 'application/pdf', body });
    if (pathname === '/api/layout/plans/p') {
      if (req.method() === 'PUT') {
        writes.push(req.postDataJSON().doc);
        return route.fulfill({ json: { version: 1 + writes.length } });
      }
      return route.fulfill({ json: { id: 'p', name: 'Plan', version: 1, doc, files, job: null } });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto('/layout/plans/p');
  await expect(page.getByTestId('plan-canvas').locator('image')).toBeVisible();
  return writes;
}

async function openPreview(page: Page) {
  const add = page.getByTestId('button-phone-add');
  if (await add.isVisible()) await add.click();
  await page.getByTestId('button-auto-generate').click();
  await expect(page.getByTestId('sheet-add')).toBeHidden();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

test('a room label previews a speaker pair, applied only on confirmation and undone together', async ({ page, baseURL }) => {
  const writes = await openPlan(page, baseURL!, 'KITCHEN');
  const devices = page.getByTestId('plan-canvas').getByTestId('plan-device');
  const undo = page.getByTestId('button-undo');
  const preview = await openPreview(page);
  await expect(preview).toContainText(/kitchen/i);
  await expect(devices).toHaveCount(0);
  await preview.getByRole('button', { name: 'Cancel' }).click();
  await expect(preview).toBeHidden();
  await expect(devices).toHaveCount(0);
  await expect(undo).toBeDisabled();
  await expect(page.getByTestId('text-save-state')).toHaveAttribute('data-state', 'saved');
  expect(writes).toHaveLength(0);

  const draft = await openPreview(page);
  await expect(draft).toContainText(/kitchen/i);
  await draft.getByTestId('button-apply-suggestions').click();
  await expect(draft).toBeHidden();
  await expect(devices).toHaveCount(2);
  await expect.poll(() => writes.length).toBe(1);
  const speakers = writes[0]!.devices;
  expect(speakers).toHaveLength(2);
  for (const d of speakers) expect(d).toMatchObject({ floorId: 'floor', type: 'ceiling_speaker', flagged: true });
  expect(speakers[0]!.id).not.toBe(speakers[1]!.id);
  await undo.click();
  await expect(devices).toHaveCount(0);
  await expect(undo).toBeDisabled();
});

test('an unlabeled sheet without room outlines prompts for drawing instead of guessing', async ({ page, baseURL }) => {
  const writes = await openPlan(page, baseURL!);
  const preview = await openPreview(page);
  await expect(preview).toContainText(/draw/i);
  await expect(preview.getByTestId('button-apply-suggestions').and(page.locator(':enabled'))).toHaveCount(0);
  await preview.getByRole('button', { name: 'Cancel' }).click();
  await expect(preview).toBeHidden();
  await expect(page.getByTestId('plan-device')).toHaveCount(0);
  await expect(page.getByTestId('button-undo')).toBeDisabled();
  expect(writes).toHaveLength(0);
});

test('a marked exterior previews cameras on a blank sheet and respects area undo and inclusion', async ({ page, baseURL }) => {
  const writes = await openPlan(page, baseURL!);
  const preview = await openPreview(page);
  const sheet = preview.getByTestId('placement-sheet');
  const add = preview.getByTestId('button-apply-suggestions');
  await expect(sheet).toBeVisible();
  const mark = async () => {
    await preview.getByTestId('mark-zone').selectOption('exterior');
    const bounds = (await sheet.boundingBox())!;
    const size = Math.min(bounds.width, bounds.height);
    for (const f of [-0.25, 0.25]) {
      await sheet.click({ position: { x: bounds.width / 2 + size * f, y: bounds.height / 2 + size * f } });
    }
    await expect(add).toHaveText('Add 4 devices');
  };
  await mark();
  await preview.getByRole('button', { name: 'Undo last area' }).click();
  await expect(add).toBeDisabled();
  await mark();
  await preview.getByRole('checkbox').uncheck();
  await expect(add).toBeDisabled();
  await preview.getByRole('checkbox').check();
  expect(writes).toHaveLength(0);
  await add.click();
  await expect(page.locator('[data-dev][data-type="camera"]')).toHaveCount(4);
});
