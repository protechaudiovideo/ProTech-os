// Request a return in the browser (Ben, Dec 13; docs/features/purchasing.md PUR-130..PUR-147, protrack.md
// TRK-118..TRK-122): type an item we ordered, request the return, see it waiting for GrokBot (held: the switch is off),
// let "Remy" report the label through the REST mirror of its MCP tools, and print it. The return's tracking shows on
// ProTrack → Returns and not in the receiving list. Runs on desktop and phone (no sideways scroll).
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { PASSWORD } from './users';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: E2E_DB });
  await c.connect();
  try {
    return (await c.query(text, params)).rows as T[];
  } finally {
    await c.end();
  }
}

async function noSideScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

/** A Snap One order GrokBot placed 5 days ago with one line. */
async function placedOrder(item: string, tag: string) {
  const [o] = await sql<{ id: string }>(
    `insert into purchasing.orders (vendor, po_name, ship_to_label, status, vendor_order_number, placed_at, customer_name, job_name)
     values ('Snap One Partner Store', 'Smith Residence', 'NextFab', 'placed', $1, now() - interval '5 days', 'Smith Residence', 'Theater') returning id`,
    [`SO-${tag}`],
  );
  const [l] = await sql<{ id: string }>(
    `insert into purchasing.order_lines (order_id, item_name, part_number, quantity, placed_quantity, unit_cost_cents) values ($1, $2, 'AMP-100', 2, 2, 49900) returning id`,
    [o!.id, item],
  );
  return { orderId: o!.id, lineId: l!.id };
}

test('type an item, request a return, GrokBot reports the label, and it prints; the return is on ProTrack → Returns, not in receiving', async ({ page, context }, info) => {
  const tag = `${info.project.name}-${Date.now().toString(36)}`;
  const item = `Sonos Amp ${tag}`;
  const { orderId } = await placedOrder(item, tag);
  await login(page, 'admin@e2e.test');
  await page.goto('/purchasing/returns');
  await expect(page.getByTestId('text-page-title')).toHaveText('Returns');
  const box = page.getByTestId('card-request-return');
  await expect(box).toBeVisible();
  await page.getByTestId('input-return-search').fill(item);
  const result = page.locator('[data-testid^="result-return-order_line-"]', { hasText: item });
  await expect(result).toBeVisible();
  await expect(result).toContainText(`#SO-${tag}`);
  await expect(result).not.toContainText('$');
  await noSideScroll(page);
  await result.click();
  await expect(page.getByTestId('text-return-picked')).toHaveText(item);
  await page.getByTestId('input-return-qty').fill('1');
  await page.getByTestId('select-return-reason').selectOption('damaged');
  await page.getByTestId('input-return-note').fill('Dented on arrival');
  await expect(page.getByTestId('select-return-method')).toHaveValue('remy_decides');
  await page.getByTestId('button-request-return').click();

  // The return page: waiting for GrokBot, held because the switch is off by default.
  await expect(page).toHaveURL(/\/purchasing\/returns\/[0-9a-f-]{36}$/);
  const returnId = page.url().split('/').pop()!;
  await expect(page.getByTestId('text-page-title')).toHaveText(`1 × ${item}`);
  await expect(page.getByTestId('text-return-status')).toHaveText('Sent to GrokBot, waiting for the label');
  await expect(page.getByTestId('text-return-held')).toContainText('Held: GrokBot switch off');
  await expect(page.getByTestId('text-return-reason')).toHaveText('Damaged: Dented on arrival');
  await noSideScroll(page);

  // The same line again is refused (duplicate guard): the search says a return is open.
  await page.goto('/purchasing/returns');
  await page.getByTestId('input-return-search').fill(item);
  await expect(page.locator('[data-testid^="result-return-order_line-"]', { hasText: item })).toContainText('A return is already open');
  await expect(page.getByTestId(`return-held-${returnId}`)).toBeVisible();

  // Remy (a bot token on Ben) takes it and reports the label through the REST mirror of the MCP tools.
  const users = await (await page.request.get('/api/admin/users')).json();
  const ben = (users.items ?? users).find((u: { email: string }) => u.email === 'admin@e2e.test');
  const tok = await page.request.post('/api/admin/tokens', { data: { name: `Remy ${tag}`, userId: ben.id, scopes: ['purchasing:read', 'purchasing:write'] } });
  expect(tok.status()).toBe(201);
  const bearer = { Authorization: `Bearer ${(await tok.json()).token}` };
  const ready = await (await page.request.post('/api/agent/tools/returns_ready', { headers: bearer, data: {} })).json();
  const mine = ready.result.returns.find((x: { returnId: string }) => x.returnId === returnId);
  expect(mine).toMatchObject({ item, quantity: 1, vendor: 'Snap One Partner Store', orderNumber: `SO-${tag}`, reason: 'Damaged', shipFrom: { name: 'NextFab' } });
  expect((await page.request.post('/api/agent/tools/return_claim', { headers: bearer, data: { returnId } })).ok()).toBe(true);
  const tracking = `1Z${tag.replace(/[^A-Za-z0-9]/g, '').toUpperCase().padEnd(16, '0').slice(0, 16)}`;
  const label = await page.request.post('/api/agent/tools/return_report_label', {
    headers: bearer,
    data: {
      returnId, labelBase64: PNG, labelFilename: 'ups-return-label.png', labelContentType: 'image/png', rmaNumber: `RMA-${tag}`, method: 'drop_off',
      returnWindowEnds: new Date(Date.now() + 12 * 86_400_000).toLocaleDateString('en-CA'), carrier: 'UPS', trackingNumber: tracking, instructions: 'Drop at any UPS store',
    },
  });
  expect(label.ok(), await label.text()).toBe(true);

  await page.goto(`/purchasing/returns/${returnId}`);
  await expect(page.getByTestId('text-return-status')).toHaveText('Label ready');
  const card = page.getByTestId('card-return-label');
  await expect(card).toBeVisible();
  await expect(page.getByTestId('text-rma')).toHaveText(`RMA-${tag}`);
  await expect(page.getByTestId('text-return-instructions')).toHaveText('Drop at any UPS store');
  await expect(page.getByTestId('text-return-window')).toContainText(/1[12] days left/);
  await expect(page.getByTestId('img-return-label')).toBeVisible();
  await noSideScroll(page);
  // Print opens the label on its own print-friendly page.
  const [popup] = await Promise.all([context.waitForEvent('page'), page.getByTestId('button-print-label').click()]);
  await expect(popup.locator('img[alt="Return label"]')).toBeVisible();
  await popup.close();

  // The order page links the return and its label; the in-app notification says the label is ready.
  await page.goto(`/purchasing/orders/${orderId}`);
  await expect(page.getByTestId(`order-return-${returnId}`)).toContainText(item);
  await expect(page.getByTestId(`link-order-return-label-${returnId}`)).toBeVisible();
  const [note] = await sql<{ title: string }>(`select title from core.notifications where kind = 'return_label_ready' and title like $1 limit 1`, [`%${item}`]);
  expect(note?.title).toBe(`Return label ready for ${item}`);

  // Dropped off: the return's package is on ProTrack → Returns and not in the receiving list.
  await page.goto(`/purchasing/returns/${returnId}`);
  await page.getByTestId('button-mark-shipped').click();
  await expect(page.getByTestId('input-return-tracking')).toHaveValue(tracking);
  await page.getByTestId('button-save-shipped').click();
  await expect(page.getByTestId('text-return-shipped')).toContainText(tracking);
  await expect(page.getByTestId('text-return-status')).toHaveText('Sent back');

  const [pkg] = await sql<{ id: string; is_return: boolean }>(`select id, is_return from protrack.packages where tracking_number = $1`, [tracking]);
  expect(pkg?.is_return).toBe(true);
  await page.goto('/protrack/returns');
  await expect(page.getByTestId('text-returns-title')).toHaveText('Returns');
  const row = page.getByTestId(`row-return-package-${pkg!.id}`);
  await expect(row).toContainText(item);
  await expect(row).toContainText(`RMA-${tag}`);
  await expect(page.getByTestId(`return-carrier-status-${pkg!.id}`)).toHaveText('Label created');
  await expect(page.getByTestId(`return-refund-status-${pkg!.id}`)).toHaveText('Sent back');
  await noSideScroll(page);
  // D-45: Active / Processed / Returns under the title replaces the module tabs.
  await expect(page.getByTestId('segment-returns')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('segment-active').click();
  await expect(page.getByTestId('segment-active')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('page-packages')).toBeVisible();
  await expect(page.getByText(tracking)).toHaveCount(0);
  const active = await (await page.request.get('/api/protrack/packages/active')).json();
  expect(active.map((p: { id: string }) => p.id)).not.toContain(pkg!.id);
  // Tapping the return's row on ProTrack opens the purchase return (the row is the link, D-45).
  await page.goto('/protrack/returns');
  await expect(page.getByTestId(`row-return-package-${pkg!.id}`)).toHaveAttribute('href', `/purchasing/returns/${returnId}`);
  await page.getByTestId(`row-return-package-${pkg!.id}`).click();
  await expect(page).toHaveURL(new RegExp(`/purchasing/returns/${returnId}$`));
});

test('an item that is not in the list is requested by name and vendor', async ({ page }, info) => {
  const tag = `${info.project.name}-free-${Date.now().toString(36)}`;
  await login(page, 'pm@e2e.test');
  await page.goto('/purchasing/returns');
  await page.getByTestId('input-return-search').fill(`Wall plate ${tag}`);
  await expect(page.getByTestId('text-no-return-results')).toBeVisible();
  await page.getByTestId('button-return-not-listed').click();
  await expect(page.getByTestId('input-return-free-item')).toHaveValue(`Wall plate ${tag}`);
  await expect(page.getByTestId('button-request-return')).toBeDisabled();
  await page.getByTestId('input-return-free-vendor').fill('Amazon');
  await page.getByTestId('select-return-reason').selectOption('not_needed');
  await page.getByTestId('select-return-method').selectOption('drop_off');
  await page.getByTestId('button-request-return').click();
  await expect(page).toHaveURL(/\/purchasing\/returns\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('text-return-held')).toBeVisible();
  await noSideScroll(page);
});
