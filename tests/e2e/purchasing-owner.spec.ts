import { test, expect } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('multiple administrators cannot act as the purchase owner until the account is identified', async ({
  page,
}, info) => {
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const tag = info.project.name;
  const customer = 'Listening room ' + tag;
  const email = 'other-buyer-' + tag + '@example.test';
  try {
    await page.setViewportSize(tag === 'phone' ? { width: 393, height: 852 } : { width: 1440, height: 900 });
    await login(page, 'admin@e2e.test');
    const client = (await db.query('insert into core.customers(display_name) values($1) returning id', [customer]))
      .rows[0];
    const job = (
      await db.query(
        "insert into core.projects(customer_id,name,dtools_stage) values($1,'Speaker installation','Accepted') returning id",
        [client.id],
      )
    ).rows[0];
    const project = (
      await db.query(
        "insert into projects.projects(core_project_id,name,client_name,project_date) values($1,'Listening room',$2,current_date+24) returning id",
        [job.id, customer],
      )
    ).rows[0];
    const request = async (name: string, price: number) =>
      (
        await db.query(
          "insert into purchasing.requests(project_id,core_project_id,item_name,source,quantity,unit_cost_cents,vendor,requested_by_role,issue_ref) values($1,$2,$3,'manual',1,$4,'B&H','project_manager',$3) returning id",
          [project.id, job.id, name, price],
        )
      ).rows[0].id;
    const prepare = async (name: string, price: number) => {
      const requestIds = [await request(name, price)];
      const review = await page.request.post('/api/purchasing/review/requests', { data: { requestIds } });
      await expect(review).toBeOK();
      const created = await page.request.post('/api/purchasing/review/early', {
        data: {
          projectId: project.id,
          requestIds,
          scope: (await review.json()).scope,
          confirmEarly: true,
          evidence: 'Supplier reservation expires Friday',
        },
      });
      await expect(created).toBeOK();
      return (await created.json()).orders[0];
    };
    const pending = await prepare('Speaker mounting kit', 52000);
    const claimed = await prepare('Cable tray', 6500);
    const bracket = await request('Wall bracket', 8400);
    await expect(
      await page.request.post('/api/purchasing/review/requests/' + bracket, {
        data: { purpose: 'substitution', issueRef: 'Wall bracket', ancillaryCents: 0 },
      }),
    ).toBeOK();
    const tool = (name: string, data: object) =>
      page.request.post('/api/agent/tools/purchasing_order_' + name, { data });
    await expect(await tool('claim', { orderId: claimed.id })).toBeOK();
    await expect(
      await tool('report_failed', {
        orderId: claimed.id,
        reason: 'No response after vendor submission',
        uncertain: true,
      }),
    ).toBeOK();
    const inbox = (await (await page.request.get('/api/inbox')).json()).items.find(
      (i: { evidenceUrl: string }) => i.evidenceUrl === '/purchasing/orders/' + pending.id,
    );
    expect(inbox).toBeTruthy();

    // No configured owner and two eligible accounts. The normal admin edit
    // rights remain, but this browser cannot decide either of these orders.
    await db.query(
      "insert into core.users(email,name,role_id) select $1,'Another administrator',id from core.roles where key='admin'",
      [email],
    );
    await page.goto('/purchasing');
    await page.getByRole('button', { name: customer }).click();
    await expect(page.getByTestId('button-deposit-' + project.id)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Review early purchase' })).toHaveCount(0);
    await expect(page.getByText('Identify the company owner before approving purchases.')).toBeVisible();
    await page.getByRole('button', { name: 'Costs for Wall bracket' }).click();
    await expect(page.getByRole('dialog').getByText(/Related costs/)).toBeVisible();
    await expect(page.getByRole('dialog').getByRole('combobox')).toBeDisabled();
    await expect(page.getByText('Only the company owner can clear a substitution.')).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await page.goto('/purchasing/orders/' + pending.id);
    await expect(page.getByTestId('card-approval')).toBeVisible();
    await expect(
      page.getByTestId('card-approval').getByText('Identify the company owner before approving purchases.'),
    ).toBeVisible();
    await expect(page.getByTestId('button-approve-order')).toHaveCount(0);
    await expect(page.getByTestId('button-decline-order')).toHaveCount(0);
    await page.goto('/purchasing/orders/' + claimed.id);
    await expect(page.getByText(/vendor result|checkout.*uncertain|uncertain.*checkout/i).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Record vendor receipt' })).toHaveCount(0);
    await page.goto('/inbox?item=' + inbox.id);
    await expect(page.getByTestId('inbox-item-' + inbox.id)).toBeVisible();
    await expect(page.getByTestId('button-approve-' + inbox.id)).toHaveCount(0);
    await expect(
      page.getByTestId('inbox-item-' + inbox.id).getByText('Identify the company owner before approving purchases.'),
    ).toBeVisible();

    await db.query('delete from core.users where email=$1', [email]);
    await page.goto('/purchasing/orders/' + pending.id);
    await expect(page.getByTestId('button-decline-order')).toBeEnabled();
    await page.getByTestId('button-decline-order').click();
    await expect(page.getByTestId('status-declined').first()).toBeVisible();
    await expect(
      await page.request.post('/api/purchasing/review/orders/' + claimed.id + '/no-purchase', {
        data: { confirmedNoOrder: true, evidence: 'Vendor confirmed that no order was placed.' },
      }),
    ).toBeOK();
    await expect(await page.request.post('/api/purchasing/orders/' + claimed.id + '/cancel', { data: {} })).toBeOK();
    const remaining = await db.query("select id from purchasing.requests where project_id=$1 and status='open'", [
      project.id,
    ]);
    for (const row of remaining.rows) {
      await expect(await page.request.post('/api/purchasing/requests/' + row.id + '/cancel', { data: {} })).toBeOK();
    }
  } finally {
    await db.query('delete from core.users where email=$1', [email]);
    await db.end();
  }
});
