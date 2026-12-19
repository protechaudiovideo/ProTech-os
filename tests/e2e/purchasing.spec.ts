import { revealCrmControl } from './crm-sections';
// Purchasing in the browser (docs/features/purchasing.md): To order with the job gates, preparing orders, the
// Orders board, GrokBot's claim and report (through the REST mirror of its MCP tools) with a flagged difference,
// Ben approving an order, Mike's view (sundry prices, no equipment cost), Returns, the Vendor inbox, the payment
// run proposal (nothing is paid), and a technician flagging a line "needed" from the job hub. Runs on desktop and
// phone (no horizontal scroll).
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';
import { openSection } from './nav';

async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: E2E_DB });
  await c.connect();
  try {
    return (await c.query(text, params)).rows as T[];
  } finally {
    await c.end();
  }
}

/** A materials list on the Theater job (Smith Residence), installing in 20 days, with two lines. */
async function materials(tag: string) {
  const [job] = await sql<{ id: string }>(`select id from core.projects where dtools_id = 'e2e-j1'`);
  const [list] = await sql<{ id: string }>(
    `insert into projects.projects (name, project_date, client_name, core_project_id) values ($1, current_date + 20, 'Smith Residence', $2) returning id`,
    [`Theater materials ${tag}`, job!.id],
  );
  const [sw] = await sql<{ id: string }>(
    `insert into projects.items (project_id, item_name, brand, model_part_sku, qty_required, cost_per_unit, item_type) values ($1, $2, 'Araknis', 'AN-310', 2, 300, 'Equipment') returning id`,
    [list!.id, `Araknis switch ${tag}`],
  );
  const [ties] = await sql<{ id: string }>(
    `insert into projects.items (project_id, item_name, qty_required, cost_per_unit, item_type, vendor) values ($1, $2, 4, 5, 'Sundries', 'Home Depot') returning id`,
    [list!.id, `Wire ties ${tag}`],
  );
  return { listId: list!.id, jobId: job!.id, switchId: sw!.id, tiesId: ties!.id };
}

async function noSideScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test('Ben clears the gates, prepares orders, GrokBot places one with a difference, and Ben sees it flagged', async ({ page }, info) => {
  const tag = info.project.name;
  const m = await materials(tag);
  await sql(`insert into projects.dtools_diff_reports (project_id, trigger, summary, lines, signature, reconciled_at) values ($1, 'import', '{}', '[]', 'e2e', now())`, [m.listId]);
  await login(page, 'admin@e2e.test');
  await page.goto('/purchasing');
  await expect(page.getByTestId('text-page-title')).toHaveText('To order');
  await expect(page.getByTestId(`card-job-${m.listId}`)).toHaveCount(0);
  await page.getByRole('button', { name: 'Smith Residence' }).click();
  const card = page.getByTestId(`card-job-${m.listId}`);
  await expect(card).toBeVisible();
  await expect(card.getByText(`2 × Araknis switch ${tag}`)).toBeVisible();
  await expect(card.getByTestId('gate-deposit-blocked')).toBeVisible();
  await expect(card.getByTestId(`button-prepare-${m.listId}`)).toBeDisabled();
  await card.getByTestId(`button-deposit-${m.listId}`).click();
  await expect(card.getByTestId('gate-deposit-ok')).toBeVisible();
  // The list belongs to a D-Tools job (accepted) and was reconciled above.
  await expect(card.getByTestId('gate-accepted-ok')).toBeVisible();
  await expect(card.getByTestId('gate-reconciled-ok')).toBeVisible();
  await noSideScroll(page);
  await card.getByTestId(`button-prepare-${m.listId}`).click();

  // Two vendors → two orders, both approved by the rules.
  await expect(page).toHaveURL(/\/purchasing\/orders$/);
  const approved = page.getByTestId('column-approved');
  await expect(approved.getByText('Snap One Partner Store').first()).toBeVisible();
  await expect(approved.getByText('Home Depot').first()).toBeVisible();
  await noSideScroll(page);

  // GrokBot (a bot token on Ben) claims and reports the Snap One order through the REST mirror of its MCP tools.
  const users = await (await page.request.get('/api/admin/users')).json();
  const ben = (users.items ?? users).find((u: { email: string }) => u.email === 'admin@e2e.test');
  const tok = await page.request.post('/api/admin/tokens', { data: { name: `GrokBot ${tag}`, userId: ben.id, scopes: ['purchasing:read', 'purchasing:write'] } });
  expect(tok.status()).toBe(201);
  const bearer = { Authorization: `Bearer ${(await tok.json()).token}` };
  const ready = await (await page.request.post('/api/agent/tools/purchasing_orders_ready', { headers: bearer, data: {} })).json();
  const order = ready.result.orders.find((o: { vendor: string; lines: Array<{ name: string }> }) => o.vendor === 'Snap One Partner Store' && o.lines[0]!.name === `Araknis switch ${tag}`);
  expect(order.poName).toBe('Smith Residence');
  expect((await page.request.post('/api/agent/tools/purchasing_order_claim', { headers: bearer, data: { orderId: order.orderId } })).ok()).toBe(true);
  const placed = await page.request.post('/api/agent/tools/purchasing_order_report_placed', {
    headers: bearer,
    data: {
      orderId: order.orderId, vendorOrderNumber: `SO-${tag}-1`, total: 640, shipMethod: 'FedEx Ground', confirmationText: `Order SO-${tag}-1 received`,
      lines: [{ name: `Araknis switch ${tag}`, partNumber: 'AN-310', quantity: 2, unitPrice: 300 }, { name: 'Patch cables', quantity: 1, unitPrice: 40 }],
    },
  });
  expect(placed.ok(), await placed.text()).toBe(true);

  await page.goto(`/purchasing/orders/${order.orderId}`);
  await expect(page.getByTestId('text-vendor-order-number')).toHaveText(`SO-${tag}-1`);
  await expect(page.getByTestId('list-mismatches')).toContainText('Extra line not on the approved order');
  await expect(page.getByTestId('text-po-name')).toHaveText('Smith Residence');
  await expect(page.getByTestId('text-ship-to')).toContainText('NextFab');
  await expect(page.getByTestId('text-confirmation')).toContainText(`SO-${tag}-1`);
  await noSideScroll(page);
  await page.getByTestId('button-accept-differences').click();
  await expect(page.getByText('Differences (accepted)')).toBeVisible();

  // The board flags it until then; the line on the job says Ordered.
  const [line] = await sql<{ last_updated_status_1: string; qty_ordered: number; in_bin_ready: string }>(`select last_updated_status_1, qty_ordered, in_bin_ready from projects.items where id = $1`, [m.switchId]);
  expect(line).toMatchObject({ last_updated_status_1: 'Ordered', qty_ordered: 2, in_bin_ready: 'No' });
});

test('Ben approves an order the rules sent to him', async ({ page }, info) => {
  const tag = `${info.project.name}-approve`;
  await login(page, 'admin@e2e.test');
  const users = await (await page.request.get('/api/admin/users')).json();
  const ben = (users.items ?? users).find((u: { email: string }) => u.email === 'admin@e2e.test');
  const tok = await page.request.post('/api/admin/tokens', { data: { name: `Bot ${tag}`, userId: ben.id, scopes: ['purchasing:read', 'purchasing:write'] } });
  const bearer = { Authorization: `Bearer ${(await tok.json()).token}` };
  // A bot's request over $100 that is not in any job's scope needs Ben.
  const req = await page.request.post('/api/purchasing/requests', { headers: bearer, data: { itemName: `Rack drawer ${tag}`, quantity: 1, unitCost: 180, vendor: 'B&H' } });
  expect(req.status(), await req.text()).toBe(201);
  const prepared = await (await page.request.post('/api/purchasing/orders/prepare', { data: { requestIds: [(await req.json()).id] } })).json();
  const id = prepared.orders[0].id;
  await page.goto('/purchasing/orders?status=needs_approval');
  await page.getByTestId(`card-order-${id}`).click();
  await expect(page.getByTestId('card-approval')).toBeVisible();
  await expect(page.getByTestId('list-approval-reasons')).toContainText('over $100');
  await page.getByTestId('input-decision-note').fill('OK for the shop');
  await page.getByTestId('button-approve-order').click();
  await expect(page.getByTestId('status-approved').first()).toBeVisible();
  await noSideScroll(page);
});

test('Mike adds an on-site buy and prepares it; he sees sundry prices but not equipment cost or the payment run', async ({ page }, info) => {
  const tag = `${info.project.name}-pm`;
  const m = await materials(tag);
  await login(page, 'pm@e2e.test');
  await page.goto('/purchasing');
  await expect(page.getByTestId('text-page-title')).toHaveText('To order');
  await expect(page.getByTestId('tab-purchasing-payment-run')).toHaveCount(0);
  await expect(page.getByTestId(`card-job-${m.listId}`)).toHaveCount(0);
  await page.getByRole('button', { name: 'Smith Residence' }).click();
  const card = page.getByTestId(`card-job-${m.listId}`);
  await expect(card.getByText(`4 × Wire ties ${tag}`)).toBeVisible();
  await expect(card.getByText('$5.00 each')).toBeVisible();
  await expect(card.getByText('$300.00 each')).toHaveCount(0);
  await expect(card.getByTestId(`button-deposit-${m.listId}`)).toHaveCount(0); // payment facts are Ben's

  await page.getByTestId('button-add-request').click();
  await page.getByTestId('select-request-job').selectOption('');
  await page.getByTestId('input-request-item').fill(`Velcro roll ${tag}`);
  await page.getByTestId('input-request-qty').fill('3');
  await page.getByTestId('input-request-cost').fill('12.50');
  await page.getByTestId('select-request-vendor').selectOption('Home Depot');
  await page.getByTestId('button-save-request').click();
  await page.getByRole('button', { name: 'All clients' }).click();
  await page.getByRole('button', { name: 'Business expenses' }).click();
  const other = page.getByTestId('card-business-expenses');
  await expect(other.getByText(`3 × Velcro roll ${tag}`)).toBeVisible();
  await other.getByTestId('button-prepare-business').click();
  await expect(page).toHaveURL(/\/purchasing\/orders\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('status-approved').first()).toBeVisible();
  await expect(page.getByTestId('text-po-name')).toHaveText('Business Expenses');
  await expect(page.getByTestId('text-order-totals')).toContainText('$37.50');
  expect((await page.request.get('/api/purchasing/payment-runs')).status()).toBe(403);
  await noSideScroll(page);
});

test('returns, the vendor inbox and the payment run proposal', async ({ page }, info) => {
  const tag = info.project.name;
  await login(page, 'admin@e2e.test');
  await page.goto('/purchasing/returns');
  await expect(page.getByTestId('text-returns-title')).toHaveText('Returns');
  await page.getByTestId('button-new-return').click();
  await page.getByTestId('input-return-item').fill(`Extra router ${tag}`);
  await page.getByTestId('input-return-reason').fill('A replacement arrived and the old one works');
  await page.getByTestId('button-save-return').click();
  const ret = page.locator('[data-testid^="card-return-"]', { hasText: `Extra router ${tag}` });
  await expect(ret).toBeVisible();
  await ret.getByText('Edit details', { exact: true }).click();
  await ret.locator('[data-testid^="select-return-status-"]').selectOption('sent');
  await expect(ret.locator('[data-testid^="return-status-"]')).toHaveText('Sent back');
  await noSideScroll(page);

  await page.goto('/purchasing');
  await expect(page.getByTestId('tab-purchasing-returns')).toHaveCount(0);
  await openSection(page, 'tab-purchasing-inbox');
  await expect(page.getByTestId('text-page-title')).toHaveText('Vendor inbox');
  await expect(page.getByTestId('text-inbox-off')).toBeVisible();

  // Isolate checkout from the separate over-limit case, which leaves a $29,900 balance in the test database.
  const balance = {
    invoices: [{ invoiceNumber: 'IN 719', amountCents: 500000, balanceCents: 500000, dueDate: '2025-01-02', issueDate: '2024-12-02' }],
    paymentMethods: [{ label: 'VISA0003', last4: '0003', rawValue: 'test-card', brand: 'Visa' }],
    balanceDueCents: 500000, creditMemos: [],
  };
  await sql(`insert into balances.sites (id, data, fetched_at, last_status) values ('snapav', $1, now(), 'ok')
    on conflict (id) do update set data = excluded.data, fetched_at = now(), last_status = 'ok', queued_at = null, hold = null`, [balance]);
  await openSection(page, 'tab-purchasing-payment-run');
  await expect(page.getByTestId('text-nothing-paid')).toBeVisible();
  await page.getByTestId('run-vendor').selectOption('snapav');
  await page.getByTestId('button-propose-run').click();
  await expect(page.getByTestId('vendor-plan-snapav')).toContainText('0003');
  await expect(page.getByTestId('list-run-lines')).not.toContainText('Origin Acoustics');
  await expect(page.locator('[data-testid^="card-run-"]')).toBeVisible();
  await page.getByTestId('button-approve-run').click();
  await expect(page.getByTestId('run-status')).toContainText('Approved by');
  await noSideScroll(page);
  await page.getByRole('link', { name: /Review Snap AV/ }).click();
  await expect(page.getByTestId('payment-run-review')).toContainText('•••• 0003');
  await expect(page.getByTestId('open-pay-dialog')).toBeEnabled();
  await noSideScroll(page);
});

test('a technician has no Purchasing, but flags a job line as needed from the job hub', async ({ page }, info) => {
  const tag = `${info.project.name}-tech`;
  const m = await materials(tag);
  await login(page, 'tech@e2e.test');
  await expect(page.getByTestId('nav-module-purchasing')).toHaveCount(0);
  expect((await page.request.get('/api/purchasing/to-order')).status()).toBe(403);
  await page.goto(`/projects/${m.jobId}`);
  await revealCrmControl(page, 'tab-job-equipment');
  await page.getByTestId('tab-job-equipment').click();
  await page.getByTestId(`button-flag-needed-${m.tiesId}`).click();
  await expect(page.getByText('Flagged. Mike or Ben will order it.').first()).toBeVisible();
  const [req] = await sql<{ status: string; source: string }>(`select status, source from purchasing.requests where project_item_id = $1`, [m.tiesId]);
  expect(req).toMatchObject({ status: 'flagged', source: 'technician' });
});
