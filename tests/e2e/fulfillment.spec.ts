import { test, expect, type Locator } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('room custody, bench result, van and related purchase costs', async ({ page }, info) => {
  const phone = info.project.name === 'phone';
  const suffix = info.project.name;
  const name = 'Staging example ' + suffix;
  const id = 'PH4-' + suffix;
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const {
    rows: [previous],
  } = await db.query("select enabled from projects.feature_settings where id='inventory_app'");
  try {
    await db.query(
      "insert into projects.feature_settings(id,enabled) values('inventory_app',true) on conflict(id) do update set enabled=true",
    );
    const customer = (await db.query('insert into core.customers(display_name) values ($1) returning id', [name]))
      .rows[0];
    const job = (
      await db.query(
        "insert into core.projects(customer_id,name,dtools_stage,number) values ($1,'Media room','Deposit Paid',$2) returning id",
        [customer.id, id],
      )
    ).rows[0];
    const project = (
      await db.query(
        "insert into projects.projects(core_project_id,name,client_name,project_date) values ($1,'Media room',$2,current_date+18) returning id",
        [job.id, name],
      )
    ).rows[0];
    const model = 'STAGE-' + suffix;
    const item = (
      await db.query(
        "insert into projects.items(project_id,item_name,brand,model_part_sku,location,qty_required,cost_per_unit,vendor,last_updated_status_1) values ($1,$2,'Studio',$3,'Study',1,149,'B&H','Inventory') returning id",
        [project.id, model + ' bookshelf speaker', model],
      )
    ).rows[0];
    const request = (
      await db.query(
        "insert into purchasing.requests(project_id,core_project_id,item_name,source,quantity,unit_cost_cents,vendor,requested_by_role) values($1,$2,'Support bracket','manual',1,5200,'B&H','project_manager') returning id",
        [project.id, job.id],
      )
    ).rows[0];
    await page.setViewportSize(phone ? { width: 393, height: 852 } : { width: 1440, height: 900 });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: async () => {
            throw new Error('No camera in this synthetic fixture');
          },
        },
      });
    });
    await login(page, 'admin@e2e.test');
    // Inventory creates its default van, packout and warehouse on first
    // access. Use those locations before adding stock to the shared test app.
    type Entry = { id: string; name: string };
    const find = async (path: string, name: string) => {
      const response = await page.request.get('/api/inventory/' + path);
      await expect(response).toBeOK();
      const entries = (await response.json()) as Entry[];
      const entry = entries.find((row) => row.name === name);
      expect(entry, 'Missing inventory entry ' + name).toBeDefined();
      return entry!;
    };
    const warehouse = await find('locations', 'Warehouse');
    const folder = await find('folders?locationId=' + warehouse.id, 'New Equipment');
    const created = await page.request.post('/api/inventory/items', {
      data: {
        folderId: folder.id,
        name: model + ' bookshelf speaker',
        category: 'equipment',
        quantity: 1,
        barcode: model,
      },
    });
    await expect(created).toBeOK();
    const stock = (await created.json()) as Entry;
    await page.goto('/inventory/reservations');
    await page.getByRole('button', { name: 'Staging', exact: true }).click();
    await page.getByRole('link', { name: /Receiving and staging/ }).click();
    await page.getByRole('button', { name: 'Staging actions' }).click();
    await page.getByRole('menuitem', { name: 'Materials list' }).click();
    await page.getByRole('combobox', { name: 'Materials list' }).selectOption(project.id);
    await expect(page.getByRole('heading', { name: /bookshelf speaker/ })).toBeVisible();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    const action = async (name: string, fields?: (d: Locator) => Promise<void>) => {
      await button(name).click();
      await expect(dialog).toBeVisible();
      if (fields) await fields(dialog);
      await dialog.getByRole('button', { name, exact: true }).click();
      await expect(dialog).toBeHidden();
    };
    const holder = async (d: Locator) => d.getByLabel('Person or location').fill('Warehouse team');
    const proof = async (d: Locator) => d.getByLabel('Evidence or reference').fill('Reference ' + model);
    await action('Assign room', async (d) => {
      await d.getByLabel('Bench test required').check();
      await expect(d.getByLabel('Room', { exact: true })).toHaveValue('Study');
    });
    await action('Reserve stock');
    await action('Pull stock', async (d) => {
      await holder(d);
      await d.getByRole('button', { name: 'Scan', exact: true }).click();
      await expect(d.getByText(/Camera unavailable/)).toBeVisible();
      await d.getByLabel('Serial number').fill('UNIT-' + suffix);
      await proof(d);
    });
    expect((await db.query('select quantity from inventory.items where id=$1', [stock.id])).rows[0].quantity).toBe(1);
    await action('Inspect', proof);
    await expect(button('Stage bin')).toHaveCount(0);
    await action('Bench test', async (d) => {
      await d.getByLabel('Test result').selectOption('passed');
      await d
        .getByLabel('Configuration and observed result')
        .fill('Signal reached both channels on the test amplifier.');
    });
    await action('Stage bin', async (d) => {
      await holder(d);
      await d.getByLabel('Bin label').fill('Study 01');
    });
    await expect(page.getByText(/Bin Study 01/)).toBeVisible();
    expect((await db.query('select quantity from inventory.items where id=$1', [stock.id])).rows[0].quantity).toBe(0);
    for (const width of phone ? [320, 393] : [820, 1440]) {
      await page.setViewportSize({ width, height: phone ? 852 : 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(
        1,
      );
    }
    if (process.env.PROOF_STAGE === 'after')
      await page.screenshot({ path: '../proof/inventory/bin-after-' + suffix + '.png' });
    await action('Load van', async (d) => {
      await holder(d);
      await d.getByLabel('Van', { exact: true }).fill('Van 2');
    });
    await action('Record installation', proof);
    await action('Confirm cleanup', proof);
    await page.reload();
    await expect(page.getByText(/Cleaned up/)).toBeVisible();
    await page.getByText(/Custody history/).click();
    await expect(page.getByText(/Signal reached both channels/)).toBeVisible();
    expect((await db.query('select quantity from inventory.items where id=$1', [stock.id])).rows[0].quantity).toBe(0);
    expect(
      (await db.query('select count(*)::int n from purchasing.custody_events where item_id=$1', [item.id])).rows[0].n,
    ).toBe(9);

    await page.goto('/purchasing');
    await page.getByRole('button', { name }).click();
    const row = page.getByTestId('row-request-' + request.id);
    await row.getByRole('button', { name: 'Costs for Support bracket' }).click();
    await dialog.getByLabel('Related issue').fill('Study wall');
    await dialog.getByLabel('Tax and shipping').fill('8.50');
    await dialog.getByRole('button', { name: 'Save costs' }).click();
    await expect(row.getByText(/study wall.*\$8\.50/)).toBeVisible();
    await row.getByRole('button', { name: 'Costs for Support bracket' }).click();
    await expect(dialog.getByText(/Related costs.*\$60\.50/)).toBeVisible();
  } finally {
    if (previous)
      await db.query("update projects.feature_settings set enabled=$1 where id='inventory_app'", [previous.enabled]);
    else await db.query("delete from projects.feature_settings where id='inventory_app'");
    await db.end();
  }
});

test('owner reviews the precise early selection and reconciles an uncertain vendor result', async ({ page }, info) => {
  const name = 'Purchasing exercise ' + info.project.name;
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const {
    rows: [customer],
  } = await db.query('insert into core.customers(display_name) values ($1) returning id', [name]);
  const {
    rows: [job],
  } = await db.query(
    "insert into core.projects(customer_id,name,dtools_stage,number) values ($1,'Audio upgrade','Accepted',$2) returning id",
    [customer.id, 'EARLY-' + info.project.name],
  );
  const {
    rows: [project],
  } = await db.query(
    "insert into projects.projects(core_project_id,name,client_name,project_date) values ($1,'Audio upgrade',$2,current_date+23) returning id",
    [job.id, name],
  );
  await db.query(
    "insert into purchasing.requests(project_id,core_project_id,item_name,source,quantity,unit_cost_cents,vendor,requested_by_role) values($1,$2,'Mounting rail','manual',1,52000,'B&H','project_manager')",
    [project.id, job.id],
  );
  await db.end();
  await login(page, 'admin@e2e.test');
  await page.goto('/purchasing');
  await page.getByRole('button', { name }).click();
  await expect(page.getByTestId('button-prepare-' + project.id)).toBeDisabled();
  await page.getByRole('button', { name: 'Review early purchase' }).click();
  const modal = page.getByRole('dialog');
  await expect(modal.getByText(/Related costs.*\$520/)).toBeVisible();
  await modal.getByLabel('Reason and supporting reference').fill('Owner decision on supplier deadline A12');
  await modal.getByRole('checkbox').check();
  await modal.getByRole('button', { name: 'Authorize and prepare' }).click();
  await expect(page.getByTestId('button-approve-order')).toBeEnabled();
  await page.getByTestId('button-approve-order').click();
  await expect(page.getByTestId('status-approved').first()).toBeVisible();
  const orderId = new URL(page.url()).pathname.split('/').at(-1);
  expect((await page.request.post('/api/agent/tools/purchasing_order_claim', { data: { orderId } })).ok()).toBe(true);
  expect(
    (
      await page.request.post('/api/agent/tools/purchasing_order_report_failed', {
        data: { orderId, reason: 'Vendor timed out after confirmation', uncertain: true },
      })
    ).ok(),
  ).toBe(true);
  await page.reload();
  await page.getByRole('button', { name: 'Record vendor receipt' }).click();
  await modal.getByLabel('Vendor order number').fill('DEMO-RECEIPT-01');
  await modal.getByLabel('Shipping method').fill('Ground');
  await modal.getByLabel('Total charged').fill('520');
  await modal.getByLabel('Confirmation or supporting reference').fill('Vendor invoice reviewed');
  await modal.getByRole('checkbox').check();
  await modal.getByRole('button', { name: 'Record receipt', exact: true }).click();
  await expect(page.getByTestId('text-vendor-order-number')).toHaveText('DEMO-RECEIPT-01');
  await expect(page.getByTestId('card-mismatches')).toBeVisible();
  await expect(page.getByTestId('button-retry-order')).toHaveCount(0);
});
