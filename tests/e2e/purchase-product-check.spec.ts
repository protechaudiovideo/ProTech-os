import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import type { JobContext } from '../../server/purchasing/context';
import type { Material } from '../../server/purchasing/fulfillment-data';
import { productScope } from '../../server/purchasing/product-check-data';
import { login } from './login';

async function openRequests(page: Page, list: string) {
  await page.goto('/purchasing');
  const search = page.getByLabel('Search clients');
  const client = page.getByRole('button', { name: 'Linden Residence', exact: true });
  await expect(search.or(client).first()).toBeVisible();
  if (await search.isVisible()) await search.fill('Linden Residence');
  await client.click();
  const card = page.getByTestId('card-job-' + list);
  await expect(card).toContainText('DM-42');
  return card;
}

test('a pending product check holds its own mount while the other model can be ordered', async ({ page, isMobile, browser }, info) => {
  const url = new URL(E2E_DB);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !url.pathname.endsWith('_e2e'))
    throw new Error('Product check fixtures require a local E2E database.');
  const db = new pg.Client({ connectionString: E2E_DB });
  const job = randomUUID(), list = randomUUID(), held = randomUUID(), ready = randomUUID(), check = randomUUID();
  await db.connect();
  const { rows: [previous] } = await db.query("select enabled from projects.feature_settings where id='inventory_app'");
  try {
    await db.query("insert into projects.feature_settings(id,enabled) values('inventory_app',true) on conflict(id) do update set enabled=true");
    await db.query("insert into core.projects(id,name,dtools_stage) values ($1,'Media room','Deposit Paid')", [job]);
    await db.query(`insert into projects.projects(id,core_project_id,name,client_name,project_date)
      values ($1,$2,'Media room','Linden Residence',current_date+20)`, [list, job]);
    await db.query(`insert into projects.items(id,project_id,item_name,model_part_sku,qty_required,item_type,"group",vendor,cost_per_unit)
      values ($1,$3,'Display mount','DM-42',1,'Equipment','Displays A','B&H',70),
             ($2,$3,'Display mount','DM-65',2,'Equipment','Displays B','B&H',95)`, [held, ready, list]);
    await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 940 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await login(page, 'admin@e2e.test');
    // Start with real saved requests. A later warehouse check affects only the exact item.
    const saved = await page.request.get('/api/purchasing/to-order/' + list);
    await expect(saved).toBeOK();
    const requests = (await saved.json()).requests as { id: string; projectItemId: string }[];
    const blockedId = requests.find(r => r.projectItemId === held)!.id;
    const readyId = requests.find(r => r.projectItemId === ready)!.id;
    const scope = productScope(
      { coreProjectId: job, customer: null, clientName: 'Linden Residence', siteAddress: null } as JobContext,
      { projectId: list, itemId: held, item: 'Display mount', model: 'DM-42', quantity: 1,
        room: null, system: null, brand: null, supplier: null } as Material,
    );
    const flag = (id: string) => db.query(`insert into purchasing.product_checks
      (id,project_id,item_id,scope,kind,expected,observed,proof,due_on,actor_id,input_hash)
      select $1,$2,$3,$4,'fit','Bracket A','Bracket B','Inspection sheet',current_date+3,id,'fixture'
      from core.users where email='admin@e2e.test' returning to_char(due_on,'Dy, Mon FMDD') as due`, [id, list, held, scope]);
    const { rows: [pending] } = await flag(check);
    const card = await openRequests(page, list);
    const blocked = card.getByTestId('row-request-' + blockedId);
    const other = card.getByTestId('row-request-' + readyId);
    const prepare = card.getByTestId('button-prepare-' + list);
    await expect(other).toContainText('DM-65');
    await expect(prepare).toBeVisible();
    if (process.env.PRODUCT_CHECK_PROOF) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: process.env.PRODUCT_CHECK_PROOF + '/purchase-' + info.project.name + '.png',
        animations: 'disabled', scale: 'css' });
    }
    await expect(blocked.getByRole('checkbox')).toBeDisabled();
    await expect(blocked.getByRole('checkbox')).not.toBeChecked();
    await expect(blocked.getByRole('checkbox')).toHaveAccessibleDescription(/DM-42.*On hold/);
    await expect(blocked).toContainText('On hold');
    await expect(blocked).toContainText(pending.due);
    await expect(page.getByText('2 units to order · 1 on hold')).toBeVisible();
    await expect(card).not.toContainText(/Bracket A|Bracket B|Inspection sheet/);
    await expect(other.getByRole('checkbox')).toBeChecked();
    await expect(other).not.toContainText('On hold');
    await expect(card).toContainText('1 of 2 selected');
    await other.getByRole('checkbox').click();
    await expect(prepare).toBeDisabled();
    const staging = blocked.getByRole('link', { name: 'Receiving and staging' });
    await expect(staging).toHaveAttribute('href', '/inventory/staging?projectId=' + list + '&itemId=' + held);
    if (isMobile) {
      expect((await staging.boundingBox())!.height).toBe(34);
      const prepareHeight = (await prepare.boundingBox())!.height;
      // The shared touch target is 34px. A prominent action can use up to 40px.
      expect(prepareHeight).toBeGreaterThanOrEqual(34);
      expect(prepareHeight).toBeLessThanOrEqual(40);
    }
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: isMobile ? 320 : 820, height: 852 });
    expect(await card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await staging.click();
    await expect(page.getByLabel('Materials list')).toHaveValue(list);
    await expect(page.getByRole('article')).toContainText('DM-42');
    await expect(page.getByRole('article')).not.toContainText('DM-65');

    // A Purchasing-only viewer can see the hold and due date but has no staging access.
    const viewer = await browser.newContext();
    const { rows: overrides } = await db.query(`insert into core.user_permission_overrides(user_id,module,level)
      select id, module, access::core.access_level from core.users
      cross join (values ('projects','none'),('inventory','none'),('purchasing','view')) m(module, access)
      where email='va@e2e.test' on conflict do nothing returning user_id,module`);
    try {
      const limited = await viewer.newPage();
      await login(limited, 'va@e2e.test');
      const view = await openRequests(limited, list);
      await expect(view.getByTestId('row-request-' + blockedId)).toContainText(pending.due);
      await expect(view.getByRole('link')).toHaveCount(0);
      await expect(view.getByRole('checkbox')).toHaveCount(0);
    } finally {
      await viewer.close();
      for (const row of overrides) await db.query('delete from core.user_permission_overrides where user_id=$1 and module=$2', [row.user_id, row.module]);
    }

    await openRequests(page, list);
    // A change to the other supplier refreshes the board. Recheck even a hand-picked line.
    const vendor = other.getByRole('combobox');
    await db.query(`update purchasing.product_checks set resolution_id=$2,resolution_hash='resolved',
      resolution='verify',confirmed='Bracket A',evidence='Approved sample',resolved_by=actor_id,resolved_at=now()
      where id=$1`, [check, randomUUID()]);
    await vendor.selectOption('Best Buy');
    await expect(blocked.getByRole('checkbox')).toBeChecked();
    await expect(blocked).not.toContainText('On hold');
    await blocked.getByRole('checkbox').click();
    await blocked.getByRole('checkbox').click();
    await expect(card).toContainText('2 of 2 selected');
    await flag(randomUUID());
    await vendor.selectOption('B&H');
    await expect(blocked.getByRole('checkbox')).toBeDisabled();
    await expect(blocked.getByRole('checkbox')).not.toBeChecked();
    await expect(other.getByRole('checkbox')).toBeChecked();
    const response = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/api/purchasing/orders/prepare'));
    await prepare.click();
    const prepared = await response;
    expect(prepared.request().postDataJSON()).toEqual({ requestIds: [readyId] });
    expect(prepared.status()).toBe(201);
    await expect(page).toHaveURL(/\/purchasing\/orders\//);
    await openRequests(page, list);
    await expect(other).toHaveCount(0);
    await expect(prepare).toBeDisabled();
    await expect(blocked).toContainText(pending.due);
  } finally {
    try {
      if (previous) await db.query("update projects.feature_settings set enabled=$1 where id='inventory_app'", [previous.enabled]);
      else await db.query("delete from projects.feature_settings where id='inventory_app'");
      await db.query('delete from purchasing.product_checks where project_id=$1', [list]);
      await db.query('delete from purchasing.orders where project_id=$1', [list]);
      await db.query('delete from purchasing.requests where project_id=$1', [list]);
      await db.query('delete from projects.projects where id=$1', [list]);
      await db.query('delete from core.projects where id=$1', [job]);
    } finally { await db.end(); }
  }
});
