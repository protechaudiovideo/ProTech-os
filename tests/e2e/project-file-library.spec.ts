import { expect, test } from '@playwright/test';
import { login } from './login';
import { openSection } from './nav';

const libraries = [
  { path: '/purchasing/inbox', id: 'vendor-quotes', label: 'Vendor quotes', category: 'Vendor Quote', file: 'Acme 2.1 TV system quote 5125, revision 3.pdf' },
  { path: '/files', id: 'report-originals', label: 'Report originals', category: 'Report Source', file: 'Site walkthrough, Dec 12, 2026 · Original report.pdf' },
  { path: '/rack-builder', id: 'rack-designs', label: 'Rack designs', category: 'Rack Design', file: 'Basement 27U rolling rack · Design revision 2.txt' },
];

test('project files stay in their module, with searchable names and a direct download', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const requests: string[] = [];
  await page.route('**/api/projects/file-library?*', route => {
    const params = new URL(route.request().url()).searchParams;
    const entry = libraries.find(item => item.category === params.get('category'))!;
    requests.push(entry.category);
    return route.fulfill({ json: ['Willow residence', 'Museum of Art and Contemporary Film'].map((projectName, i) => ({
      id: 'file-' + i, projectId: 'project-' + i, projectName, jobId: null, fileName: entry.file, category: entry.category,
      createdAt: '2026-12-22T15:10:00Z',
    })) });
  });
  for (const library of libraries) {
    await page.goto(library.path);
    const count = requests.length;
    await openSection(page, library.id);
    const dialog = page.getByRole('dialog', { name: library.label });
    const search = dialog.getByRole('searchbox');
    await expect(search).toBeVisible();
    expect(requests.slice(count)).toEqual([library.category]);
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(dialog.getByRole('link')).toHaveCount(2);
    await search.fill('MUSEUM');
    const link = dialog.getByRole('link');
    await expect(link).toHaveText(new RegExp('Museum of Art'));
    await expect(link).toHaveAttribute('href', '/api/projects/project-documents/file-1/file?download=1');
    if (library.category === 'Report Source') {
      await expect(dialog.getByRole('button', { name: /^Rename / })).toHaveCount(0);
    } else {
      await dialog.getByRole('button', { name: /^Rename / }).click();
      const rename = page.getByRole('dialog', { name: 'Rename document' });
      await expect(rename.getByLabel('Display name')).toHaveValue(library.file);
      await rename.getByRole('button', { name: 'Cancel' }).click();
      await expect(search).toHaveValue('MUSEUM');
    }
    await search.fill('unknown');
    await dialog.getByRole('button', { name: 'Clear filter' }).click();
    await expect(dialog.getByRole('link')).toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.locator('[data-testid=tab-more]:visible, [data-testid=section-picker]:visible').first()).toBeFocused();
  }
});

test('managers can open rack designs while price and source libraries remain private', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  for (const library of libraries.slice(0, 2)) {
    await page.goto(library.path);
    await page.locator('.pilot-sections:visible, [data-testid=section-picker]:visible').first().waitFor();
    const menu = page.locator('[data-testid=tab-more]:visible, [data-testid=section-picker]:visible').first();
    if (await menu.count()) await menu.click();
    await expect(page.getByTestId(library.id)).toHaveCount(0);
  }
  await page.route('**/api/projects/file-library?*', route => route.fulfill({ json: [] }));
  await page.goto('/rack-builder');
  await openSection(page, 'rack-designs');
  await expect(page.getByRole('dialog', { name: 'Rack designs' })).toContainText('No files yet.');
});
