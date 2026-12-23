import { expect, test } from '@playwright/test';
import { login } from './login';
import { reviewEstimate } from './estimate-review';

test('project fees stay separate from catalog equipment in editor and client summary', async ({ page, browser, baseURL }, info) => {
  test.setTimeout(90_000);
  await login(page, 'admin@e2e.test');
  const run = info.project.name + '-' + Date.now().toString(36);
  const created = await page.request.post('/api/crm/customers', {
    data: {
      displayName: 'Home network ' + run,
      email: 'fees-' + run + '@example.test',
      property: {
        address1: '5 Pine Rd',
        city: 'Media',
        state: 'PA',
        postalCode: '19063',
      },
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const customer = await created.json();
  const customerId = customer.id ?? customer.customer?.id;
  const response = await page.request.post('/api/proposals/os/proposals', {
    data: {
      customerId,
      name: 'Home network and surveillance',
      crew: 'with_alman',
      paymentTermsKey: 'standard',
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  const { quoteId } = await response.json();
  const revision = (await (await page.request.get('/api/proposals/workspace')).json()).revision;
  const lines = [
    {
      id: 'ln_camera',
      sku: 'UVC-G6-Turret-W',
      productId: null,
      name: 'UniFi G6 Turret Camera',
      manufacturer: 'Ubiquiti',
      model: 'UVC-G6-Turret-W',
      quantity: 3,
      location: 'Exterior',
      system: 'Surveillance',
      category: 'Cameras',
      priceCents: 25_200,
      costCents: 18_000,
      laborHours: 1,
      phase: '',
      taxable: true,
      kind: 'equipment',
      description: '',
      optional: false,
      selected: true,
      optionGroup: '',
      laborType: '',
      laborRateCents: null,
      laborCostCents: null,
      imageUrl: '',
      ruleKey: '',
      msrpCents: null,
    },
  ];
  const saved = await page.request.post('/api/proposals/workspace', {
    data: {
      revision,
      command: { type: 'quote.save', quoteId, patch: { lines } },
    },
  });
  expect(saved.status(), await saved.text()).toBe(200);
  const applied = await page.request.post('/api/proposals/os/quotes/' + quoteId + '/apply-rules', { data: {} });
  expect(applied.status(), await applied.text()).toBe(200);
  await page.goto('/proposals/quotes/' + quoteId + '?tab=quoting');
  await expect(page.locator('.qe-aside')).toBeVisible();
  const fees = page.getByRole('region', { name: 'Project fees' });
  await expect(fees).toContainText('Project Management & Coordination (4%)');
  await expect(fees).toContainText('Project Mobilization, Logistics & Closeout (13%)');
  await expect(fees).toContainText('$65.64');
  await expect(fees).toContainText('$115.05');
  await expect(page.locator('.qe-aside')).toContainText('$756.00');
  await expect(page.locator('.qe-aside')).toContainText('$1,821.69');
  await expect(page.locator('input[value="Project Mobilization, Logistics & Closeout"]')).toHaveCount(0);
  const quantity = page.getByLabel('Quantity for UniFi G6 Turret Camera');
  await quantity.fill('4');
  await quantity.blur();
  await page.getByRole('button', { name: 'Save', exact: true }).first().click();
  await expect(fees).toContainText('$87.52');
  await expect(fees).toContainText('$153.40');
  await expect(page.locator('.qe-aside')).toContainText('$2,428.92');
  await page.goto('/proposals/quotes/' + quoteId + '/preview');
  await expect(page.locator('.pdoc-totals')).toBeAttached();
  await expect(page.locator('.pdoc-totals')).toContainText('Project Management & Coordination (4%)');
  await expect(page.locator('.pdoc-totals')).toContainText('Project Mobilization, Logistics & Closeout (13%)');
  await expect(page.locator('.pdoc-totals')).toContainText('$2,428.92');
  await page.goto('/proposals/quotes/' + quoteId + '?tab=review');
  await reviewEstimate(page, browser, baseURL, quoteId, 'network capacity and checked quantities, fees and labor for all four fixture cameras.');
  const link = await page.request.post('/api/client-portal/proposals/' + quoteId + '/link', { data: {} });
  expect(link.ok(), await link.text()).toBe(true);
  await page.goto(new URL((await link.json()).url).pathname);
  const total = page.getByTestId('text-total');
  await expect(total).toBeAttached();
  await expect(total).toHaveText('$2,428.92');
  // The $2,188 base is itemized into equipment and installation, separate from both fees.
  const summary = page.getByTestId('card-investment');
  await expect(summary.getByRole('row', { name: /^Equipment/ })).toContainText('$1,008.00');
  await expect(summary.getByRole('row', { name: /^Installation & labor/ })).toContainText('$1,180.00');
  await expect(summary.getByRole('row', { name: /Project Management/ })).toContainText('$87.52');
  await expect(summary.getByRole('row', { name: /Project Mobilization/ })).toContainText('$153.40');
  await expect(page.getByTestId('card-included')).not.toContainText('Project Mobilization');
  await expect(page.getByText('Project Mobilization, Logistics & Closeout (13%)')).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBeLessThanOrEqual(1);
});
