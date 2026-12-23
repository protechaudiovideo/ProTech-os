import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('Closeout keeps a disputed speaker on hold without blocking another installation', async ({
  page,
  baseURL,
  isMobile,
}, info) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const first = async (sql: string, args: string[] = []) => (await db.query(sql, args)).rows[0];
  const old = await first("select enabled from projects.feature_settings where id='inventory_app'");
  const job = await first(
    `with owner as (
    insert into core.customers(display_name) values ('Alder House') returning id
  ), home as (
    insert into core.properties(customer_id,address1,label) select id,'Example Lane','Home' from owner returning id,customer_id
  ) insert into core.projects(name,customer_id,property_id,dtools_id,status,dtools_stage)
    select 'Home audio',customer_id,id,$1,'active','Deposit Paid' from home returning id,customer_id,property_id,dtools_id`,
    [randomUUID()],
  );
  try {
    await db.query(
      "insert into projects.feature_settings(id,enabled) values('inventory_app',true) on conflict (id) do update set enabled=true",
    );
    const list = await first(
      `insert into projects.projects(core_project_id,dtools_project_id,status,name,client_name,project_date)
      values($1,$2,'Active','Home audio','Alder House',current_date+4) returning id,(current_date+1)::text as due`,
      [job.id, job.dtools_id],
    );
    const { rows: items } = await db.query(
      `insert into projects.items(project_id,item_name,model_part_sku,location,qty_required,qty_ordered,last_updated_status_1,vendor)
    values ($1,'Outdoor speaker pair','SP-6','Patio',1,1,'Ordered','Audio Supply'),
      ($1,'Network switch','SW-8','Utility room',1,1,'Ordered','Network Supply') returning id,model_part_sku`,
      [list.id],
    );
    const speaker = items.find((x) => x.model_part_sku === 'SP-6').id;
    const network = items.find((x) => x.model_part_sku === 'SW-8').id;
    await login(page, 'pm@e2e.test');
    const item = async () => {
      const res = await page.request.get('/api/inventory/staging?projectId=' + list.id);
      await expect(res).toBeOK();
      return (await res.json()).items.find((v: { itemId: string }) => v.itemId === speaker);
    };
    const submit = async (body: object) => {
      const version = (await item()).checkVersion;
      const result = await page.request.post('/api/inventory/staging/check', {
        headers: { Origin: baseURL! },
        data: {
          projectId: list.id,
          itemId: speaker,
          eventId: randomUUID(),
          version,
          ...body,
        },
      });
      await expect(result).toBeOK();
      return result.json();
    };
    const check = await submit({
      action: 'flag',
      kind: 'finish',
      expected: 'White',
      observed: 'Black',
      proof: 'Customer selection and packing slip',
      dueOn: list.due,
    });
    const route = '/projects/' + job.id + '?tab=closeout';
    await page.goto(route);
    const lines = page.getByTestId('list-closeout-lines');
    const show = page.getByTestId('button-confirm-installed-' + speaker);
    const other = page.getByTestId('button-confirm-installed-' + network);
    await expect(lines).toContainText('Outdoor speaker pair');
    await expect(other).toBeVisible();
    const guide = page.getByTestId('owner-guide');
    const notice = guide.getByText('Resolve the equipment check before printing or sharing the guide.');
    await expect(notice).toBeVisible();
    await expect(guide.getByTestId('link-client-guide')).toHaveCount(0);
    await expect(guide.getByTestId('link-client-web-guide')).toHaveCount(0);
    await lines.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.evaluate(() => document.fonts.ready);
    if (process.env.PRODUCT_CHECK_PROOF)
      await page.screenshot({
        path: process.env.PRODUCT_CHECK_PROOF + '/closeout-' + info.project.name + '.png',
        scale: 'css',
        animations: 'disabled',
      });
    await expect(show).toHaveCount(0);
    const hold = lines.getByText('Equipment on hold', { exact: true });
    const link = lines.getByRole('link', { name: 'Check equipment' });
    await expect(hold).toBeVisible();
    await expect(link).toHaveAttribute('href', '/inventory/staging?projectId=' + list.id + '&itemId=' + speaker);
    await expect(lines).not.toContainText('packing slip');
    for (const width of isMobile ? [393, 320] : [1440, 820]) {
      await page.setViewportSize({ width, height: 852 });
      expect(
        await lines.evaluate((el) =>
          Math.max(el.scrollWidth - el.clientWidth, document.documentElement.scrollWidth - innerWidth),
        ),
      ).toBeLessThanOrEqual(1);
    }
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(link).toBeVisible();
    await other.click();
    await expect(page.getByTestId('installed-' + network)).toBeVisible();
    await expect(hold).toBeVisible();
    await link.click();
    await expect(page.getByRole('heading', { name: 'Finish check' })).toBeVisible();
    await submit({
      action: 'verify',
      checkId: check.checkId,
      confirmed: 'White',
      proof: 'Replacement label checked at warehouse',
    });
    await page.goto(route);
    await expect(show).toBeVisible();
    await expect(hold).toHaveCount(0);
    await expect(notice).toHaveCount(0);
    await expect(guide.getByTestId('link-client-guide')).toBeVisible();
    await expect(guide.getByTestId('link-client-web-guide')).toBeVisible();
    await show.click();
    await expect(page.getByTestId('installed-' + speaker)).toBeVisible();
    await submit({ action: 'flag', kind: 'model', proof: 'Label needs a second check', dueOn: list.due });
    await page.reload();
    await expect(hold).toBeVisible();
    await expect(show).toHaveCount(0);
    await lines.getByRole('button', { name: 'Undo installation of Outdoor speaker pair' }).click();
    await expect(lines).toContainText('Patio · 0 of 1 installed');
    await expect(notice).toBeVisible();
    await expect(guide.getByTestId('link-client-guide')).toHaveCount(0);
    await expect(hold).toBeVisible();
    await expect(page.getByTestId('installed-' + network)).toBeVisible();
  } finally {
    await db.query(
      'delete from purchasing.product_checks where project_id in (select id from projects.projects where core_project_id=$1)',
      [job.id],
    );
    await db.query('delete from projects.projects where core_project_id=$1', [job.id]);
    await db.query('delete from core.projects where id=$1', [job.id]);
    await db.query('delete from core.properties where id=$1', [job.property_id]);
    await db.query('delete from core.customers where id=$1', [job.customer_id]);
    if (old)
      await db.query("update projects.feature_settings set enabled=$1 where id='inventory_app'", [old.enabled]);
    else await db.query("delete from projects.feature_settings where id='inventory_app'");
    await db.end();
  }
});
