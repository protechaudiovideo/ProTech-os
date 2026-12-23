import { test, expect } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('a research approver needs a confirmed company owner for test purchases', async ({ page, baseURL }, info) => {
  const tag = info.project.name;
  await page.setViewportSize(tag === 'phone' ? { width: 393, height: 852 } : { width: 1440, height: 900 });
  await login(page, 'admin@e2e.test');
  const headers = { Origin: baseURL! };
  const settings = await page.request.put('/api/proposals/os/engineering/settings', {
    headers,
    data: { enabled: false, auto: false, monthlyLimit: 0 },
  });
  await expect(settings).toBeOK();
  async function post(path: string, data: unknown) {
    const res = await page.request.post(path, { headers, data });
    await expect(res).toBeOK();
    return res.json();
  }
  const customer = await post('/api/crm/customers', { displayName: 'Den equipment ' + tag });
  const { quoteId } = await post('/api/proposals/os/proposals', {
    customerId: customer.id,
    name: 'Den installation',
  });
  const ws = '/api/proposals/workspace';
  const line = {
    id: 'unit',
    quantity: 1,
    name: 'Wall mount',
    category: 'Mount',
    system: 'Video',
    manufacturer: 'Fixture',
    model: 'A12',
    location: 'Den',
    priceCents: 22000,
    costCents: 10000,
    laborHours: 1,
  };
  await post(ws, {
    revision: (await (await page.request.get(ws)).json()).revision,
    command: {
      type: 'quote.save',
      quoteId,
      patch: { lines: [line], scope: 'Install the wall mount in the den.' },
    },
  });
  const review = await page.request.get('/api/proposals/os/engineering/quotes/' + quoteId);
  const base = '/api/engineering/tests';
  const { id } = await post(base, {
    quoteId,
    quoteRevision: (await review.json()).context.quoteRevision,
    title: 'Verify fit',
    critical: false,
    lineIds: ['unit'],
    steps: [{ action: 'Fit the panel', expected: 'Backplate aligns' }],
  });
  const { tasks } = await (await page.request.get(base + '?quoteId=' + quoteId)).json();
  await post(base + '/' + id, {
    revision: tasks[0].revision,
    input: {
      action: 'request',
      lineId: 'unit',
      quantity: 1,
      vendor: 'Example Supply',
      terms: 'Return unopened',
      purpose: 'Check mounting fit',
      totalCents: 6500,
      returnBy: '2099-12-31',
    },
  });

  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const email = 'alternate-purchaser-' + tag + '@example.test';
  const addAdmin = () =>
    db.query(
      "insert into core.users(email,name,role_id) select $1,'Another administrator',id from core.roles where key='admin'",
      [email],
    );
  const clearAdmin = () => db.query('delete from core.users where email=$1', [email]);
  const region = page.getByRole('region', { name: 'Equipment tests' });
  const task = region.locator('details.bench-row').filter({ hasText: 'Verify fit' }).first();
  const approve = task.getByRole('button', { name: 'Approve exact cart' });
  const decline = task.getByRole('button', { name: 'Decline cart' });
  const claim = task.getByRole('button', { name: 'Claim for manual ordering' });
  const open = async (state: string) => {
    await page.goto('/proposals/quotes/' + quoteId + '?tab=engineering');
    await task.locator('summary').first().click();
    await expect(task.getByText('Test order · ' + state, { exact: false })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  };
  try {
    await addAdmin();
    await open('requested');
    await expect(task.getByText(/confirm the active company owner/i)).toBeVisible();
    await expect(approve).toHaveCount(0);
    await expect(decline).toHaveCount(0);
    await clearAdmin();
    await open('requested');
    await approve.click();
    await expect(claim).toBeVisible();
    await addAdmin();
    await open('approved');
    await expect(task.getByText(/confirm the active company owner/i)).toBeVisible();
    await expect(claim).toHaveCount(0);
    await clearAdmin();
    await open('approved');
    await expect(claim).toBeVisible();
    await decline.click();
    await expect(task.getByText(/Test order · declined/)).toBeVisible();
  } finally {
    await clearAdmin();
    await db.end();
  }
});
