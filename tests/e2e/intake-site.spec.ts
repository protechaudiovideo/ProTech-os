import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('a manager reviews a missing site from Today and retains the earlier intake', async ({ page }) => {
  const db = new pg.Client({ connectionString: E2E_DB });
  const [customer, job, first, second, earlier, review] = Array.from({ length: 6 }, () => randomUUID());
  await db.connect();
  try {
    await db.query("insert into core.customers(id, display_name) values ($1,'Sample owner')", [customer]);
    await db.query(`insert into core.properties(id,customer_id,address1,city,state) values
      ($1,$3,'9 Birch Lane','Media','PA'),($2,$3,'46 Maple Avenue','Media','PA')`, [first, second, customer]);
    await db.query("insert into core.projects(id,customer_id,property_id,name) values ($1,$2,$3,'Media room')", [job, customer, second]);
    await db.query(`insert into intake.intakes(id,name,customer_id,core_project_id,answers) values
      ($1,'Courtyard audio',$3,$4,'{"site_address":{"value":"9 Birch Lane, Media, PA"}}'),
      ($2,'Media room walkthrough',$3,$4,'{"project_name":{"value":"Media room"}}')`, [earlier, review, customer, job]);

    await login(page, 'admin@e2e.test');
    const task = page.getByTestId('today-item-intake-matches-' + job);
    await task.click();
    await expect(page).toHaveURL('/projects/' + job + '?tab=documents');
    await expect(page.getByTestId('stage-intake')).toHaveAttribute('data-done', 'false');
    await page.locator('a[href="/intake?id=' + earlier + '"]').click();
    await expect(page.getByTestId('intake-site-review')).toContainText('Earlier site intake');
    await expect(page.getByTestId('input-site_address')).toHaveValue('9 Birch Lane, Media, PA');
    await expect(page.getByTestId('input-site_address')).toBeDisabled();
    await expect(page.getByTestId('button-intake-client-link')).toHaveCount(0);
    await page.getByRole('link', { name: 'Job documents' }).click();
    await page.locator('a[href="/intake?id=' + review + '"]').click();
    const panel = page.getByTestId('intake-site-review');
    await expect(panel).toContainText('46 Maple Avenue');
    const confirm = panel.getByRole('button', { name: 'Confirm site' });
    await expect(confirm).toBeDisabled();
    await panel.getByRole('checkbox').click();
    await confirm.click();
    await expect(page.getByTestId('intake-site-current')).toContainText('46 Maple Avenue');
    await page.getByRole('link', { name: 'Job documents' }).click();
    await expect(page.getByTestId('stage-intake')).toHaveAttribute('data-done', 'true');
    await expect(page.locator('a[href="/intake?id=' + earlier + '"]')).toContainText('Earlier site');
    const headers = { Origin: new URL(page.url()).origin };
    const privateLink = await page.request.post('/api/intake/intakes/' + review + '/link', { headers });
    expect(privateLink.status()).toBe(201);
    const client = await page.context().browser()!.newPage();
    try {
      await client.goto(new URL((await privateLink.json()).url).pathname);
      await expect(client.getByTestId('page-intake-client')).toBeVisible();
      await db.query('update core.projects set property_id=$1 where id=$2', [first, job]);
      await client.getByTestId('input-client_names').fill('Stale change');
      await expect(client.getByTestId('text-intake-link-invalid')).toContainText('new one');
      await expect(client.getByTestId('page-intake-client')).toHaveCount(0);
      await db.query('update core.projects set property_id=$1 where id=$2', [second, job]);
      await client.reload();
      await expect(client.getByTestId('text-intake-link-invalid')).toBeVisible();
    } finally {
      await client.close();
    }
    await page.goto('/intake?id=' + randomUUID());
    await expect(page.getByRole('alert')).toContainText('linked intake');
    await expect(page.getByTestId('page-intake')).toHaveCount(0);
    await page.goto('/');
    await expect(page.getByTestId('grid-today')).toBeVisible();
    await expect(task).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  } finally {
    await db.query('delete from intake.intakes where core_project_id=$1', [job]);
    await db.query('delete from core.projects where id=$1', [job]);
    await db.query('delete from core.customers where id=$1', [customer]);
    await db.end();
  }
});
