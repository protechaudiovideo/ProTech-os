import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

const clients = ['Maple', 'Oak', 'Juniper', 'Aspen', 'Pine', 'Willow', 'Spruce', 'Walnut', 'Birch', 'Cedar', 'Elm'];
const expense = {
  id: 'roll', projectId: null, source: 'manual', itemName: 'Velcro roll', status: 'open', quantity: 3,
  vendor: 'Home Depot', unitCostCents: 1250, isSundry: true, priceHidden: false,
};

async function openQueue(page: Page, count: number, withExpenses: boolean) {
  // Keep the extra clients local to this page, including a second project for the first client.
  const jobs = [...clients.slice(0, count), ...(count ? [clients[0]!] : [])].map((name, index) => ({
    customerId: name, customerName: name + ' Residence', projectId: 'list-' + index,
    name: 'Audio', jobName: 'Audio', accepted: true, depositCleared: true,
    timing: { state: 'later', label: 'Order later' }, gates: [], blocked: [], fromInventory: [],
    requests: [{ ...expense, id: 'wire-' + index, projectId: 'list-' + index, itemName: 'Wire ties' }],
  }));
  await page.route('**/api/purchasing/to-order', route => route.fulfill({ json: { jobs, other: withExpenses ? [expense] : [] } }));
  await login(page, 'pm@e2e.test');
  await page.goto('/purchasing');
  await expect(page.getByTestId('text-page-title')).toHaveText('To order');
}

test('Business expenses stays available across pages of ten clients and respects the search', async ({ page, isMobile }) => {
  await openQueue(page, 11, true);
  const expenses = page.getByRole('button', { name: 'Business expenses', exact: true });
  const rows = page.getByRole('button', { name: / Residence$/ });
  const search = page.getByRole('searchbox', { name: 'Search clients' });
  const back = page.getByRole('button', { name: 'Go back' });
  await expect(back).toHaveCount(0);
  await expect(search).toHaveCount(1);
  await expect(rows).toHaveCount(10);
  await expect(rows.last()).toHaveText('Cedar Residence');
  await expect(expenses).toBeInViewport();
  if (isMobile) expect((await expenses.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expenses.click();
  await expect(page.getByTestId('card-business-expenses')).toContainText('3 × Velcro roll');
  await expect(page.getByTestId('button-prepare-business')).toBeVisible();
  await expect(search).toHaveCount(0);
  await expect(back).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'All clients', exact: true })).toHaveCount(0);
  await back.click();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveText('Elm Residence');
  await expenses.click();
  await expect(page.getByTestId('card-business-expenses')).toContainText('3 × Velcro roll');
  await back.click();
  await expect(rows).toHaveText('Elm Residence');
  await search.fill('maple');
  await expect(rows).toHaveText('Maple Residence');
  await expect(expenses).toHaveCount(0);
  await rows.click();
  await expect(page.getByTestId('card-job-list-0')).toBeVisible();
  await expect(page.getByTestId('card-job-list-11')).toBeVisible();
  await back.click();
  await search.fill('  EXPENSES ');
  await expect(rows).toHaveCount(0);
  await expect(page.getByText('No matching clients.')).toHaveCount(0);
  await expenses.click();
  await expect(page.getByTestId('card-business-expenses')).toBeVisible();
  await back.click();
  await expect(search).toHaveValue('  EXPENSES ');
  await search.fill('no match');
  await expect(page.getByText('No matching clients.')).toBeVisible();
  await expect(expenses).toHaveCount(0);
  await search.clear();
  await expect(rows).toHaveCount(10);
  await expect(expenses).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test('ten clients and an expense fit on a single page', async ({ page }) => {
  await openQueue(page, 10, true);
  await expect(page.getByRole('button', { name: / Residence$/ })).toHaveCount(10);
  await expect(page.getByRole('button', { name: 'Business expenses' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toHaveCount(0);
});

test('expenses can be the only outstanding requests', async ({ page }) => {
  await openQueue(page, 0, true);
  await page.getByRole('button', { name: 'Business expenses' }).click();
  await expect(page.getByTestId('card-business-expenses')).toContainText('3 × Velcro roll');
});

test('the expense shortcut is absent without unassigned requests', async ({ page }) => {
  await openQueue(page, 11, false);
  await expect(page.getByRole('button', { name: / Residence$/ })).toHaveCount(10);
  await expect(page.getByRole('button', { name: 'Business expenses' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Business expenses' })).toHaveCount(0);
});
