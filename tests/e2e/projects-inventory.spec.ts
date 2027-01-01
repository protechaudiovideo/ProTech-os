import { expect, test } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('Projects reserves only explicit Inventory, stages once and safely restores through Undo', async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  await login(page, 'tech@e2e.test');
  await page.goto('/jobs');
  await page.getByTestId('page-projects').waitFor();
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const one = async (query: string, params: unknown[] = []) => (await db.query(query, params)).rows[0];
  const project = await one("insert into projects.projects(name,client_name) values('Speaker installation','Demo') returning id");
  const location = await one("insert into inventory.locations(name,type) values ('Equipment stock','warehouse') returning id");
  const option = await one(`
    insert into projects.dropdown_options(type,value,sort_order)
    select 'status','Inventory',51 where not exists
    (select 1 from projects.dropdown_options where type='status' and value='Inventory') returning id`);
  try {
    const shelf = await one("insert into inventory.folders(location_id,name) values ($1,'Audio') returning id", [location.id]);
    const sku = 'AMP-' + project.id;
    const stock = await one(`
      insert into inventory.items(folder_id,name,barcode,quantity,category)
      values ($1,'Compact amplifier',$2,5,'equipment') returning id`, [shelf.id, sku]);
    const { rows: [source, ordered] } = await db.query(`
      insert into projects.items(project_id,item_name,model_part_sku,location,system,qty_required,last_updated_status_1,pickup_location_1,in_bin_ready)
      values ($1,'Amp A',$2,'Room','Audio',2,'Not Ordered','Locker','No'),
             ($1,'Amp B',$2,'Room','Audio',1,'Ordered','Locker','No') returning id`, [project.id, sku]);
    const visible = (key: string) => page.getByTestId(key).filter({ visible: true });
    const count = async () => (await one('select quantity from inventory.items where id=$1', [stock.id])).quantity;
    const select = visible('button-status-' + source.id);
    const hint = visible('inventory-hint-' + source.id);
    const stage = visible((isMobile ? 'button-ready-toggle-' : 'button-toggle-ready-') + source.id);
    await page.goto('/jobs/projects/' + project.id);
    await page.getByTestId('button-toggle-edit-mode').click();
    await expect(select).toBeVisible();
    await expect(hint).toHaveCount(0);
    await select.click();
    await visible(isMobile ? 'picker-option-Inventory' : 'menu-status-' + source.id + '-Inventory').click();
    await expect(hint).toContainText('2 reserved');
    expect(await count()).toBe(5);

    // Another person's edit wins. The stale tap reports a conflict and reloads without deducting.
    await db.query("update projects.items set updated_at=now()+interval '1 second' where id=$1", [source.id]);
    await stage.click();
    await expect(page.getByText(/Equipment changed/).first()).toBeVisible();
    expect(await count()).toBe(5);
    await stage.click();
    await expect(hint).toContainText('2 deducted');
    expect(await count()).toBe(3);
    await page.getByTestId('undo-staging').click();
    await expect(hint).toContainText('2 reserved');
    expect(await count()).toBe(5);

    // A mixed batch stages both in the locker but the ordered line never touches stock.
    await page.getByTestId('checkbox-select-all-items').click();
    await page.getByTestId('button-stage-selected').click();
    await expect(hint).toContainText('2 deducted');
    await expect.poll(async () => (await one('select in_bin_ready from projects.items where id=$1', [ordered.id])).in_bin_ready).toBe('Yes');
    expect(await count()).toBe(3);
    await page.reload();
    await page.getByTestId('button-toggle-edit-mode').click();
    await expect(hint).toContainText('2 deducted');
    await stage.click();
    await expect(hint).toContainText('2 reserved');
    expect(await count()).toBe(5);
    if (isMobile) await visible('button-expand-item-' + ordered.id).click();
    await visible('button-status-' + ordered.id).click();
    await expect(visible(isMobile ? 'picker-option-Inventory' : 'menu-status-' + ordered.id + '-Inventory')).toBeDisabled();
  } finally {
    if (option) await db.query('delete from projects.dropdown_options where id=$1', [option.id]);
    await db.query('delete from inventory.project_inventory_deductions where project_id=$1', [project.id]);
    await db.query('delete from projects.projects where id=$1', [project.id]);
    await db.query('delete from inventory.locations where id=$1', [location.id]);
    await db.end();
  }
});
