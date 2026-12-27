import { expect, test } from '@playwright/test';

test('Photos jumps across batches and the Clients rail reaches another page', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  const user = { id: 'tester', name: 'Reviewer', email: 'viewer@example.test', access: { photos: 'view', crm: 'view' } };
  const projects = Array.from({ length: 234 }, (_, i) => ({
    key: 'job-' + i, kind: 'job', name: String.fromCharCode(65 + Math.floor(i / 9)) + ' House ' + (9 - i % 9),
    count: 1, cover: null, lastAt: null,
  }));
  let numeric = false;
  await page.route('**/api/**', route => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname === '/api/auth/state') return route.fulfill({ json: { user } });
    if (pathname === '/api/photos/projects') {
      const folders = numeric ? [...projects, { ...projects[0], key: 'number', name: '12 Main' }] : projects;
      const offset = Number(searchParams.get('offset'));
      const limit = Number(searchParams.get('limit'));
      return route.fulfill({ json: {
        projects: folders.slice(offset, offset + limit), total: folders.length,
        totals: { photos: projects.length, noJob: 0 }, permissions: { take: false, delete: false },
      } });
    }
    if (pathname === '/api/crm/customers') {
      expect(searchParams.has('kind')).toBe(false);
      const page = Number(searchParams.get('page'));
      const start = (page - 1) * 50;
      const items = projects.slice(start, start + 50).map(p => ({
        id: p.key, displayName: p.name, kind: 'residential', isActive: true,
      }));
      const offsets = Object.fromEntries(projects.filter((_, i) => i % 9 === 0).map((p, i) => [p.name[0], i * 9]));
      return route.fulfill({ json: { items, page, pageSize: 50, total: projects.length, offsets } });
    }
    return route.fulfill({ json: [] });
  });

  await page.goto('/photos');
  const rail = page.getByRole('slider', { name: 'Jump to letter' });
  await expect(rail).toBeVisible();
  await expect(page.getByTestId('list-photo-projects').locator('li').first()).toContainText('A House 1');
  await expect(rail.locator('.alpha-label')).toHaveText(Array.from('A•C•E•G•I•K•M•O•Q•S•U•W•Y•Z•#'));
  await expect(rail).toHaveAttribute('aria-valuemax', '27');
  await page.getByTestId('project-job-116').evaluate(row => row.scrollIntoView({ block: 'start' }));
  await expect(rail).toHaveAttribute('aria-valuetext', 'M');
  await expect(rail.locator('[data-current]')).toHaveText('M');
  const move = async (letter: string) => {
    const box = (await rail.locator('[data-initial="' + letter + '"]').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  };
  await move('B');
  await page.mouse.down();
  await move('M');
  await expect(page.getByTestId('project-job-116')).toBeInViewport();
  await move('Y');
  await page.mouse.up();
  await expect(page.getByTestId('project-job-224')).toBeInViewport();
  await rail.press('End');
  await expect(page.getByTestId('project-job-225')).toBeInViewport();
  numeric = true;
  await page.reload();
  await rail.locator('[data-initial="#"]').click();
  await expect(page.getByTestId('project-number')).toBeInViewport();
  await expect(rail).toHaveAttribute('aria-valuetext', '#');
  await page.goto('/customers');
  await expect(page.getByRole('heading', { name: 'Clients', exact: true })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Status' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Type', exact: true })).toHaveCount(0);
  await rail.getByText('Z', { exact: true }).click();
  await expect(page.getByTestId('row-customer-job-225')).toBeInViewport();
  await rail.press('Home');
  await expect(page.getByTestId('row-customer-job-0')).toBeInViewport();
});
