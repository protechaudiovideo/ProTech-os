// Admin → Data move in the browser: the per-app cards (configured or not, never the address), a
// finished run's steps, checks and unmatched lists with the CSV download, and admin-only access.
// The e2e server has no source addresses, so a finished KGEAR run is written straight into its database.
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { PASSWORD } from './users';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

test.beforeAll(async () => {
  const c = new pg.Client({ connectionString: E2E_DB });
  await c.connect();
  try {
    const have = await c.query("select 1 from datamove.runs where app = 'kgear'");
    if (have.rowCount) return;
    const run = await c.query(
      "insert into datamove.runs (app, kind, status, environment, ticks, started_at, finished_at) values ('kgear', 'rehearsal', 'done', 'preview', 2, now() - interval '3 minutes', now()) returning id",
    );
    const id = run.rows[0].id;
    await c.query(
      `insert into datamove.steps (run_id, key, position, status, cursor, rows_read, rows_written, rows_skipped, skipped) values ($1, 'projects', 0, 'done', '7', 6, 3, 3, '{"owner has no ProTech OS user": 3}')`,
      [id],
    );
    await c.query(
      `insert into datamove.checks (run_id, step, kind, status, message) values
        ($1, null, 'tables', 'pass', 'All 3 source tables are known to the copy.'),
        ($1, 'projects', 'columns', 'warn', 'public.projects has 1 column the copy does not know (not copied): color.'),
        ($1, 'projects', 'count', 'warn', 'Source 6 rows, 3 skipped (owner has no ProTech OS user: 3), ProTech OS has 3 of the 6 to copy.'),
        ($1, 'projects', 'sample', 'pass', '3 random copied rows match the source field by field.')`,
      [id],
    );
    await c.query(
      `insert into datamove.unmatched (run_id, kind, key, label, rows, details) values
        ($1, 'person', 'sam@soundco.example', 'Sam Dealer', 2, '{"what": {"KGEAR projects": 2}, "examples": ["projects #3"]}')`,
      [id],
    );
  } finally {
    await c.end();
  }
});

test('admins see each app, its last run, the checks and the unmatched people', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  if (isMobile) await page.getByTestId('button-sidebar-toggle').click();
  await page.getByTestId('nav-settings-hub').click();
  if (isMobile) await expect(page.getByTestId('apps-panel')).toHaveCount(0);
  await page.getByTestId('settings-maintenance').click();
  await page.getByTestId('settings-hub').locator('a[href="/admin/data-move"]').click();
  await expect(page).toHaveURL(/\/admin\/data-move$/);
  await expect(page.getByTestId('text-page-title')).toHaveText('Data move');
  await expect(page.getByTestId('text-datamove-environment')).toContainText('rehearsal');

  const kgear = page.getByTestId('card-datamove-kgear');
  await expect(kgear.getByTestId('text-configured-kgear')).toContainText('SRC_KGEAR_DATABASE_URL needs adding in Vercel');
  await expect(kgear.getByTestId('button-start-kgear')).toBeDisabled();
  await expect(kgear.getByTestId('row-step-kgear-projects')).toContainText('Saved projects');
  await expect(kgear.getByTestId('row-step-kgear-projects')).toContainText('Done');
  const checks = kgear.getByTestId('list-checks-kgear');
  await expect(checks).toContainText('All 3 source tables are known to the copy.');
  await expect(checks).toContainText('not copied): color.');
  await expect(checks.getByLabel('warning')).toHaveCount(2);
  await expect(checks.getByLabel('pass')).toHaveCount(2);
  await expect(kgear.getByTestId('unmatched-people-kgear')).toContainText('Sam Dealer');
  await expect(kgear.getByTestId('unmatched-people-kgear')).toContainText('2 KGEAR projects');

  const [download] = await Promise.all([page.waitForEvent('download'), kgear.getByTestId('unmatched-people-kgear-csv').click()]);
  expect(download.suggestedFilename()).toMatch(/^datamove-kgear-run\d+-unmatched-people\.csv$/);

  const origin = page.getByTestId('card-datamove-origin');
  await expect(origin.getByTestId('text-no-run-origin')).toContainText('Not copied yet. Copies speakers, amplifiers, saved projects, datasheet upload records.');
  await origin.getByText('Not copied on purpose').click();
  await expect(origin).toContainText('role_permissions');
});

test('only admins have the Data move page', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await page.goto('/settings');
  await page.getByTestId('search-settings').fill('admin');
  const hub = page.getByTestId('settings-hub');
  await expect(hub.locator('a[href="/admin/automations"]')).toBeVisible();
  await expect(hub.locator('a[href="/admin/data-move"]')).toHaveCount(0);
  await page.goto('/admin/data-move');
  await expect(page.getByTestId('text-not-found')).toBeVisible();
  expect((await page.request.get('/api/admin/datamove')).status()).toBe(403);
});
