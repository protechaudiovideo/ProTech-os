import { randomUUID } from 'node:crypto';
import { expect, test as base } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

const title = 'Family room audio';
const number = 'P-8246';
const address = '14 Alder Lane, Unit 2, Philadelphia, PA 19103';

// Two independent imports of the same project, without a link or a review record.
const test = base.extend<{ pair: { jobId: string; listId: string } }>({
  pair: async ({}, use) => {
    const url = new URL(E2E_DB);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !url.pathname.endsWith('_e2e')) {
      throw new Error('The materials fixture requires a local E2E database.');
    }
    const db = new pg.Client({ connectionString: E2E_DB });
    await db.connect();
    const source = randomUUID();
    try {
      const { rows: [pair] } = await db.query(`
        with customer as (
          insert into core.customers(display_name, source) values ('Alder Residence', 'dtools') returning id, display_name
        ), site as (
          insert into core.properties(customer_id, label, address1, address2, city, state, postal_code, is_billing)
          select id, 'Home', '14 Alder Lane', 'Unit 2', 'Philadelphia', 'PA', '19103', false
          from customer returning id, customer_id
        ), job as (
          insert into core.projects(customer_id, property_id, name, number, dtools_id, status, dtools_stage)
          select customer_id, id, $2, $3, $4, 'active', 'Install' from site returning id, customer_id
        ), list as (
          insert into projects.projects(name, dtools_project_number, dtools_project_id, status, client_name, site_address)
          select $2, $3, $4, 'Active', display_name, $1 from customer returning id
        ), equipment as (
          insert into projects.items(project_id, item_name, qty_required) select id, 'Ceiling speaker', 2 from list
        )
        select job.id as "jobId", list.id as "listId", job.customer_id as "customerId" from job, list
      `, [address, title, number, source]);
      try {
        const site = await db.query('select address from intake.job_sites where job_id=$1', [pair.jobId]);
        expect(site.rows).toEqual([{ address }]);
        await use(pair);
      } finally {
        await db.query('delete from projects.projects where id=$1', [pair.listId]);
        await db.query('delete from core.projects where id=$1', [pair.jobId]);
        await db.query('delete from core.customers where id=$1', [pair.customerId]);
      }
    } finally { await db.end(); }
  },
});

test('an admin can compare a possible materials list from Readiness without opening or linking it', async ({ page, pair, isMobile }, info) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 940 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const listId = encodeURIComponent(pair.listId);
  const readiness = '/projects/' + pair.jobId + '?tab=readiness';
  const expectDetached = async () => {
    const link = await page.request.get('/api/jobs/links/projects/' + listId);
    await expect(link).toBeOK();
    expect(await link.json()).toMatchObject({ module: 'projects', recordId: pair.listId, coreProjectId: null, job: null });
  };
  await expectDetached();
  const unexpected: string[] = [];
  page.context().on('request', req => {
    const path = new URL(req.url()).pathname;
    if (/^\/(api\/projects|jobs\/projects)(\/|$)/.test(path) ||
        (path.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method()))) {
      unexpected.push(req.method() + ' ' + path);
    }
  });
  const proof = process.env.MATERIALS_LINK_PROOF;
  const capture = async (name: string) => {
    if (!proof) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: proof + '/' + name + '-' + info.project.name + '.png', scale: 'css', animations: 'disabled' });
  };
  await page.goto(readiness);
  const equipment = page.getByTestId('card-readiness');
  await expect(equipment).toContainText('No materials list');
  expect(unexpected).toEqual([]);
  const review = page.getByTestId('materials-link-review').getByRole('button', { name: 'Review list', exact: true });
  try {
    await expect(review).toBeVisible();
  } finally {
    // Capture the same spot on a baseline without a review button.
    if (proof) await equipment.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await capture('card');
  }
  expect((await review.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await review.click();
  const dialog = page.getByTestId('materials-link-dialog');
  await expect(dialog).toBeVisible();
  for (const fact of [title, number, address]) await expect(dialog).toContainText(fact);
  await expect(dialog.getByRole('link', { name: 'Open materials list' })).toHaveAttribute('href', '/jobs/projects/' + listId);
  await expect(page).toHaveURL(readiness);
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await capture('dialog');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(equipment).toContainText('No materials list');
  await expectDetached();
  expect(unexpected).toEqual([]);
});
