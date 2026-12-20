import { test, expect } from '@playwright/test';
import { login } from './login';

test('an owner prepares a supplier question without sending and completes one critical bench test', async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(60000);
  await login(page, 'admin@e2e.test');
  const headers = { Origin: baseURL! };
  const settings = await page.request.put('/api/proposals/os/engineering/settings', {
    headers,
    data: { enabled: false, auto: false, monthlyLimit: 0 },
  });
  expect(settings.ok(), await settings.text()).toBeTruthy();
  async function post(path: string, data: unknown) {
    const res = await page.request.post(path, { headers, data });
    expect(res.ok(), await res.text()).toBeTruthy();
    return res.json();
  }
  const label = info.project.name + ' ' + Date.now().toString(36);
  const customer = await post('/api/crm/customers', { displayName: 'Equipment check ' + label });
  const { quoteId } = await post('/api/proposals/os/proposals', {
    customerId: customer.id,
    name: 'Signal path ' + label,
  });
  const ws = '/api/proposals/workspace';
  const product = {
    name: 'Episode Lynk',
    category: 'Audio',
    model: 'EA-300-LYNK',
    manufacturer: 'Episode',
    sku: 'EA-300-' + label,
    priceCents: 15000,
    costCents: 9900,
    laborHours: 1,
    taxable: true,
    pricingStatus: 'verified',
  };
  const { selectedId, revision } = await post(ws, {
    revision: (await (await page.request.get(ws)).json()).revision,
    command: { type: 'product.save', product },
  });
  await post(ws, {
    revision,
    command: {
      type: 'quote.save',
      quoteId,
      patch: {
        scope: 'Play Control4 whole house audio wirelessly in the Den.',
        lines: [{ ...product, id: 'source', productId: selectedId, quantity: 1, location: 'Den', system: 'Audio' }],
      },
    },
  });
  await page.goto('/proposals/quotes/' + quoteId + '?tab=engineering');
  await page.getByRole('button', { name: 'Check design' }).click();
  const region = page.getByRole('region', { name: 'Equipment tests' });
  const task = region.locator('details.bench-row').filter({ hasText: 'Audio transport' }).first();
  await expect(task).toContainText('Presentation on hold');
  await page.getByRole('button', { name: 'Ask supplier' }).first().click();
  const dlg = page.getByRole('dialog');
  await expect(dlg).toContainText('Episode EA-300-LYNK');
  await expect(dlg).toContainText('distinguish this from local phone streaming');
  await expect(dlg).not.toContainText(customer.displayName);
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
  await task.locator('summary').first().click();
  await task.getByText('Record test', { exact: true }).click();
  await task.getByLabel('Conditions, firmware and setup').fill('Synthetic bench fixture, isolated network');
  await task.getByLabel('Observed at step 1').fill('Fixture produced the selected remote source.');
  await task.getByRole('combobox', { name: 'Result', exact: true }).selectOption('passed');
  await task.getByRole('button', { name: 'Save evidence' }).click();
  await expect(task.locator('summary').first()).toContainText('Passed');
  await page.reload();
  await expect(task.locator('summary').first()).toContainText('Passed');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test('a technician recovers an unsent question only on that job', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  const { items } = await (await page.request.get('/api/crm/projects?q=Theater&status=all')).json();
  const job = items.find((j: { name: string }) => j.name === 'Theater');
  const calls: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/engineering/field/') && r.method() === 'POST') calls.push(r.url());
  });
  await page.goto('/projects/' + job.id);
  const ask = page.getByRole('button', { name: 'Ask Engineering' });
  await ask.click();
  const input = page.getByPlaceholder('What are you trying to connect or fix?');
  await input.fill('Can we check the line-level signal here?');
  await page.keyboard.press('Escape');
  await page.reload();
  await ask.click();
  await expect(input).toHaveValue('Can we check the line-level signal here?');
  expect(calls).toHaveLength(0);
});
