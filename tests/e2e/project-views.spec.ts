import { expect, test, type Page } from '@playwright/test';

async function openProjects(page: Page, projects: unknown[], access: 'view' | 'edit' = 'edit', integrations = false) {
  const user = { id: 'tester', name: 'Reviewer', email: 'viewer@example.test', access: { projects: access, inventory: integrations ? 'edit' : 'none' } };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/engineering/tests') return route.fulfill({ json: { tasks: [], editor: false } });
    if (path === '/api/auth/state') return route.fulfill({ json: { user } });
    if (path === '/api/projects/auth/user') return route.fulfill({ json: {
      id: user.id, email: user.email, firstName: user.name, lastName: 'Tester', status: 'active',
      role: access === 'edit' ? 'manager' : 'user',
    } });
    if (path === '/api/projects/projects') return route.fulfill({ json: projects });
    if (path === '/api/projects/settings/features') return route.fulfill({ json: {
      features: { exports: true, package_sync: integrations, inventory_app: integrations, inventory_webhook: integrations },
    } });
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

test('Projects shows a client once, project scope and any distinct commercial business', async ({ page }) => {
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
    await expect(rows.last()).toContainText('Addition');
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

const sample = {
  id: 'review', name: 'Media room', status: 'Active', clientName: 'Jordan',
  totalItems: 1, percentComplete: 0, scopeOfWork: 'Install speakers.', wifiChangeRequested: true,
};

async function openSample(page: Page) {
  await page.route('**/api/projects/projects/review', route => route.fulfill({ json: sample }));
  await page.route('**/api/projects/projects/review/items', route => route.fulfill({ json: [{
    id: 'speaker', projectId: sample.id, itemName: 'Speaker', system: 'Audio', location: 'Den', qtyRequired: 1,
  }] }));
  await page.getByTestId('card-project-review').getByText('Jordan', { exact: true }).click();
  await expect(page.getByTestId('text-project-name')).toHaveText(sample.name);
}

test('Projects viewers can open details and export without being offered writes', async ({ page }) => {
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() !== 'GET' && request.url().includes('/api/projects/')) writes.push(request.url());
  });
  await openProjects(page, [sample], 'view');
  await page.getByTestId('button-project-menu-review').click();
  await expect(page.getByRole('menuitem')).toHaveText(['Export']);
  await expect(page.getByTestId('button-new-project')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await openSample(page);
  for (const id of ['button-edit-project-name', 'button-add-item', 'button-toggle-edit-mode']) {
    await expect(page.getByTestId(id)).toHaveCount(0);
  }
  await page.getByTestId('button-project-menu').click();
  await expect(page.getByRole('menuitem')).toHaveText(['Conduit Calculator', 'Export to CSV']);
  await page.keyboard.press('Escape');
  await page.getByTestId('button-item-menu-speaker').click();
  await expect(page.getByRole('menuitem')).toHaveText(['View Details']);
  await page.keyboard.press('Escape');
  await page.getByTestId('button-toggle-scope').click();
  await expect(page.getByTestId('text-scope-of-work')).toContainText('Install speakers.');
  await expect(page.getByRole('button', { name: 'Edit scope' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByTestId('button-toggle-wifi-details').click();
  await expect(page.getByTestId('project-wifi-details').getByText('Yes', { exact: true })).toBeVisible();
  await expect(page.getByTestId('button-edit-wifi-details')).toHaveCount(0);
  await expect(page.getByTestId('switch-wifi-change-requested')).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('Link to job fits beside a long project contact on narrow phones', async ({ page }) => {
  const project = { ...sample, clientName: 'Alexander Montgomery and Caroline Wade' };
  await page.setViewportSize({ width: 320, height: 568 });
  await openProjects(page, [project]);
  await page.route('**/api/projects/projects/review', route => route.fulfill({ json: project }));
  await page.route('**/api/jobs/links/projects/review', route => route.fulfill({ json: {
    module: 'projects', recordId: project.id, job: null, canEdit: true,
  } }));
  await page.getByTestId('card-project-review').click();
  const link = page.getByTestId('button-change-job');
  await expect(link).toBeVisible();
  await expect.poll(async () => (await measureRight(link)) - (await measureRight(page.getByTestId('project-contact-details')))).toBeLessThanOrEqual(1);

  function measureRight(control: ReturnType<Page['getByTestId']>) {
    return control.evaluate(el => el.getBoundingClientRect().right);
  }
});

test('Projects editors keep write controls and keyboard focus after cancelling contact changes', async ({ page }) => {
  await openProjects(page, [sample]);
  await expect(page.getByTestId('button-new-project').filter({ visible: true })).toBeVisible();
  await openSample(page);
  await expect(page.getByTestId('button-edit-project-name')).toBeVisible();
  await expect(page.getByTestId('button-toggle-edit-mode').filter({ visible: true })).toBeVisible();
  await page.getByTestId('button-toggle-contact-details').press('Enter');
  const edit = page.getByTestId('button-edit-contact-details');
  await edit.press('Enter');
  await expect(page.getByTestId('input-client-name')).toBeFocused();
  await page.getByTestId('button-cancel-contact-details').press('Enter');
  await expect(edit).toBeFocused();
  await page.getByTestId('button-toggle-wifi-details').click();
  await expect(page.getByTestId('button-edit-wifi-details')).toBeVisible();
  await expect(page.getByTestId('switch-wifi-change-requested')).toBeEnabled();
});

test('Projects shows the assigned site, keeps numbers searchable and never guesses a missing address', async ({ page }) => {
  await openProjects(page, [
    { id: 'house', displaySiteAddress: '15 Spruce St', dtoolsProjectNumber: 'P-89' },
    { id: 'shop', displaySiteAddress: '42 Maple St', dtoolsProjectNumber: 'P-890' },
    { id: 'unknown', displaySiteAddress: null, dtoolsProjectNumber: 'P-20', displayProjectName: 'Home theater installation' },
  ].map(row => ({ ...row, name: 'Alex Morgan #' + row.dtoolsProjectNumber, clientName: 'Alex Morgan', status: 'Active', totalItems: 4, percentComplete: 25 })));
  const results = page.getByTestId('project-results');
  const search = page.getByTestId('input-search-projects');
  for (const view of ['list', 'tile']) {
    await page.getByTestId(`button-projects-${view}-view`).click();
    await expect(results).not.toContainText('P-');
    await expect(page.getByTestId('card-project-house')).toContainText('15 Spruce St');
    await expect(results).not.toContainText('Site needs review');
    await expect(page.getByTestId('card-project-unknown')).toContainText('Home theater installation');
    await search.fill('theater');
    await expect(results.getByRole('link')).toHaveCount(1);
    await expect(results).toContainText('Home theater installation');
    await search.fill('p-890');
    await expect(results.getByRole('link')).toHaveCount(1);
    await expect(results).toContainText('42 Maple St');
    await search.fill('spruce');
    await expect(results.getByRole('link')).toHaveCount(1);
    await expect(results).toContainText('15 Spruce St');
    await search.fill('');
  }
});

test('field history preserves the job and equipment links without allowing another stock sync', async ({ page }) => {
  const jobId = crypto.randomUUID();
  const customerId = crypto.randomUUID();
  const original = { ...sample, id: 'original', status: 'Complete', coreProjectId: jobId };
  const history = { ...sample, status: 'Complete', coreProjectId: null, historyOfId: original.id, historyJobId: jobId };
  const stockRequests: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/reservation-overview') || (request.method() !== 'GET' && request.url().includes('/api/projects/'))) {
      stockRequests.push(request.url());
    }
  });
  await openProjects(page, [original, history], 'edit', true);
  await page.route('**/api/projects/projects/review', route => route.fulfill({ json: history }));
  await page.route('**/api/projects/projects/review/items', route => route.fulfill({ json: [{
    id: 'speaker', projectId: sample.id, itemName: 'Speaker', qtyRequired: 1, qtyInstalled: 1, lastUpdatedStatus1: 'Inventory',
  }] }));
  await page.route('**/api/jobs/links/projects/review', route => route.fulfill({ json: {
    module: 'projects', recordId: history.id, coreProjectId: jobId, historyOfId: original.id, canEdit: true,
    job: { id: jobId, name: original.name, customerId, customerName: original.clientName },
  } }));
  await page.getByTestId('tab-complete').click();
  const card = page.getByTestId('card-project-review');
  await expect(card).toContainText('Field history');
  await expect(page.getByTestId('card-project-original')).not.toContainText('Field history');
  await page.getByTestId('button-project-menu-review').click();
  await expect(page.getByRole('menuitem')).toHaveText(['Export']);
  await page.keyboard.press('Escape');
  await card.click();
  await expect(page.getByTestId('text-project-name')).toHaveText('Field history · Media room');
  await expect(page.getByTestId('link-current-equipment')).toHaveAttribute('href', '/jobs/projects/original');
  await expect(page.getByTestId('link-job')).toHaveAttribute('href', '/projects/' + jobId);
  await expect(page.getByTestId('link-project-customer')).toHaveAttribute('href', '/customers/' + customerId);
  await page.getByTestId('button-item-menu-speaker').click();
  await expect(page.getByRole('menuitem')).toHaveText(['View Details']);
  await page.keyboard.press('Escape');
  for (const id of ['button-change-job', 'button-edit-project-name', 'button-sync-packages', 'button-add-item',
    'button-toggle-edit-mode', 'job-stock', 'button-stage-selected', 'button-ready-toggle-speaker', 'button-toggle-ready-speaker']) {
    await expect(page.getByTestId(id)).toHaveCount(0);
  }
  expect(stockRequests).toEqual([]);
});
