import { expect, test } from '@playwright/test';

test('Projects keeps the selected layout, filtered results and project actions', async ({ page }) => {
  const user = { id: 'tester', name: 'Reviewer', email: 'viewer@example.test', access: { projects: 'edit' } };
  const projects = ['Alder', 'Brook', 'Cedar', 'Dale'].map((name, i) => ({
    id: String(i), name, clientName: i === 3 ? 'Green' : 'West', status: i < 2 ? 'Active' : 'Complete',
    totalItems: 12, percentComplete: i < 2 ? 25 : 100,
  }));
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/state') return route.fulfill({ json: { user } });
    if (path === '/api/projects/projects') return route.fulfill({ json: projects });
    if (path === '/api/projects/settings/features') return route.fulfill({ json: { features: { exports: true } } });
    return route.fulfill({ json: [] });
  });
  await page.goto('/jobs');
  const list = page.getByRole('button', { name: 'List view', exact: true });
  const tile = page.getByRole('button', { name: 'Tile view', exact: true });
  const results = page.getByTestId('project-results');
  await expect(page.getByTestId('card-project-0')).toBeVisible();
  await expect(page.viewportSize()!.width < 768 ? list : tile).toHaveAttribute('aria-pressed', 'true');
  await list.click();
  await expect(results).toHaveAttribute('data-view', 'list');
  const rows = results.getByRole('link');
  const tops = () => rows.evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().top)));
  await expect.poll(async () => new Set(await tops()).size).toBe(2);
  await tile.click();
  await expect(results).toHaveAttribute('data-view', 'tile');
  await expect.poll(async () => new Set(await tops()).size).toBe(1);
  await page.getByTestId('tab-complete').click();
  await page.getByTestId('input-search-projects').fill('West');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Cedar');
  const href = await rows.getAttribute('href');
  expect(href).toContain('cedar');
  await list.click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveAttribute('href', href!);
  await page.getByTestId('button-project-menu-2').click();
  await expect(page.getByTestId('menu-duplicate-2')).toBeVisible();
  await page.getByTestId('menu-delete-2').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(rows).toHaveAttribute('href', href!);
  await page.reload();
  await expect(list).toHaveAttribute('aria-pressed', 'true');
  await tile.click();
  await page.reload();
  await expect(tile).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('card-project-1')).toBeVisible();
});
