// CompanyCam move in the browser (docs/features/companycam-move.md), desktop and phone: the Integrations card takes an
// access token (tested, sealed, never shown again) and says "Connected as <company>"; Admin → Data move → CompanyCam
// runs a dry run, shows the counts and how projects matched, and the review list settles the rest (pick a customer
// and job, keep as its own customer). The e2e server answers CompanyCam calls with an in-process fake
// (COMPANYCAM_FAKE=1); an import's results are written straight into the database for the progress view.
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { FAKE_TOKEN } from '../../server/datamove/companycam/fake';
import { login } from './login';

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

async function withDb<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: E2E_DB });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

test.beforeEach(async () => {
  await withDb(async (c) => {
    await c.query('truncate datamove.companycam_connection, datamove.companycam_runs, datamove.companycam_projects, datamove.companycam_photos restart identity');
    await c.query("delete from datamove.lease where name = 'companycam-move'");
    await c.query("delete from core.customers where source = 'companycam'");
  });
});

async function connect(page: Page) {
  await page.goto('/admin/integrations?section=companycam');
  const card = page.getByTestId('card-integration-companycam');
  await expect(card.getByTestId('badge-companycam-status')).toHaveText('Off');
  await card.getByTestId('input-companycam-token').fill(FAKE_TOKEN);
  await card.getByTestId('button-companycam-connect').click();
  await expect(card.getByTestId('text-companycam-connection')).toContainText('Connected as ProTech Audio & Video (fake CompanyCam)');
  return card;
}

test('Integrations → CompanyCam: paste a token, see the company, disconnect', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/integrations?section=companycam');
  const card = page.getByTestId('card-integration-companycam');
  await expect(card.getByTestId('text-companycam-connection')).toContainText('Not connected');
  await card.getByTestId('details-companycam-howto').locator('summary').click();
  await expect(card.getByTestId('details-companycam-howto')).toContainText('app.companycam.com/access_tokens');

  // A wrong token is refused (the fake CompanyCam answers 401).
  await card.getByTestId('input-companycam-token').fill('not-the-right-token-0123456789');
  await card.getByTestId('button-companycam-connect').click();
  await expect(page.getByText('CompanyCam did not accept that token.').first()).toBeVisible();
  await expect(card.getByTestId('badge-companycam-status')).toHaveText('Off');

  await card.getByTestId('input-companycam-token').fill(FAKE_TOKEN);
  await card.getByTestId('button-companycam-connect').click();
  await expect(card.getByTestId('badge-companycam-status')).toHaveText('Connected');
  await expect(card.getByTestId('text-companycam-connection')).toContainText('Connected as ProTech Audio & Video (fake CompanyCam)');
  await expect(card.getByTestId('text-companycam-connection')).toContainText(`Token of Ben Owner, ends in …${FAKE_TOKEN.slice(-4)}`);
  await expect(card.getByTestId('input-companycam-token')).toHaveValue('');
  expect(await page.content()).not.toContain(FAKE_TOKEN);
  await noSidewaysScroll(page);

  await card.getByTestId('button-companycam-disconnect').click();
  await expect(card.getByTestId('badge-companycam-status')).toHaveText('Off');
  expect(errors).toEqual([]);
});

test('Data move → CompanyCam: dry run, matching, the review list and progress', async ({ page, isMobile }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await login(page, 'admin@e2e.test');

  // Not connected: the runs cannot start.
  await page.goto('/admin/data-move/companycam');
  await expect(page.getByTestId('text-companycam-move-connection')).toContainText('not connected');
  await expect(page.getByTestId('button-companycam-dry-run')).toHaveCount(0);

  const card = await connect(page);
  await card.getByTestId('link-companycam-move').click();
  await expect(page).toHaveURL(/\/admin\/data-move\/companycam$/);
  await expect(page.getByTestId('text-page-title')).toHaveText('CompanyCam photo move');
  const settings = page.getByRole('navigation', { name: 'Settings categories' });
  if (!isMobile) {
    await expect(settings.getByRole('link', { name: 'Photo archive' })).toHaveAttribute('aria-current', 'page');
  } else {
    await page.getByTestId('section-picker').click();
    await expect(page.getByTestId('tab-datamove-companycam')).toHaveAttribute('aria-current', 'page');
    await page.keyboard.press('Escape');
  }
  await expect(page.getByTestId('text-companycam-move-connection')).toContainText('Connected as ProTech Audio & Video (fake CompanyCam)');
  await expect(page.getByTestId('text-no-import')).toBeVisible();

  // Dry run: counts, the size estimate, and how the projects matched.
  await page.getByTestId('button-companycam-dry-run').click();
  const dry = page.getByTestId('card-companycam-dry-run');
  await expect(dry.getByTestId('text-dry-projects')).toContainText('3', { timeout: 20_000 });
  await expect(dry.getByTestId('text-dry-projects')).toContainText('1 archived');
  await expect(dry.getByTestId('text-dry-photos')).toContainText('4');
  await expect(dry.getByTestId('text-dry-users')).toContainText('2');
  await expect(dry.getByTestId('text-dry-size')).toContainText('MB');
  await expect(dry.getByTestId('text-dry-match')).toContainText('1 project(s) matched a customer by themselves, 2 wait for you');
  await expect(dry.getByTestId('list-dry-notes')).toContainText('original_annotation');

  // The matched project: by address, with its job.
  const projects = page.getByTestId('card-companycam-projects');
  await expect(projects.getByTestId('row-project-p-1')).toContainText('Smith Residence · P-2001 Theater (by address)');

  // Review list: keep one as its own customer, pick the customer and job for the other.
  const review = page.getByTestId('card-companycam-review');
  await expect(review.getByTestId('badge-review-count')).toHaveText('2');
  await review.getByTestId('row-review-p-3').getByTestId('button-own-p-3').click();
  await expect(review.getByTestId('row-review-p-3')).toHaveCount(0);
  await review.getByTestId('button-pick-p-2').click();
  const dialog = page.getByTestId('dialog-companycam-pick');
  await dialog.getByTestId('input-companycam-pick-search').fill('Smith');
  await dialog.getByTestId('input-companycam-pick-search').press('Enter');
  await dialog.getByRole('button', { name: /Smith Residence/ }).click();
  await dialog.getByLabel('P-2001 Theater').check();
  await dialog.getByTestId('button-companycam-pick-save').click();
  await expect(dialog).toHaveCount(0);
  await expect(review.getByTestId('text-review-empty')).toBeVisible();
  await expect(projects.getByTestId('row-project-p-2')).toContainText('Smith Residence · P-2001 Theater (picked by you)');
  // Its own customer, named after the project (it has no contact).
  await expect(projects.getByTestId('row-project-p-3')).toContainText('→ Mystery shed (its own customer)');
  await noSidewaysScroll(page);

  // An import's results (the e2e server has no Photos store yet; the import itself is covered by the server tests).
  await withDb(async (c) => {
    await c.query(`insert into datamove.companycam_runs (mode, status, phase, options, counts, started_by_name, started_at, finished_at, ticks)
      values ('import', 'done', null, '{"concurrency":6,"comments":true}', $1, 'Ada Admin', now() - interval '10 minutes', now(), 9)`,
    [JSON.stringify({ copied: 3, skipped: 0, failed: 1, bytes: 9_500_000, apiCalls: 41, downloads: 10, activeMs: 120_000, projectsDone: 3, verifiedProjects: 3 })]);
    await c.query(`insert into datamove.companycam_photos (cc_id, cc_project_id, status, bytes, attempts, last_error) values
      ('ph-1', 'p-1', 'copied', 3000000, 0, null), ('ph-2', 'p-1', 'copied', 3500000, 0, null), ('ph-3', 'p-2', 'copied', 3000000, 0, null),
      ('ph-4', 'p-3', 'failed', 0, 5, 'CompanyCam''s image server answered 404.')`);
    await c.query(`update datamove.companycam_projects set import_state = 'done', verify_state = 'done',
      cc_photo_count = case cc_id when 'p-1' then 2 else 1 end, verified_cc_count = case cc_id when 'p-1' then 2 else 1 end,
      verified_local_count = case cc_id when 'p-1' then 2 when 'p-2' then 1 else 0 end`);
  });
  await page.reload();
  const progress = page.getByTestId('card-companycam-progress');
  await expect(progress.getByTestId('stat-projects-done')).toContainText('3 of 3');
  await expect(progress.getByTestId('stat-photos-copied')).toContainText('3');
  await expect(progress.getByTestId('stat-photos-copied')).toContainText('of 4 in CompanyCam');
  await expect(progress.getByTestId('stat-photos-failed')).toContainText('1');
  await expect(progress.getByTestId('stat-bytes')).toContainText('9.1 MB');
  await expect(progress.getByTestId('text-companycam-run')).toContainText('Done');
  await expect(progress.getByTestId('text-companycam-verify')).toContainText('3 project(s) checked against CompanyCam; 1 still differ');
  await expect(projects.getByTestId('row-project-p-1')).toContainText('Counts match');
  await expect(projects.getByTestId('row-project-p-3')).toContainText('0 of 1');
  await expect(page.getByTestId('list-companycam-failed')).toContainText('answered 404');
  await noSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test('non-admins cannot open the CompanyCam move', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/admin/data-move/companycam');
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('CompanyCam photo move')).toHaveCount(0);
  expect((await page.request.get('/api/admin/datamove/companycam')).status()).toBe(403);
  await page.goto('/admin/integrations');
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('card-integration-companycam')).toHaveCount(0);
});

test('verified archive shows a receipt instead of prompting admins to reconnect', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.route('**/api/admin/datamove/companycam/connection', r => r.fulfill({ json: { connected: false, retired: true } }));
  await page.goto('/admin/integrations');
  await expect(page.getByTestId('service-plaud')).toBeVisible();
  await expect(page.getByTestId('service-companycam')).toHaveCount(0);
  await expect(page.getByTestId('card-integration-companycam')).toHaveCount(0);
  await page.route('**/api/admin/datamove/companycam', r => r.fulfill({ json: {
    connection: { connected: false }, run: null, photos: { withWarnings: 1 },
    archive: { verified: 42, projects: 3, checkedAt: '2026-11-15T12:00:00Z' },
  } }));
  await page.goto('/admin/data-move/companycam');
  const receipt = page.getByTestId('photo-archive-receipt');
  await expect(receipt).toContainText('42 originals matched across 3 projects');
  await expect(receipt).toContainText('1 with a warning');
  await expect(receipt.getByRole('link', { name: 'Review unassigned photos' })).toHaveAttribute('href', '/photos/none');
  await expect(page.getByTestId('button-companycam-import')).toHaveCount(0);
  await noSidewaysScroll(page);
});

test('organize a reviewed archive group without selecting weaker suggestions', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const path = '**/api/admin/datamove/companycam';
  await page.route(path, r => r.fulfill({ json: { connection: { connected: false }, run: null, photos: { withWarnings: 0 },
    archive: { verified: 6, projects: 3, checkedAt: '2026-12-19T08:00:00Z' } } }));
  let moved = false;
  await page.route(path + '/folders', r => {
    if (r.request().method() === 'POST') {
      expect(r.request().postDataJSON().moves).toEqual([{ id: 1, revision:'one', customerId: 'a', jobId: null }]);
      moved = true;
      return r.fulfill({ json:{ moved: 3, projects: 1 } });
    }
    const groups = [
      { id:1, name:'Oak Lane', address:'14 Oak Lane', count:3, revision:'one', suggestions:[
        { customerId:'a', jobId:null, label:'Oak Lane', address:'14 Oak Lane', reason:'Name and address' }] },
      { id:2, name:'Studio', address:'', count:2, revision:'two', suggestions:[
        { customerId:'b', jobId:null, label:'Studio', address:'', reason:'Name' }] },
    ];
    return r.fulfill({ json:{ total:moved?2:5, assigned:moved?4:1, groups:moved?groups.slice(1):groups } });
  });
  await page.goto('/admin/data-move/companycam');
  const apply = page.getByTestId('archive-folder-apply');
  await expect(apply).toBeDisabled();
  await noSidewaysScroll(page);
  if (process.env.FOLDER_SCREEN && page.viewportSize()?.width === 412) {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(400);
    await page.screenshot({ path: process.env.FOLDER_SCREEN, animations:'disabled' });
  }
  await page.getByTestId('archive-folder-exact').click();
  await expect(apply).toHaveText('Move 3 photos');
  await expect(page.getByTestId('archive-folder-check-2')).not.toBeChecked();
  await apply.click();
  await expect(page.getByTestId('archive-folder-result')).toContainText('3 across 1 project');
  await expect(page.getByTestId('archive-folder-totals')).toContainText('4 photos linked');
});

test('choose a client or job manually, then confirm undo for that group', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const path = '**/api/admin/datamove/companycam';
  const g = { id: 7, name: 'Studio', address: '4 Oak Lane', count: 2 };
  let linked = false;
  const requests: unknown[] = [];
  await page.route(path, r => r.fulfill({ json: {
    connection: { connected: false }, run: null, photos: { withWarnings: 0 },
    archive: { verified: 3, projects: 2, checkedAt: '2026-12-19T08:00:00Z' },
  } }));
  await page.route(path + '/customers?*', r => r.fulfill({ json: { items: [
    { id: 'a', name: 'Lake Design', address: g.address, jobs: [{ id: 'b', name: 'Build', status: 'active' }] },
  ] } }));
  await page.route(path + '/folders', r => {
    if (r.request().method() === 'POST') {
      requests.push(r.request().postDataJSON());
      linked = true;
      return r.fulfill({ json: { moved: 2, projects: 1 } });
    }
    return r.fulfill({ json: {
      groups: linked ? [] : [{ ...g, suggestions: [], revision: 'before' }],
      history: linked ? [{ ...g, label: 'Lake Design · Build', revision: 'after' }] : [],
      assigned: linked ? 3 : 1, total: linked ? 0 : 2,
    } });
  });
  await page.route(path + '/folders/undo', r => {
    requests.push(r.request().postDataJSON());
    linked = false;
    return r.fulfill({ json: { moved: 2 } });
  });
  await page.goto('/admin/data-move/companycam');
  const field = (key: string) => page.getByTestId('archive-folder-' + key);
  await expect(field('totals')).toContainText('1 photo linked');
  await expect(field('check-7')).toBeDisabled();
  await field('find-7').click();
  await field('lookup-7').fill('  Lake  ');
  await expect(field('options-7')).toContainText('Client folder');
  await field('options-7').selectOption('a:b');
  await expect(field('check-7')).not.toBeChecked();
  await expect(field('apply')).toBeDisabled();
  await field('check-7').check();
  await noSidewaysScroll(page);
  await field('apply').click();
  await field('history').click();
  expect(requests).toEqual([{ moves: [{ id: 7, revision: 'before', customerId: 'a', jobId: 'b', lookup: 'Lake' }] }]);
  await field('undo-7').click();
  await field('cancel-7').click();
  expect(requests).toHaveLength(1);
  await field('undo-7').click();
  await noSidewaysScroll(page);
  await field('confirm-7').click();
  await expect(field('totals')).toContainText('1 photo linked');
  expect(requests[1]).toEqual({ id: 7, revision: 'after' });
  await expect(field('check-7')).toBeDisabled();
});
