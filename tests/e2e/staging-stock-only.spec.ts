import { test, expect } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('warehouse can find an unassigned stock-only line and distinguish a similar panel from a match', async ({
  page,
}, info) => {
  const phone = info.project.name === 'phone';
  await page.setViewportSize(phone ? { width: 393, height: 852 } : { width: 1440, height: 900 });
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const {
    rows: [previous],
  } = await db.query("select enabled from projects.feature_settings where id='inventory_app'");
  const {
    rows: [job],
  } = await db.query(
    "insert into core.projects(name,dtools_stage) values ('Media room','Deposit Paid') returning id",
  );
  const {
    rows: [project],
  } = await db.query(
    "insert into projects.projects(core_project_id,name,client_name,project_date) values ($1,'Media room','Willow House',current_date+5) returning id",
    [job.id],
  );
  const {
    rows: [location],
  } = await db.query(
    "insert into inventory.locations(name,type) values ('Equipment stock','warehouse') returning id",
  );
  try {
    await db.query(
      "insert into projects.feature_settings(id,enabled) values('inventory_app',true) on conflict(id) do update set enabled=true",
    );
    const {
      rows: [missing, ready, supplier],
    } = await db.query(
      `
      insert into projects.items(project_id,item_name,brand,model_part_sku,location,qty_required,last_updated_status_1) values
      ($1,'Custom 1U panel','Elite Core','RP1U-BLANK-CE','Rack',1,'Inventory'),
      ($1,'Vented 2U panel','Elite Core','VENT-2U','Rack',2,'Inventory'),
      ($1,'Vented 2U panel','Elite Core','VENT-2U','Office',1,'Ordered') returning id`,
      [project.id],
    );
    const {
      rows: [folder],
    } = await db.query("insert into inventory.folders(location_id,name) values ($1,'Rack parts') returning id", [
      location.id,
    ]);
    await db.query(
      `
      insert into inventory.items(folder_id,name,category,quantity,barcode) values
      ($1,'Rack panel 1U','equipment',3,null),($1,'Vented 2U panel','equipment',2,'VENT-2U')`,
      [folder.id],
    );
    const capture = async (screen: string) => {
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      ).toBeLessThanOrEqual(1);
      if (process.env.SHELF_PROOF)
        await page.screenshot({
          path: process.env.SHELF_PROOF + '/' + screen + '-' + info.project.name + '.png',
          animations: 'disabled',
        });
    };
    const detail = (id: string) => '/inventory/staging?projectId=' + project.id + '&itemId=' + id;
    await login(page, 'tech@e2e.test');
    await page.goto('/inventory/staging');
    const search = page.getByRole('searchbox', { name: 'Search staging' });
    await expect(search).toBeVisible();
    await expect(page.locator('a[href="' + detail(ready.id) + '"]')).toBeVisible();
    await expect(page.locator('a[href="' + detail(supplier.id) + '"]')).toHaveCount(0);
    await capture('tasks');
    await search.fill('Vented');
    await expect(page.locator('a[href="' + detail(missing.id) + '"]')).toHaveCount(0);
    await search.clear();
    await page.getByRole('button', { name: 'Scan', exact: true }).click();
    await page.getByLabel('Inventory barcode').fill('VENT-2U');
    await page.getByRole('button', { name: 'Look up barcode' }).click();
    await expect(page.getByRole('dialog')).toContainText('Rack parts');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Staging actions' }).click();
    await page.getByRole('menuitem', { name: 'Materials list' }).click();
    await expect(page.getByRole('combobox', { name: 'Materials list' })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.goto(detail(supplier.id));
    await expect(page.getByRole('heading', { name: /Vented 2U panel/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reserve stock' })).toHaveCount(0);
    await page.goto(detail(missing.id));
    await expect(page.getByRole('heading', { name: /Custom 1U panel/ })).toBeVisible();
    await capture('verify');
    await page.goto(detail(ready.id));
    await expect(page.getByRole('heading', { name: /Vented 2U panel/ })).toBeVisible();
    await capture('reserve');
    await page.getByTestId('nav-staging').click();
    const check = page.locator('a[href="' + detail(missing.id) + '"]');
    await expect(check).toContainText(/check/i);
    await expect(page.locator('a[href="' + detail(ready.id) + '"]')).toContainText(/reserve/i);
    await check.click();
    await expect(page.getByText(/no matching stock/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Assign room' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reserve stock' })).toHaveCount(0);
  } finally {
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
