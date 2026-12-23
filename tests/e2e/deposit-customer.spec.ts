import { expect, test } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('an old deposit does not release a reassigned job for purchasing', async ({ page, isMobile }, info) => {
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const original = 'Original client ' + info.project.name;
  const customer = isMobile ? 'Park Residence' : 'Lake Residence';
  try {
    await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await login(page, 'admin@e2e.test');
    const [first, second] = (await db.query(
      "insert into core.customers(display_name) values ($1),($2) returning id", [original, customer],
    )).rows;
    const job = (await db.query(
      "insert into core.projects(customer_id,name,dtools_stage) values($1,'Speaker installation','Accepted') returning id",
      [first.id],
    )).rows[0];
    const list = (await db.query(
      "insert into projects.projects(core_project_id,name,project_date) values($1,'Listening room',current_date+24) returning id",
      [job.id],
    )).rows[0];
    await db.query(`insert into purchasing.requests(project_id,core_project_id,item_name,source,quantity,unit_cost_cents,vendor,requested_by_role)
      values($1,$2,'Speaker brackets','manual',1,8400,'B&H','project_manager')`, [list.id, job.id]);
    await expect(await page.request.post('/api/lifecycle/jobs/' + job.id + '/stages/deposit_cleared/confirm',
      { data: { note: 'Verified first customer' } })).toBeOK();
    await db.query('update core.projects set customer_id=$1 where id=$2', [second.id, job.id]);
    await page.goto('/purchasing');
    await page.getByRole('button', { name: customer }).click();
    const card = page.getByTestId('card-job-' + list.id);
    await expect(card).toBeVisible();
    const prepare = page.getByTestId('button-prepare-' + list.id);
    await expect(prepare).toBeVisible();
    await expect(prepare).toBeDisabled();
    await expect(card.getByTestId('gate-deposit-blocked')).toContainText('Review the original customer and job');
    await expect(card.getByRole('button', { name: 'Review early purchase' })).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'Mark deposit cleared' })).toHaveCount(0);
    await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.BILLING_SHOTS) await page.screenshot({
      path: `${process.env.BILLING_SHOTS}/${info.project.name}-deposit-customer.png`, animations: 'disabled',
    });
    await db.query('update core.projects set customer_id=$1 where id=$2', [first.id, job.id]);
    await page.reload();
    await page.getByRole('button', { name: original }).click();
    await expect(prepare).toBeEnabled();
  } finally {
    await db.end();
  }
});
