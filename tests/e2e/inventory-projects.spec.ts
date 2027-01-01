import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';
import type { ProjectStockLine } from '@shared/inventory/reservation-overview';

const reserved: ProjectStockLine = {
  projectId: 'p1', projectName: 'Media room', projectItemId: 'm1', itemName: 'Studio amp', quantity: 2,
  status: 'reserved', room: 'Rack', sku: 'AMP-2', inventoryItemId: 'stock', locationName: 'Warehouse',
  onHand: 5, available: 3, inBinReady: 'No', pickupLocation1: null, updatedAt: '2026-12-31T18:00:00.000Z',
  canStage: true, canUndo: false, stagedAt: null, reason: null,
};
const review: ProjectStockLine = {
  ...reserved, projectId: 'p2', projectName: 'Media room', projectItemId: 'm2', itemName: 'Custom speaker',
  room: 'Patio', status: 'review', sku: 'SPEAKER 2/BLK', inventoryItemId: null, locationName: null,
  onHand: null, available: null, canStage: false, reason: 'Confirm the stock match and quantity.',
};

async function mockInventory(page: Page, lines: ProjectStockLine[], access = 'manage', reject = false) {
  const user = { id: 'person', name: 'Inventory', email: 'inventory@example.test', role: 'admin', isAdmin: true,
    access: { inventory: 'manage', projects: access } };
  const writes: unknown[] = [];
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user }, '/api/inventory/auth/me': { user },
    '/api/engineering/tests': { tasks: [], editor: false },
    '/api/inventory/staging': { connected: true, projects: [], tasks: [], items: [] },
  };
  await page.route('**/api/**', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/inventory/reservation-overview') {
      const requested = url.searchParams.get('projectId');
      const stockLines = lines.filter(line => !requested || line.projectId === requested);
      return route.fulfill({ json: { connected: access !== 'none', pending: [], folders: [], stockLines } });
    }
    if (request.method() === 'PATCH' && url.pathname === '/api/projects/items/m1') {
      const body = request.postDataJSON();
      writes.push(body);
      if (reject) return route.fulfill({ status: 409, json: { message: 'Check the latest count.' } });
      const staged = body.inBinReady === 'Yes';
      const updatedAt = staged ? '2026-12-31T19:00:00.000Z' : '2026-12-31T20:00:00.000Z';
      lines[0] = {
        ...reserved, inBinReady: body.inBinReady, pickupLocation1: body.pickupLocation1, updatedAt,
        status: staged ? 'staged' : 'reserved', onHand: staged ? 3 : 5, stagedAt: staged ? updatedAt : null,
        canStage: !staged, canUndo: staged,
      };
      return route.fulfill({ json: { ...lines[0], id: 'm1' } });
    }
    return route.fulfill({ json: fixtures[url.pathname] ?? [] });
  });
  return writes;
}

test('Projects opens the exact request, stages once with the displayed snapshot and restores it from History', async ({ page }) => {
  const writes = await mockInventory(page, [reserved, review]);
  await page.goto('/inventory/reservations');
  await expect(page.getByTestId('stock-location-projects')).toHaveAttribute('aria-current', 'page');
  const job = page.getByTestId('stock-project-p1');
  for (const width of [320, 393, 820, 1440]) {
    await page.setViewportSize({ width, height: 852 });
    await expect(job).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await expect(page.getByTestId('project-stock-detail')).toBeVisible({ visible: width === 1440 });
  }
  await job.click();
  const detail = page.getByTestId('project-stock-detail');
  await expect(detail).toContainText('5 on shelf');
  await expect(detail).not.toContainText(review.itemName);
  await page.getByRole('link', { name: 'View staging' }).click();
  const stage = page.getByRole('button', { name: 'Stage 2 Studio amp' });
  await expect(stage).toBeVisible();
  await stage.evaluate((el: HTMLButtonElement) => { el.click(); el.click(); });
  await expect(detail).toContainText('All inventory items have been staged.');
  await expect(detail).toContainText('3 on shelf');
  await expect(page.getByRole('button', { name: 'History', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(writes).toEqual([{
    inBinReady: 'Yes', pickupLocation1: 'Locker',
    expectedStage: { updatedAt: reserved.updatedAt, inBinReady: 'No', pickupLocation1: null },
  }]);
  await page.reload();
  await detail.getByRole('button', { name: 'Undo staging Studio amp' }).click();
  await expect(stage).toBeVisible();
  await expect(detail).toContainText('5 on shelf');
  expect(writes).toHaveLength(2);
  expect(writes[1]).toMatchObject({
    inBinReady: 'No', expectedStage: { inBinReady: 'Yes', pickupLocation1: 'Locker', updatedAt: '2026-12-31T19:00:00.000Z' },
  });
});

test('phone drill-in keeps unresolved stock read-only with a scoped search and a route back to warehouse tasks', async ({ page }) => {
  const writes = await mockInventory(page, [reserved, review]);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/inventory/reservations');
  await page.getByTestId('stock-project-p2').click();
  await expect(page.getByText(review.reason!)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Find stock' })).toHaveAttribute('href', '/inventory?location=all&q=SPEAKER%202%2FBLK');
  await expect(page.getByRole('button', { name: /Stage 2/ })).toHaveCount(0);
  await page.getByRole('link', { name: 'Reservations', exact: true }).click();
  await page.getByRole('button', { name: 'Staging', exact: true }).click();
  await page.getByRole('link', { name: 'Receiving and staging' }).click();
  await expect(page.getByRole('button', { name: 'Scan', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Project staging' }).click();
  await expect(page.getByRole('button', { name: 'Staging', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(writes).toHaveLength(0);
});

test('pickup changes require confirmation and a rejected stage is never retried or counted as complete', async ({ page }) => {
  const writes = await mockInventory(page, [{ ...reserved, pickupLocation1: 'Van' }], 'manage', true);
  await page.goto('/inventory/reservations?view=staging&selected=p1');
  const stage = page.getByRole('button', { name: 'Stage 2 Studio amp' });
  await stage.click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(writes).toHaveLength(0);
  await stage.click();
  await page.getByTestId('confirm-stage-locker').click();
  await expect(page.getByText(/Check the latest count/).first()).toBeVisible();
  await expect(stage).toBeEnabled();
  await expect(page.getByTestId('project-stock-detail')).toContainText('5 on shelf');
  expect(writes).toHaveLength(1);
});

test('a Projects viewer cannot stage stock and a disconnected user sees no job data', async ({ page }) => {
  await mockInventory(page, [reserved], 'view');
  await page.goto('/inventory/reservations?view=staging&selected=p1');
  await expect(page.getByTestId('project-stock-detail')).toContainText(reserved.itemName);
  await expect(page.getByRole('button', { name: /Stage 2/ })).toHaveCount(0);
  await page.unrouteAll({ behavior: 'wait' });
  await mockInventory(page, [reserved], 'none');
  await page.reload();
  await expect(page.getByText('No reservations', { exact: true })).toBeVisible();
  await expect(page.getByTestId('reservation-directory')).not.toContainText(reserved.projectName);
});

test('room allocations and direct holds share one project until both have cleared', async ({ page }) => {
  const lines = [reserved];
  await mockInventory(page, lines);
  const room = { projectId: reserved.projectId, projectName: reserved.projectName, reserved: 1, pulled: 1 };
  await page.route('**/api/inventory/reservation-overview*', route =>
    route.fulfill({ json: { connected: true, pending: [], folders: [], stockLines: lines, roomStock: [room] } }));
  await page.goto('/inventory/reservations?view=staging&selected=p1');
  const detail = page.getByTestId('project-stock-detail');
  await expect(detail).toContainText('3 reserved');
  await expect(detail.getByRole('link', { name: /Room allocations/ })).toHaveAttribute('href', '/inventory/staging?projectId=p1');
  await detail.getByRole('button', { name: 'Stage 2 Studio amp' }).click();
  await expect(detail.getByRole('button', { name: /Undo staging/ })).toBeVisible();
  await expect(detail).toContainText('1 reserved');
  await page.goto('/inventory/reservations?view=history');
  await expect(page.getByText('No completed staging yet')).toBeVisible();
  room.reserved = 0;
  room.pulled = 2;
  await page.reload();
  await expect(page.getByTestId('stock-project-p1')).toHaveCount(1);
  await page.getByTestId('stock-project-p1').click();
  await expect(detail).toContainText('4 off shelf');
});

test('the Inventory staging screen debits the selected Projects source once across reload and stale taps', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/jobs');
  await page.getByTestId('page-projects').waitFor();
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const one = async (sql: string, args: string[] = []) => (await db.query(sql, args)).rows[0];
  const job = await one("insert into projects.projects(name,client_name) values('Listening room','Demo') returning id");
  const location = await one("insert into inventory.locations(name,type) values ('Main stock','warehouse') returning id");
  try {
    const shelf = await one("insert into inventory.folders(location_id,name) values ($1,'Audio') returning id", [location.id]);
    const sku = 'A-' + job.id;
    const stock = await one(`
      insert into inventory.items(folder_id,name,barcode,quantity,category)
      values ($1,'Studio amplifier',$2,5,'equipment') returning id`, [shelf.id, sku]);
    const { rows: [source, other] } = await db.query(`
      insert into projects.items(project_id,item_name,model_part_sku,location,qty_required,last_updated_status_1,pickup_location_1,in_bin_ready)
      values ($1,'Studio amplifier',$2,'Studio',2,'Inventory','Locker','No'),
             ($1,'Supplier amplifier',$2,'Patio',1,'Ordered','Locker','No') returning id`, [job.id, sku]);
    const physical = async () => (await one('select quantity from inventory.items where id=$1', [stock.id])).quantity;
    const mark = async (id: string) => (await one('select in_bin_ready from projects.items where id=$1', [id])).in_bin_ready;
    await page.goto('/inventory/reservations?projectId=' + job.id);
    const detail = page.getByTestId('project-stock-detail');
    await expect(detail).toContainText('2 reserved');
    await expect(detail).not.toContainText('Supplier amplifier');
    expect(await physical()).toBe(5);
    await detail.getByRole('link', { name: 'View staging' }).click();
    const stage = page.getByRole('button', { name: 'Stage 2 Studio amplifier' });
    await expect(stage).toBeVisible();
    const write = page.waitForRequest(req => req.method() === 'PATCH' && req.url().endsWith('/api/projects/items/' + source.id));
    await stage.click();
    const request = await write;
    await expect(detail).toContainText('All inventory items have been staged.');
    expect(await physical()).toBe(3);
    expect(await mark(source.id)).toBe('Yes');
    expect(await mark(other.id)).toBe('No');
    const retry = await page.request.patch(request.url(), { data: request.postDataJSON() });
    expect(retry.status()).toBe(409);
    expect(await physical()).toBe(3);
    await page.reload();
    await detail.getByRole('button', { name: 'Undo staging Studio amplifier' }).click();
    await expect(stage).toBeVisible();
    expect(await physical()).toBe(5);
    expect(await mark(source.id)).toBe('No');
  } finally {
    await db.query('delete from inventory.project_inventory_deductions where project_id=$1', [job.id]);
    await db.query('delete from projects.projects where id=$1', [job.id]);
    await db.query('delete from inventory.locations where id=$1', [location.id]);
    await db.end();
  }
});
