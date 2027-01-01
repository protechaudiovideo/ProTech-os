import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('a shared shelf unit is offered once and a conflicting reservation needs review before a pull', async ({
  page,
}, info) => {
  const phone = info.project.name === 'phone';
  await page.setViewportSize(phone ? { width: 393, height: 852 } : { width: 1440, height: 900 });
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const first = async (query: string, args: string[] = []) => (await db.query(query, args)).rows[0];
  const previous = await first("select enabled from projects.feature_settings where id='inventory_app'");
  const job = await first(
    "insert into core.projects(name,dtools_stage) values ('Room audio','Deposit Paid') returning id",
  );
  const project = await first(
    "insert into projects.projects(core_project_id,name,client_name,project_date) values ($1,'Room audio','Foxglove House',current_date+4) returning id",
    [job.id],
  );
  const location = await first(
    "insert into inventory.locations(name,type) values ('Equipment stock','warehouse') returning id",
  );
  const save = async (change: object) => {
    const res = await page.request.post('/api/inventory/staging', { data: { eventId: randomUUID(), change } });
    await expect(res).toBeOK();
    return res.json();
  };
  const capture = async (screen: string) => {
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(1);
    if (process.env.STAGING_REVIEW_PROOF)
      await page.screenshot({
        path: process.env.STAGING_REVIEW_PROOF + '/' + screen + '-' + info.project.name + '.png',
        animations: 'disabled',
      });
  };
  try {
    await db.query(
      "insert into projects.feature_settings(id,enabled) values ('inventory_app',true) on conflict(id) do update set enabled=true",
    );
    const {
      rows: [study, loft],
    } = await db.query(
      `insert into projects.items(project_id,item_name,"group",location,qty_required,last_updated_status_1,created_at) values
      ($1,'Round ceiling speaker','Audio A','Study',1,'Inventory',now()-interval '1 minute'),
      ($1,'Round ceiling speaker','Audio B','Loft',1,'Inventory',now()) returning id`,
      [project.id],
    );
    const folder = await first(
      "insert into inventory.folders(location_id,name) values ($1,'Speakers') returning id",
      [location.id],
    );
    const shelf = (code: string) =>
      first(
        "insert into inventory.items(folder_id,name,barcode,category,quantity) values ($1,'Round ceiling speaker',$2,'equipment',1) returning id",
        [folder.id, code],
      );
    const original = await shelf('SP-11');
    const detail = (id: string) => '/inventory/staging?projectId=' + project.id + '&itemId=' + id;
    await login(page, 'tech@e2e.test');
    await page.goto('/inventory/staging');
    const task = page.locator('a[href="' + detail(study.id) + '"]');
    await expect(task).toBeVisible();
    const other = await page.locator('a[href="' + detail(loft.id) + '"]').count();
    await capture('same-shelf');
    await task.click();
    await expect(page.getByRole('heading', { name: /Round ceiling speaker/ })).toBeVisible();
    const description = await page.locator('article').innerText();
    await capture('ordinary');
    const allocation = await save({
      action: 'plan',
      itemId: study.id,
      room: 'Study',
      phase: 'install',
      quantity: 1,
      benchRequired: false,
      leadDays: 0,
      shippingDays: 0,
      testDays: 0,
      stagingDays: 0,
      returnDays: null,
      eta: null,
      courier: null,
    });
    const room = await first('select revision from purchasing.room_requirements where id=$1', [
      allocation.requirementId,
    ]);
    await save({
      action: 'reserve',
      requirementId: allocation.requirementId,
      revision: room.revision,
      inventoryId: original.id,
      quantity: 1,
    });
    await shelf('SP-22');
    await page.goto('/inventory/staging');
    await expect(task).toBeVisible();
    await capture('review-task');
    const next = await task.innerText();
    await task.click();
    await expect(page.getByText('1 reserved', { exact: true })).toBeVisible();
    if (phone)
      await page
        .getByText('1 reserved', { exact: true })
        .evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await capture('review');
    expect(other).toBe(0);
    expect(description).toContain('Warehouse stock');
    expect(description).not.toContain('Stock only');
    expect(next).toMatch(/check.*reserved/i);
    await expect(page.getByRole('button', { name: 'Pull stock', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Release reservation', exact: true })).toBeVisible();
  } finally {
    const held = await first(
      `select c.id,c.revision from purchasing.custody c join purchasing.room_requirements r on r.id=c.requirement_id
      where r.project_id=$1 and c.state='reserved'`,
      [project.id],
    );
    if (held)
      await save({ action: 'release', custodyId: held.id, revision: held.revision, proof: 'Inventory review' });
    await db.query('delete from projects.projects where id=$1', [project.id]);
    await db.query('delete from core.projects where id=$1', [job.id]);
    await db.query('delete from inventory.locations where id=$1', [location.id]);
    if (previous)
      await db.query("update projects.feature_settings set enabled=$1 where id='inventory_app'", [
        previous.enabled,
      ]);
    else await db.query("delete from projects.feature_settings where id='inventory_app'");
    await db.end();
  }
});
