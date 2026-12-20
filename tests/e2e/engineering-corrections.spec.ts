import { expect, test } from '@playwright/test';
import { login } from './login';

test('compare, apply and restore a mount, attach a bench observation and protect the draft', async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(90000);
  await login(page, 'admin@e2e.test');
  async function post(path: string, data: unknown) {
    const res = await page.request.post(path, { headers: { Origin: baseURL! }, data });
    expect(res.ok(), await res.text()).toBeTruthy();
    return res.json();
  }
  const label = info.project.name + ' ' + Date.now().toString(36);
  const customer = await post('/api/crm/customers', { displayName: 'Park residence ' + label });
  const { quoteId } = await post('/api/proposals/os/proposals', {
    customerId: customer.id,
    name: 'Theater display ' + label,
  });
  let { revision } = await (await page.request.get('/api/proposals/workspace')).json();
  async function run(command: unknown) {
    const result = await post('/api/proposals/workspace', { command, revision });
    revision = result.revision;
    return result.selectedId;
  }
  const lines = [];
  for (const [i, model, description] of [
    [0, 'T75', 'VESA 400 x 300 mm. Weight 45 lb.'],
    [1, 'F20', 'VESA 200 x 200 mm. Rated load 80 lb.'],
    [2, 'F40', 'VESA 400 x 300 mm. Rated load 90 lb.'],
  ] as const) {
    const product = {
      manufacturer: 'Vista ' + label,
      name: i ? 'Fixed TV wall mount' : '75 inch TV',
      category: i ? 'TV mounts' : 'TV',
      model,
      sku: model + '-' + label,
      description,
      laborHours: 1,
      priceCents: [200000, 14900, 19900][i],
      costCents: [120000, 9000, 12000][i],
      taxable: true,
      pricingStatus: 'verified',
    };
    const productId = await run({ type: 'product.save', product });
    if (i !== 2)
      lines.push({ ...product, id: 'line' + i, productId, quantity: 1, system: 'Video', location: 'Theater' });
  }
  await run({ type: 'quote.save', quoteId, patch: { lines, scope: 'Wall mount the TV in the theater.' } });
  await page.goto('/proposals/quotes/' + quoteId + '?tab=engineering');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const panel = page.getByRole('region', { name: 'Draft corrections' });
  const dialog = page.getByRole('dialog');
  await button('Check design').click();
  await expect(button('Check again')).toBeVisible();
  await panel.getByRole('button', { name: 'Review correction' }).click();
  await expect(dialog).toContainText('F40');
  await expect(dialog).toContainText('400 × 300');
  await expect(button('Apply to draft')).toBeDisabled();
  await dialog.getByRole('checkbox').check();
  await button('Apply to draft').click();
  await expect(button('Undo correction')).toBeVisible();
  await button('Undo correction').click();
  await dialog.getByRole('checkbox').check();
  await button('Restore draft').click();
  await expect(button('Undo correction')).toHaveCount(0);
  await expect(page.getByText('Incompatible', { exact: true }).first()).toBeVisible();
  await button('Record test').first().click();
  await dialog.getByLabel('Outcome').selectOption('failed');
  await dialog.getByLabel('Test evidence').fill('F20 plate holes did not align on the bench.');
  await button('Save test').click();
  await expect(page.getByText('Manual test · Failed', { exact: true })).toBeVisible();
  await button('Record presentation').click();
  await button('Confirm presentation').click();
  await expect(panel.getByText('Protected', { exact: true })).toBeVisible();
  await page.reload();
  await expect(panel.getByText('Protected', { exact: true })).toBeVisible();
  await expect(panel).toContainText('Change and test history (4)');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
});
