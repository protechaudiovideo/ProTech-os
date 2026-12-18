import { expect, test, type Page } from '@playwright/test';

async function openProjects(page: Page, projects: unknown[]) {
  const user = { id: 'tester', name: 'Reviewer', email: 'viewer@example.test', access: { projects: 'edit' } };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/state') return route.fulfill({ json: { user } });
    if (path === '/api/projects/projects') return route.fulfill({ json: projects });
    if (path === '/api/projects/settings/features') return route.fulfill({ json: { features: { exports: true } } });
    return route.fulfill({ json: [] });
  });
  await page.goto('/jobs');
}

test('Projects keeps the selected layout, filtered results and project actions', async ({ page }) => {
  await openProjects(page, ['Alder', 'Brook', 'Cedar', 'Dale'].map((name, i) => ({
    id: String(i), name: name + (i === 3 ? ' Green' : ' West'), clientName: name, status: i < 2 ? 'Active' : 'Complete',
    totalItems: 12, percentComplete: i < 2 ? 25 : 100,
  })));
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

test('Projects sorts lists and tiles by name or latest update and remembers the choice', async ({ page }) => {
  const older = ['Hill', 'Ivy', 'Juniper', 'Lake', 'Maple', 'Oak', 'Pine', 'Willow'];
  await openProjects(page, [
    { name: 'Cedar', updatedAt: '2026-06-02T12:00:00Z' },
    { name: 'Alder', createdAt: null },
    { name: 'Brook', updatedAt: 'invalid', createdAt: '2026-06-02T12:00:00Z' },
    { name: 'Elm', createdAt: '2026-01-01T12:00:00Z', updatedAt: '2026-06-02T14:00:00Z', clientName: 'East' },
    { name: 'Dale', createdAt: '2026-03-01T12:00:00Z' },
    ...older.map(name => ({ name, clientName: 'East', updatedAt: '2025-01-01T12:00:00Z' })),
    { name: 'Fir', createdAt: '2026-01-01T12:00:00Z', status: 'Complete' },
    { name: 'Grove', createdAt: '2026-02-01T12:00:00Z', status: 'Complete' },
  ].map((project, i) => ({
    id: String(i), status: 'Active', totalItems: 2, percentComplete: 50, ...project,
    name: project.name + ('clientName' in project ? ' East' : ' West'), clientName: project.name,
  })));
  const sort = page.getByTestId('button-project-sort');
  const alphabetical = page.getByRole('menuitemradio', { name: 'Alphabetical' });
  const recent = page.getByRole('menuitemradio', { name: 'Most recent' });
  const rows = page.getByTestId('project-results').getByRole('link');
  const rail = page.getByRole('slider', { name: 'Jump to letter' });
  const byName = ['Alder', 'Brook', 'Cedar', 'Dale', 'Elm', ...older];
  const byDate = ['Elm', 'Brook', 'Cedar', 'Dale', ...older, 'Alder'];
  await page.getByTestId('button-projects-list-view').click();
  await expect(rows).toHaveCount(byName.length);
  await expect(rows).toContainText(byName);
  await expect(rail).toBeVisible();
  await sort.click();
  await expect(alphabetical).toBeChecked();
  await recent.click();
  await expect(rows).toContainText(byDate);
  await expect(rail).toBeHidden();
  await page.getByTestId('button-projects-tile-view').click();
  await expect(rows).toContainText(byDate);
  await page.reload();
  await expect(rows).toContainText(byDate);
  await page.getByTestId('input-search-projects').fill('West');
  await expect(rows).toHaveCount(4);
  await expect(rows).toContainText(['Brook', 'Cedar', 'Dale', 'Alder']);
  await page.getByTestId('tab-complete').click();
  await expect(rows).toContainText(['Grove', 'Fir']);
  await sort.click();
  await expect(recent).toBeChecked();
  await alphabetical.click();
  await expect(rows).toContainText(['Fir', 'Grove']);
  await expect(page.getByTestId('input-search-projects')).toHaveValue('West');
  await page.reload();
  await expect(rows).toContainText(byName);
  await expect(rail).toBeVisible();
});

test('Projects shows a client once and only a distinct commercial business underneath', async ({ page }) => {
  await openProjects(page, [
    { id: 'a', name: 'Addition', clientName: 'Zoe Smith' },
    { id: 'b', name: 'Zoo', clientName: 'Bistro', displayClientName: 'Amy Lee', commercialName: 'Bistro' },
    { id: 'c', name: 'Second site', clientName: 'Beacon', commercialName: 'BEACON' },
    { id: 'd', name: 'Workshop', clientName: null },
  ].map(row => ({ ...row, status: 'Active', totalItems: 12, percentComplete: 25 })));
  for (const view of ['list', 'tile']) {
    await page.getByTestId(`button-projects-${view}-view`).click();
    const rows = page.getByTestId('project-results').getByRole('link');
    await expect(rows).toContainText(['Amy Lee', 'Beacon', 'Workshop', 'Zoe Smith']);
    await expect(rows.first()).toContainText('Bistro');
    await expect(rows.nth(1)).not.toContainText('BEACON');
    await expect(rows.last()).not.toContainText('Addition');
    const search = page.getByTestId('input-search-projects');
    await search.fill('bistro');
    await expect(rows).toHaveCount(1);
    await expect(rows).toHaveAttribute('href', /\/zoo$/);
    await search.fill('');
  }
});

test('Projects distinguishes jobs with the same client in both views', async ({ page }) => {
  await openProjects(page, [
    { id: 'a', name: 'Home theater' },
    { id: 'b', name: 'Patio speakers' },
    { id: 'c', name: 'Patio speakers' },
  ].map(row => ({ ...row, clientName: 'Alex Morgan', status: 'Active', totalItems: 6, percentComplete: 50 })));
  for (const view of ['list', 'tile']) {
    await page.getByTestId(`button-projects-${view}-view`).click();
    const rows = page.getByTestId('project-results').getByRole('link');
    await expect(rows).toHaveCount(3);
    await expect(rows).toContainText(['Home theater', 'Patio speakers', 'Patio speakers']);
    expect(new Set(await rows.allTextContents()).size).toBe(3);
  }
});
