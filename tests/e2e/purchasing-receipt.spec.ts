import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

const id = '00000000-0000-4000-8000-000000000001';
const lines = ['OS50W', 'OS60W'].map((partNumber, i) => ({
  id: '00000000-0000-4000-8000-00000000000' + (i + 2),
  itemName: 'Outdoor speaker',
  partNumber,
  quantity: 2,
  unitCostCents: 9000,
  receivedQuantity: 0,
  quoted: true,
}));
const order = {
  id,
  title: 'Patio speakers',
  vendor: 'Snap One',
  vendorFallbacks: [],
  status: 'claimed',
  statusLabel: 'Claimed',
  createdAt: '2026-12-26T16:00:00.000Z',
  updatedAt: '2026-12-27T16:00:00.000Z',
  lines,
  shipments: [],
  mismatches: [],
  emails: [],
  events: [],
  returns: [],
};
const detailPath = '/api/purchasing/orders/' + id;
const reviewPath = '/api/purchasing/review/orders/' + id;

async function openReceipt(page: Page) {
  let current = order;
  const receipts: unknown[] = [];
  const now = Date.now();
  await login(page, 'admin@e2e.test');
  await page.clock.setFixedTime(new Date(now));
  await page.route('**/api/purchasing/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === reviewPath + '/receipt') {
      receipts.push(route.request().postDataJSON());
      if (receipts.length === 1) {
        current = { ...current, title: 'New approval', updatedAt: '2026-12-28T14:00:00.000Z', lines: [lines[1]!] };
        return route.fulfill({ status: 409, json: { error: 'Check the latest order.', code: 'stale' } });
      }
      return route.fulfill({ json: { id } });
    }
    if (path === detailPath) return route.fulfill({ json: current });
    if (path === reviewPath) return route.fulfill({ json: { purchaseOwner: 'owner', uncertain: true, holds: [] } });
    return route.fulfill({ json: { canEdit: true, tracking: 'on' } });
  });
  await page.goto('/purchasing/orders/' + id);
  const open = page.getByRole('button', { name: 'Record vendor receipt' });
  await open.click();
  const dialog = page.getByRole('dialog');
  const submit = dialog.getByRole('button', { name: 'Record receipt', exact: true });
  async function fill() {
    await dialog.getByLabel('Vendor order number').fill('TEST-123');
    await dialog.getByLabel('Shipping method').fill('Ground');
    await dialog.getByLabel('Total charged').fill('365');
    await dialog.getByLabel('Confirmation or supporting reference').fill('Test invoice');
    await dialog.getByRole('checkbox').check();
  }
  async function refetch(changes: Partial<typeof order>) {
    // Simulate returning to the tab after the order query becomes stale.
    current = { ...order, title: 'Refetched order', ...changes };
    await page.clock.setFixedTime(new Date(now + 60_000));
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByText(current.title, { exact: true }).first()).toBeAttached();
  }
  return { receipts, open, dialog, submit, fill, refetch };
}

test('a receipt keeps approved IDs through a reorder, omits IDs on extras and reopens after conflict', async ({ page }) => {
  const { receipts, open, dialog, submit, fill, refetch } = await openReceipt(page);
  await fill();
  const second = dialog.getByRole('group', { name: 'Receipt line 2' });
  await second.getByLabel('Actual model').fill('OS60B');
  await refetch({ lines: [...lines].reverse() });
  await expect(second.getByText('Approved · OS60W')).toBeVisible();
  await expect(second.getByLabel('Actual model')).toHaveValue('OS60B');
  const add = dialog.getByRole('button', { name: 'Add line' });
  await add.click();
  const extra = dialog.getByRole('group', { name: 'Extra item 3' });
  await extra.getByLabel('Item', { exact: true }).fill('Bracket');
  await extra.getByLabel('Quantity').fill('1');
  await extra.getByLabel('Unit price').fill('5');
  await add.click();
  await dialog.getByRole('button', { name: 'Remove last line' }).click();
  await submit.click();
  await expect(dialog.getByRole('alert')).toContainText('order changed');
  await expect(submit).toBeDisabled();
  await expect(page.getByText('New approval', { exact: true }).first()).toBeAttached();
  expect(receipts).toEqual([expect.objectContaining({
    expectedUpdatedAt: order.updatedAt,
    lines: [
      { lineId: lines[0]!.id, name: 'Outdoor speaker', partNumber: 'OS50W', quantity: 2, unitPriceCents: 9000 },
      { lineId: lines[1]!.id, name: 'Outdoor speaker', partNumber: 'OS60B', quantity: 2, unitPriceCents: 9000 },
      { name: 'Bracket', partNumber: null, quantity: 1, unitPriceCents: 500 },
    ],
  })]);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await open.click();
  await expect(dialog.getByRole('group')).toHaveCount(1);
  await expect(dialog.getByLabel('Actual model')).toHaveValue('OS60W');
  await expect(dialog.getByLabel('Vendor order number')).toHaveValue('');
  await fill();
  await submit.click();
  await expect(dialog).toBeHidden();
  expect(receipts[1]).toMatchObject({
    expectedUpdatedAt: '2026-12-28T14:00:00.000Z',
    lines: [{ lineId: lines[1]!.id, partNumber: 'OS60W' }],
  });
});

test('a new order version disables the open receipt before submission', async ({ page }) => {
  const { receipts, dialog, open, submit, fill, refetch } = await openReceipt(page);
  await fill();
  const longModel = 'OS50W'.repeat(36);
  await refetch({ updatedAt: '2026-12-27T16:01:00.000Z', lines: [{ ...lines[0]!, partNumber: longModel }] });
  await expect(dialog.getByRole('alert')).toContainText('order changed');
  await expect(submit).toBeDisabled();
  expect(receipts).toEqual([]);
  await page.keyboard.press('Escape');
  await open.click();
  await expect(dialog.getByLabel('Actual model')).toHaveValue(longModel);
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});
