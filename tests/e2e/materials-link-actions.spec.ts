import { randomUUID } from 'node:crypto';
import { expect, test as base, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

type Records = { db: pg.Client; first: string; second: string; list: string; spare: string };
const test = base.extend<{ records: Records }>({
  records: async ({}, use) => {
    const url = new URL(E2E_DB);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !url.pathname.endsWith('_e2e')) {
      throw new Error('Job link tests require a local E2E database.');
    }
    const db = new pg.Client({ connectionString: E2E_DB });
    const first = randomUUID(), second = randomUUID(), list = randomUUID(), spare = randomUUID();
    const clients = [randomUUID(), randomUUID()];
    await db.connect();
    try {
      await db.query("insert into core.customers(id, display_name) values ($1, 'Alder Residence'), ($2, 'Birch Residence')", clients);
      await db.query(`insert into core.projects(id, customer_id, name, number, project_manager) values
        ($1, $3, 'Media room speakers', 'P-8361', 'Pat Manager'),
        ($2, $4, 'Patio speakers', 'P-8362', 'Pat Manager')`, [first, second, ...clients]);
      // No imported identifiers or prior links. Either job would be a valid manual choice.
      await db.query("insert into projects.projects(id, name) values ($1, 'Speaker installation'), ($2, 'Spare parts')", [list, spare]);
      await use({ db, first, second, list, spare });
    } finally {
      try {
        await db.query("delete from core.match_reviews where source='job-link:projects' and source_ref in ($1,$2)", [list, spare]);
        await db.query('delete from purchasing.requests where project_id in ($1,$2)', [list, spare]);
        await db.query('delete from purchasing.job_flags where project_id in ($1,$2)', [list, spare]);
        await db.query('delete from projects.projects where id in ($1,$2)', [list, spare]);
        await db.query('delete from core.projects where id in ($1,$2)', [first, second]);
        await db.query('delete from core.customers where id in ($1,$2)', clients);
      } finally { await db.end(); }
    }
  },
});

test.beforeEach(async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 940 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
});

async function capture(page: Page, name: string) {
  const dir = process.env.MATERIALS_ACTION_PROOF;
  if (!dir) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: dir + '/' + name + '-' + test.info().project.name + '.png', scale: 'css', animations: 'disabled' });
}

async function savedJob(page: Page, list: string) {
  const response = await page.request.get('/api/jobs/links/projects/' + list);
  await expect(response).toBeOK();
  return (await response.json()).coreProjectId;
}

test('an empty review queue can still have an unlinked list, and an open picker cannot replace a newer link', async ({ page, records }) => {
  const { db, first, second, list } = records;
  expect(await savedJob(page, list)).toBeNull();
  await page.goto('/crm/job-links');
  await expect(page.getByTestId('text-link-review-count')).toBeVisible();
  await expect(page.getByTestId(/^card-link-review-/)).toHaveCount(0);
  await capture(page, 'reviews');
  const message = await page.locator('body').innerText();
  expect.soft(message).toContain('No pending link reviews.');
  expect.soft(message).toContain('check Readiness before creating another');
  expect.soft(message).not.toContain('Every record is linked or dismissed');

  await page.goto('/jobs/projects/' + list);
  const row = page.getByTestId('job-link-projects');
  await row.getByRole('button', { name: 'Link to job' }).click();
  const picker = page.getByRole('dialog', { name: 'Link to a job' });
  const searched = page.waitForResponse(r => {
    const path = new URL(r.url());
    return path.pathname === '/api/crm/projects' && path.searchParams.get('q') === 'P-836';
  });
  await picker.getByLabel('Search jobs').fill('P-836');
  expect((await searched).ok()).toBe(true);
  const choice = picker.getByTestId('option-job-' + first);
  await expect(choice).toContainText('Media room speakers');
  const other = picker.getByTestId('option-job-' + second);
  await expect(other).toContainText('Patio speakers');
  await capture(page, 'picker');
  expect.soft(await choice.innerText()).toContain('P-8361');
  expect.soft(await other.innerText()).toContain('P-8362');
  expect(await picker.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);

  // Another user saves the other job while this picker still shows an unlinked list.
  const newer = await db.query('update projects.projects set core_project_id=$1 where id=$2 and core_project_id is null', [second, list]);
  expect(newer.rowCount).toBe(1);
  const attempt = page.waitForResponse(r => r.request().method() === 'PUT' && new URL(r.url()).pathname === '/api/jobs/links/projects/' + list);
  await choice.click();
  const response = await attempt;
  expect.soft(response.status()).toBe(409);
  expect.soft(response.request().postDataJSON()).toMatchObject({ coreProjectId: first, expectedCoreProjectId: null });
  expect(await savedJob(page, list)).toBe(second);
  await expect(picker).toBeHidden();
  await expect(row.getByTestId('link-job')).toHaveAttribute('href', '/projects/' + second);
  await expect(row.getByTestId('link-job')).toHaveAttribute('title', /Patio speakers/);
});

test('resolve and dismiss send the versions shown in Job links', async ({ page, records }) => {
  const { db, first, second, list, spare } = records;
  const { rows } = await db.query(`insert into core.match_reviews(source, source_ref, label, reason, details, created_at)
    select 'job-link:projects', id, name, 'several_matches', $3::jsonb,
      case when id=$1 then now() else now()-interval '1 minute' end from projects.projects
    where id in ($1, $2) returning id, source_ref`, [list, spare, JSON.stringify({ candidateIds: [first, second] })]);
  const read = page.waitForResponse('/api/jobs/link-review/items');
  await page.goto('/crm/job-links');
  const { items } = await (await read).json();
  await expect(page.getByTestId('card-link-review-' + rows[0].id)).toBeVisible();
  await expect(page.getByTestId('button-link-candidate-' + first).first()).toContainText('P-8361');
  await expect(page.getByTestId('button-link-candidate-' + second).first()).toContainText('P-8362');
  await capture(page, 'pending');
  for (const { id, source_ref } of rows) {
    const card = page.getByTestId('card-link-review-' + id);
    await expect(card).toBeVisible();
    const version = items.find((item: { id: string }) => item.id === id).version;
    expect.soft(version).toEqual(expect.stringMatching(/^[a-f0-9]{64}$/));
    const resolve = source_ref === list;
    const button = resolve ? 'button-link-candidate-' + first : 'button-dismiss-link-' + id;
    const result = page.waitForResponse('/api/jobs/link-review/' + id + (resolve ? '/resolve' : '/dismiss'));
    await card.getByTestId(button).click();
    const response = await result;
    expect.soft(response.request().postDataJSON()).toMatchObject({ expectedVersion: version });
    expect(response.ok()).toBe(true);
    await expect(card).toHaveCount(0);
    expect(await savedJob(page, source_ref)).toBe(resolve ? first : null);
    const saved = await db.query('select status from core.match_reviews where id=$1', [id]);
    expect(saved.rows).toEqual([{ status: resolve ? 'resolved' : 'dismissed' }]);
  }
});

test('Purchasing hides held demand and a stale deposit button cannot clear a new job', async ({ page, records }) => {
  const { db, first, second, list, spare } = records;
  const { rows: [account] } = await db.query("update core.projects set dtools_stage='Accepted' where id=$1 returning customer_id", [first]);
  await db.query("update core.projects set dtools_stage='Accepted' where id=$1", [second]);
  await db.query("update projects.projects set core_project_id=$1, project_date=current_date+14 where id=$2", [first, list]);
  await db.query("update projects.projects set core_project_id=$1, project_date=current_date+14, status='On Hold' where id=$2", [second, spare]);
  await db.query(`insert into projects.items(project_id, item_name, model_part_sku, qty_required, cost_per_unit, vendor)
    values ($1,'Ceiling speaker','TEST-BR-35',2,145,'B&H'),($2,'Held speaker','TEST-BR-52',1,145,'B&H')`, [list, spare]);
  await page.goto('/purchasing');
  const original = page.getByRole('button', { name: 'Alder Residence' });
  const replacement = page.getByRole('button', { name: 'Birch Residence' });
  await expect(original).toBeVisible();
  await capture(page, 'orders');
  expect.soft(await replacement.count()).toBe(0);
  await original.click();
  const deposit = page.getByTestId('button-deposit-' + list);
  await expect(deposit).toBeVisible();
  await db.query('update projects.projects set core_project_id=$1 where id=$2', [second, list]);
  const changed = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/purchasing/jobs/' + list + '/flags');
  const refresh = page.waitForResponse(r => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/purchasing/to-order');
  await deposit.click();
  const reply = await changed;
  expect.soft(reply.status()).toBe(409);
  expect.soft(reply.request().postDataJSON()).toMatchObject({ expectedCoreProjectId: first, expectedCustomerId: account.customer_id });
  expect((await refresh).ok()).toBe(true);
  await expect(original).toBeHidden();
  await expect(replacement).toBeVisible();
  await capture(page, 'deposit');
  const facts = await db.query('select project_id from purchasing.job_flags where project_id in ($1,$2) and deposit_cleared_at is not null', [list, spare]);
  expect(facts.rows).toEqual([]);
});
