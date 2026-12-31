import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

test.use({ serviceWorkers: 'block' });

const file = (name: string) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF') });

async function openDocuments(page: Page, email: string) {
  await login(page, email);
  const res = await page.request.post('/api/projects/projects', { data: { name: 'Fixture media room' } });
  expect(res.ok()).toBe(true);
  const { id } = await res.json();
  await page.goto('/jobs/projects/' + id);
  await page.getByTestId('button-project-documents').filter({ visible: true }).click();
  const panel = page.getByTestId('section-project-documents');
  await expect(panel.getByText('No project documents yet')).toBeVisible();
  return { id, panel, picker: panel.locator('input[type=file]') };
}

test('file review routes private quotes, keeps failed names, and saves a rename without changing the file', async ({ page }) => {
  const { id, panel, picker } = await openDocuments(page, 'admin@e2e.test');
  const quote = 'KARRAY_TV2.1_RUMBLE_KZ14_4575.pdf';
  const plan = 'floor_plan.pdf';
  await picker.setInputFiles([file(quote), file(plan)]);
  await expect(panel.getByLabel('Category for ' + quote)).toHaveText('Vendor Quote');
  await expect(panel.getByLabel('Display name for ' + quote)).toHaveValue(/K-array.*2\.1.*KZ14.*Quote.*4575/i);
  await expect(panel.getByLabel('Category for ' + plan)).toHaveText('Floor Plan');
  const field = panel.getByLabel('Display name for ' + plan);
  await field.fill('Theater floor plan');
  let uploads = 0;
  await page.route('**/api/projects/projects/' + id + '/documents', async route => {
    if (route.request().method() === 'POST' && ++uploads === 2) {
      await route.fulfill({ status: 503, json: { message: 'Temporary filing failure.' } });
    } else await route.continue();
  });
  await panel.getByRole('button', { name: 'Upload 2 files' }).click();
  await expect(panel.getByRole('alert')).toHaveText('Temporary filing failure.');
  await expect(field).toHaveValue('Theater floor plan');
  await expect(panel.getByLabel('Display name for ' + quote)).toHaveCount(0);
  await panel.getByRole('button', { name: 'Upload 1 file' }).click();
  const rename = panel.getByRole('button', { name: 'Rename Theater floor plan.pdf' });
  await expect(rename).toBeVisible();
  expect(uploads).toBe(3);
  const library = await page.request.get('/api/projects/file-library?category=Vendor%20Quote');
  expect(library.ok()).toBe(true);
  const quotes = (await library.json()).filter((row: { projectId: string }) => row.projectId === id);
  expect(quotes).toHaveLength(1);
  expect(quotes[0].fileName).toMatch(/K-array.*2\.1.*KZ14.*Quote.*4575/i);
  await expect(panel.getByText(/KZ14/)).toHaveCount(0);
  const link = panel.getByRole('link', { name: 'Download Theater floor plan.pdf' });
  const original = await link.getAttribute('href');
  await rename.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Rename document' });
  await dialog.getByLabel('Display name').fill('Level 2 floor plan');
  await page.keyboard.press('Escape');
  await expect(rename).toBeFocused();
  await rename.click();
  await dialog.getByLabel('Display name').fill('Level 2 floor plan');
  await dialog.getByRole('button', { name: 'Save name' }).click();
  await expect(panel.getByRole('link', { name: 'Download Level 2 floor plan.pdf' })).toHaveAttribute('href', original!);
  await page.reload();
  await page.getByTestId('button-project-documents').filter({ visible: true }).click();
  await expect(panel.getByText('Level 2 floor plan.pdf')).toBeVisible();
});

test('reports and manuals stay out of Documents and project managers cannot upload vendor prices', async ({ page }) => {
  const { panel, picker } = await openDocuments(page, 'pm@e2e.test');
  await panel.getByRole('combobox', { name: 'Document category' }).click();
  await expect(page.getByRole('option', { name: 'Other' })).toBeVisible();
  await expect(page.getByRole('option', { name: 'Vendor Quote' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  for (const [name, advice] of [
    ['Daily_Project_Report_2026-12-10.pdf', /Reports/],
    ['Receiver_User_Guide.pdf', /Product manuals/],
    ['TV 2.1 RUBLE SUB.pdf', /administrator/],
  ] as const) {
    await picker.setInputFiles(file(name));
    await expect(panel.getByRole('alert')).toHaveText(advice);
    await panel.getByLabel('Display name for ' + name).fill('Theater wiring.pdf');
    await expect(panel.getByRole('button', { name: 'Upload 1 file' })).toBeDisabled();
    await panel.getByRole('button', { name: 'Remove ' + name }).click();
  }
});
