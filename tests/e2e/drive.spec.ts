import { revealCrmControl } from './crm-sections';
// Files (docs/features/files.md): the Files module and the Files tab on a customer's and a job's page, on desktop
// and phone: folders, uploads with progress, list and grid, preview, rename, move into a job's folder, trash and
// restore, search, drag and drop (desktop), and what a technician may do.
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { login } from './login';

// A 2×2 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DAwMDAwMDAwMDAAAANAAH/9V3pxwAAAABJRU5ErkJggg==', 'base64');

async function pdf(text: string) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 200]);
  page.drawText(text, { x: 20, y: 100, size: 18, font: await doc.embedFont(StandardFonts.Helvetica) });
  return Buffer.from(await doc.save());
}

async function ids(page: Page) {
  const c = await page.request.get('/api/crm/customers?q=Smith%20Residence');
  const customerId = ((await c.json()).items as Array<{ id: string; displayName: string }>).find((x) => x.displayName === 'Smith Residence')!.id;
  const j = await page.request.get('/api/crm/projects?q=Theater&status=all');
  const jobId = ((await j.json()).items as Array<{ id: string; name: string }>).find((x) => x.name === 'Theater')!.id;
  return { customerId, jobId };
}

const row = (page: Page, name: string) => page.locator(`[data-testid="drive-row"][data-name="${name}"]`);

async function menu(page: Page, name: string, item: string) {
  await row(page, name).getByTestId('button-drive-menu').click();
  await page.getByTestId(item).click();
}

test('an admin makes a folder, uploads, previews, renames, moves a file into a job and restores it from the trash', async ({ page }, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  await login(page, 'admin@e2e.test');
  const { customerId, jobId } = await ids(page);
  await page.goto('/files');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Company');
  await expect(page.getByTestId('drive-browser')).toBeVisible();
  await expect(row(page, 'Clients')).toHaveCount(0);

  if (info.project.use.isMobile) await page.getByTestId('section-picker').click();
  await page.getByTestId('tab-clients').filter({ visible: true }).click();
  await expect(page.getByTestId('input-drive-filter')).toBeVisible();
  await page.getByRole('button', { name: 'Go back', exact: true }).click();
  await expect(page.getByTestId('input-drive-search')).toBeVisible();

  // New company folder.
  const folder = `Manuals ${tag}`;
  await page.getByTestId('button-drive-new-folder').click();
  await page.getByTestId('input-drive-name').fill(folder);
  await page.getByTestId('button-drive-name-save').click();
  await row(page, folder).getByTestId('open-folder').click();
  await expect(page).toHaveURL(/\/files\/folder\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('drive-empty')).toBeVisible();

  // Two files at once, with the progress list.
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByTestId('page-toolbar').getByTestId('button-drive-upload').click(),
  ]);
  await chooser.setFiles([
    { name: `Sonos Arc ${tag}.pdf`, mimeType: 'application/pdf', buffer: await pdf('Sonos Arc install guide') },
    { name: `Rack ${tag}.png`, mimeType: 'image/png', buffer: PNG },
  ]);
  await expect(page.getByTestId('drive-uploads')).toContainText('2 of 2 uploaded');
  await expect(page.locator('[data-testid="drive-upload-row"][data-status="done"]')).toHaveCount(2);
  await expect(row(page, `Sonos Arc ${tag}.pdf`)).toBeVisible();
  await expect(row(page, `Rack ${tag}.png`)).toContainText('Added by Ada Admin');

  // Preview in the page: the PDF (drawn by the PDF viewer) and the image.
  await row(page, `Sonos Arc ${tag}.pdf`).getByTestId('open-file').click();
  await expect(page.getByTestId('preview-pdf').locator('canvas').first()).toBeVisible();
  await expect(page.getByTestId('button-preview-download')).toHaveAttribute('href', /\/api\/drive\/files\/[0-9a-f-]{36}\/content\?download=1$/);
  await page.keyboard.press('Escape');
  await page.getByTestId('button-drive-grid-view').click();
  await page.locator(`[data-testid="drive-tile"][data-name="Rack ${tag}.png"] button`).first().click();
  await expect(page.getByTestId('preview-image')).toBeVisible();
  await expect.poll(() => page.getByTestId('preview-image').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(2);
  await page.keyboard.press('Escape');
  await page.getByTestId('button-drive-list-view').click();

  // Rename, then move into the Theater job's folder (Clients › Smith Residence › Theater).
  await menu(page, `Sonos Arc ${tag}.pdf`, 'menu-rename');
  await page.getByTestId('input-drive-name').fill(`Arc guide ${tag}.pdf`);
  await page.getByTestId('button-drive-name-save').click();
  await expect(row(page, `Arc guide ${tag}.pdf`)).toBeVisible();
  await menu(page, `Arc guide ${tag}.pdf`, 'menu-move');
  const dialog = page.getByTestId('dialog-move');
  await dialog.getByRole('button', { name: 'Files' }).click();
  await dialog.locator('[data-testid="move-folder"][data-name="Clients"]').click();
  await dialog.getByTestId('input-move-filter').fill('Smith');
  await dialog.locator('[data-testid="move-folder"][data-name="Smith Residence"]').click();
  await dialog.locator('[data-testid="move-folder"][data-name="Theater"]').click();
  await dialog.getByTestId('button-move-here').click();
  await expect(row(page, `Arc guide ${tag}.pdf`)).toHaveCount(0);

  // The job's page has a Files tab showing that folder.
  await page.goto(`/projects/${jobId}`);
  await revealCrmControl(page, 'tab-job-files');
  await page.getByTestId('tab-job-files').click();
  await expect(page.getByTestId('drive-browser')).toHaveAttribute('data-at', `job:${jobId}`);
  await expect(row(page, `Arc guide ${tag}.pdf`)).toBeVisible();

  // Trash and restore.
  await menu(page, `Arc guide ${tag}.pdf`, 'menu-trash');
  await expect(row(page, `Arc guide ${tag}.pdf`)).toHaveCount(0);
  await page.goto('/files/trash');
  const trashed = page.locator(`[data-testid="drive-trash-row"][data-name="Arc guide ${tag}.pdf"]`);
  await expect(trashed).toContainText('Clients › Smith Residence › Theater');
  await trashed.getByTestId('button-restore').click();
  await expect(trashed).toHaveCount(0);

  // The customer's page: the same folder, with the job inside.
  await page.goto(`/customers/${customerId}?tab=files`);
  await expect(page.getByTestId('drive-browser')).toHaveAttribute('data-at', `customer:${customerId}`);
  await row(page, 'Theater').getByTestId('open-folder').click();
  await expect(page.getByTestId('drive-breadcrumbs')).toContainText('Smith Residence');
  await expect(row(page, `Arc guide ${tag}.pdf`)).toBeVisible();

  // Search across folders.
  await page.goto('/files');
  await page.getByTestId('input-drive-search').fill(`arc guide ${tag}`);
  const hit = page.locator(`[data-testid="drive-search-hit"][data-name="Arc guide ${tag}.pdf"]`);
  await expect(hit).toContainText('Clients › Smith Residence › Theater');
  await hit.getByTestId('button-hit-folder').click();
  await expect(page).toHaveURL(new RegExp(`/files/job/${jobId}$`));
});

test('desktop: drag files onto a folder to upload them', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Drag and drop is a desktop feature.');
  await login(page, 'admin@e2e.test');
  const { jobId } = await ids(page);
  await page.goto(`/files/job/${jobId}`);
  await expect(page.getByTestId('drive-browser')).toBeVisible();
  const transfer = await page.evaluateHandle(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['%PDF-1.4 dragged'], 'Dragged plan.pdf', { type: 'application/pdf' }));
    return dt;
  });
  const target = page.getByTestId('drive-browser');
  await target.dispatchEvent('dragenter', { dataTransfer: transfer });
  await expect(page.getByTestId('drive-drop-overlay')).toBeVisible();
  await target.dispatchEvent('drop', { dataTransfer: transfer });
  await expect(row(page, 'Dragged plan.pdf')).toBeVisible();
  await expect(page.getByTestId('drive-drop-overlay')).toHaveCount(0);
});

test('a technician adds files to a job from the job page but cannot change company folders', async ({ page }, info) => {
  const tag = info.project.name;
  await login(page, 'tech@e2e.test');
  const { jobId } = await ids(page);
  await page.goto('/files');
  await expect(page.getByTestId('drive-browser')).toBeVisible();
  await expect(row(page, 'Clients')).toHaveCount(0);
  await expect(page.getByTestId('button-drive-upload')).toHaveCount(0);
  await expect(page.getByTestId('button-drive-new-folder')).toHaveCount(0);

  await page.goto(`/projects/${jobId}?tab=files`);
  await expect(page.getByTestId('drive-browser')).toHaveAttribute('data-at', `job:${jobId}`);
  if (tag === 'phone') await expect(page.getByTestId('button-drive-camera')).toBeVisible();
  await page.getByTestId('drive-upload-input').setInputFiles({ name: `Site photo ${tag}.png`, mimeType: 'image/png', buffer: PNG });
  await expect(row(page, `Site photo ${tag}.png`)).toBeVisible();
  // Their own file: rename and trash; someone else's (the admin's from the first test): open only.
  await row(page, `Site photo ${tag}.png`).getByTestId('button-drive-menu').click();
  await expect(page.getByTestId('menu-rename')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('menu-rename')).toHaveCount(0);
  const others = row(page, 'Dragged plan.pdf');
  if (await others.count()) {
    await others.getByTestId('button-drive-menu').click();
    await expect(page.getByTestId('menu-download')).toBeVisible();
    await expect(page.getByTestId('menu-rename')).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
  // No sideways scroll on a phone.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
