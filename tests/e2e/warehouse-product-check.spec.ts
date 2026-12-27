import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('a finish discrepancy on an ordered import stays open until the PM verifies the matching item', async ({
  page, isMobile,
}, info) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const capture = async (name: string) => {
    const overflow = await page.evaluate(() => Math.max(
      document.documentElement.scrollWidth - innerWidth,
      ...Array.from(document.querySelectorAll('[role="dialog"]'), (el) => el.scrollWidth - el.clientWidth),
    ));
    expect(overflow, name).toBeLessThanOrEqual(1);
    if (process.env.PRODUCT_CHECK_PROOF) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({
        path: `${process.env.PRODUCT_CHECK_PROOF}/${name}-${info.project.name}.png`,
        animations: 'disabled', scale: 'css',
      });
    }
  };
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const first = async (query: string, args: string[] = []) => (await db.query(query, args)).rows[0];
  const previous = await first("select enabled from projects.feature_settings where id='inventory_app'");
  const job = await first(
    `insert into core.projects(name, dtools_id, status, dtools_stage)
      values ('Home audio', $1, 'active', 'Deposit Paid') returning id, dtools_id`, [randomUUID()],
  );
  try {
    await db.query(
      "insert into projects.feature_settings(id, enabled) values ('inventory_app', true) on conflict(id) do update set enabled=true",
    );
    const project = await first(
      `insert into projects.projects(core_project_id, dtools_project_id, status, name, client_name, project_date)
        values ($1, $2, 'Active', 'Home audio', 'Alder House', current_date+4) returning id, (current_date+1)::text as due`,
      [job.id, job.dtools_id],
    );
    // Generic SKU, no native PO and no room allocation. A finish check must leave the import intact.
    await db.query(
      `insert into projects.items(project_id, item_name, model_part_sku, location, qty_required, qty_ordered, last_updated_status_1, vendor)
        values ($1, 'Ceiling speaker', 'SP-6', null, 1, 1, 'Ordered', 'Audio Supply'),
               ($1, 'Network switch', 'SW-8', 'Rack', 1, 1, 'Ordered', 'Network Supply')`,
      [project.id],
    );
    const equipment = async () => (await db.query(
      `select id, model_part_sku, location, qty_ordered, last_updated_status_1,
        (select count(*)::int from purchasing.room_requirements r where r.item_id=i.id) as rooms,
        (select count(*)::int from purchasing.order_lines l where l.project_item_id=i.id) as orders
       from projects.items i where project_id=$1 order by item_name`, [project.id],
    )).rows;
    const original = await equipment();
    const speaker = original[0];
    expect(speaker).toMatchObject({
      model_part_sku: 'SP-6', location: null, qty_ordered: 1, last_updated_status_1: 'Ordered', rooms: 0, orders: 0,
    });
    const checks = async () => (await db.query(
      `select c.item_id, c.kind, c.expected, c.observed, c.proof, c.due_on::text, c.resolution, c.confirmed, c.evidence,
        a.email as raised, b.email as verified from purchasing.product_checks c
        join core.users a on a.id=c.actor_id left join core.users b on b.id=c.resolved_by where c.project_id=$1`,
      [project.id],
    )).rows;
    const detail = `/inventory/staging?projectId=${project.id}&itemId=${speaker.id}`;
    const item = page.locator('article').filter({ has: page.getByRole('heading', { name: /Ceiling speaker/ }) });
    const projectTasks = page.locator(`a[href^="/inventory/staging?projectId=${project.id}&itemId="]`);
    const task = page.locator(`a[href="${detail}"]`);
    const board = page.getByRole('heading', { name: 'Staging', exact: true });
    const allTasks = async () => {
      const list = page.getByLabel('Materials list', { exact: true });
      await expect(list).toHaveValue(project.id);
      await list.selectOption({ label: 'All warehouse tasks' });
      await expect(page).toHaveURL('/inventory/staging');
      await expect(board).toBeVisible();
    };
    const flag = item.getByRole('button', { name: 'Flag discrepancy' });
    const verify = item.getByRole('button', { name: 'Verify match' });
    const review = item.getByRole('heading', { name: 'Finish check' });
    const held = item.getByText('On hold', { exact: true });
    const reference = 'Client selection and vendor slip';
    const evidence = 'Corrected white unit checked against carton label';

    await login(page, 'tech@e2e.test');
    await page.goto('/inventory/staging');
    await expect(board).toBeVisible();
    await expect(projectTasks).toHaveCount(0);
    await page.goto(detail);
    await expect(item).toContainText('SP-6');
    await expect(item).toContainText('1 to assign');
    await expect(flag).toBeVisible();
    await expect(review).toHaveCount(0);
    await capture('item');
    await flag.click();
    const form = page.getByRole('dialog', { name: 'Flag discrepancy' });
    await expect(form).toContainText('Project manager');
    await form.getByRole('combobox', { name: 'Check for' }).selectOption('finish');
    await form.getByLabel('Expected value').fill('White');
    await form.getByLabel('Observed value').fill('Black');
    await form.getByLabel('Follow-up date').fill(project.due);
    await form.getByLabel('Reference', { exact: true }).fill(reference);
    await capture('flag');
    await form.getByRole('button', { name: 'Flag discrepancy' }).click();
    await expect(review).toBeVisible();
    await page.reload();
    await expect(review).toBeVisible();
    await expect(held).toBeVisible();
    await expect(item).toContainText('PM follow-up');
    await expect(item.locator('time')).toHaveAttribute('datetime', project.due);
    await expect(item).toContainText('Expected · White');
    await expect(item).toContainText('Observed · Black');
    await expect(item).toContainText(reference);
    await expect(flag).toHaveCount(0);
    await expect(verify).toHaveCount(0);
    const pending = {
      item_id: speaker.id, kind: 'finish', expected: 'White', observed: 'Black', proof: reference, due_on: project.due,
      raised: 'tech@e2e.test', verified: null, resolution: null, confirmed: null, evidence: null,
    };
    expect(await checks()).toEqual([pending]);
    expect(await equipment()).toEqual(original);

    await page.getByRole('link', { name: 'Show all equipment' }).click();
    const other = page.locator('article').filter({ has: page.getByRole('heading', { name: /Network switch/ }) });
    await expect(other).toContainText('SW-8');
    await expect(other.getByRole('button', { name: 'Flag discrepancy' })).toBeVisible();
    await expect(other).not.toContainText(/finish check|On hold|PM follow-up|White|Black/i);
    await allTasks();
    await expect(projectTasks).toHaveCount(1);
    await expect(task).toContainText('Ceiling speaker');
    await expect(task).toContainText('Check the approved model, fit or finish');
    await expect(task).toContainText(new Date(project.due + 'T12:00:00').toLocaleDateString('en-US', {
      month: 'short', day: 'numeric',
    }));
    await capture('tasks');

    await page.context().clearCookies();
    await login(page, 'pm@e2e.test');
    await page.goto('/inventory/staging');
    await expect(projectTasks).toHaveCount(1);
    await task.click();
    await expect(page).toHaveURL(detail);
    await expect(review).toBeVisible();
    await expect(item).toContainText('Verify the matching item before buying or packing.');
    await expect(verify).toBeVisible();
    await capture('review');
    await verify.click();
    const confirmation = page.getByRole('dialog', { name: 'Verify match' });
    const confirmed = confirmation.getByLabel('Confirmed value');
    const proof = confirmation.getByLabel('Verification reference');
    const submit = confirmation.getByRole('button', { name: 'Verify match' });
    await expect(confirmed).toHaveValue('');
    await expect(proof).toHaveValue('');
    await confirmed.fill('Black');
    await proof.fill('Supplier packing slip still shows black');
    await submit.click();
    await expect(confirmation.getByRole('alert')).toContainText('must match the expected value');
    await capture('mismatch');
    await confirmation.getByRole('button', { name: 'Cancel' }).click();
    await page.reload();
    await expect(review).toBeVisible();
    await expect(held).toBeVisible();
    expect(await checks()).toEqual([pending]);
    expect(await equipment()).toEqual(original);

    await verify.click();
    await confirmed.fill('White');
    await submit.click();
    await expect(proof).toBeFocused();
    await proof.fill(evidence);
    await submit.click();
    const verified = item.locator('summary').filter({ hasText: 'Match verified' });
    await expect(verified).toBeVisible();
    await page.reload();
    await expect(verified).toContainText('White');
    await expect(review).toHaveCount(0);
    await expect(held).toHaveCount(0);
    await expect(verify).toHaveCount(0);
    await verified.click();
    await expect(item.getByText(evidence, { exact: false })).toBeVisible();
    await capture('verified');
    await allTasks();
    await expect(projectTasks).toHaveCount(0);
    expect(await checks()).toEqual([{
      ...pending, verified: 'pm@e2e.test', resolution: 'verify', confirmed: 'White', evidence,
    }]);
    expect(await equipment()).toEqual(original);
  } finally {
    await db.query(
      'delete from purchasing.product_checks where project_id in (select id from projects.projects where core_project_id=$1)',
      [job.id],
    );
    await db.query('delete from projects.projects where core_project_id=$1', [job.id]);
    await db.query('delete from core.projects where id=$1', [job.id]);
    if (previous)
      await db.query("update projects.feature_settings set enabled=$1 where id='inventory_app'", [previous.enabled]);
    else await db.query("delete from projects.feature_settings where id='inventory_app'");
    await db.end();
  }
});
