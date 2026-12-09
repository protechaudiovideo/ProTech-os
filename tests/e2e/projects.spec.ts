// Projects (the Replit materials checklist) in the browser, inside ProTech OS.
import { expect, test, type Page } from '@playwright/test';
import { PASSWORD } from './users';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test('a project manager creates a project and adds equipment', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  const name = `E2E Materials ${info.project.name}`;
  await login(page, 'pm@e2e.test');
  await page.getByTestId('card-module-projects').click();
  await expect(page).toHaveURL(/\/jobs$/);
  await expect(page.getByTestId('page-projects')).toBeVisible();

  // Create through the app's own API (the dialog is covered by its own fields below).
  const created = await page.evaluate(async (name) => {
    const r = await fetch('/api/projects/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, clientName: 'E2E Client' }) });
    return { status: r.status, body: await r.json() };
  }, name);
  expect(created.status).toBe(201);
  await page.reload();
  await expect(page.getByText(name).first()).toBeVisible();
  await page.getByText(name).first().click();
  await expect(page).toHaveURL(/\/jobs\/projects\//);
  await expect(page.getByText(name).first()).toBeVisible();

  const item = await page.evaluate(async (id) => {
    const r = await fetch(`/api/projects/projects/${id}/items`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ itemName: 'E2E Sonos Amp', qtyRequired: 1, system: 'Audio', location: 'Den' }) });
    return r.status;
  }, created.body.id);
  expect(item).toBe(201);
  await page.reload();
  // Desktop shows the item in an editable table row; phones show a card.
  await expect(page.getByRole('row', { name: /E2E Sonos Amp/ }).or(page.getByText('E2E Sonos Amp').filter({ visible: true })).first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('projects-detail.png'), fullPage: true });

  for (const tab of ['nav-settings', 'nav-projects']) {
    await page.getByTestId(tab).click();
  }
  await expect(page).toHaveURL(/\/jobs\/?$/);
  expect(errors.filter((e) => !/favicon|ResizeObserver/.test(e))).toEqual([]);
});

test('roles: a technician has no Projects; a virtual assistant can look but not change', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  await expect(page.getByTestId('card-module-projects')).toHaveCount(0);
  await page.context().clearCookies();
  await login(page, 'va@e2e.test');
  await page.goto('/jobs');
  await expect(page.getByTestId('page-projects')).toBeVisible();
  const status = await page.evaluate(async () => (await fetch('/api/projects/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'VA project' }) })).status);
  expect(status).toBe(403);
});
