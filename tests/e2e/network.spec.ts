import { expect, test } from '@playwright/test';
import { login } from './login';

test('Network Planner opens from Engineering, a saved proposal, and its Rack Builder job', async ({ page }, info) => {
  test.setTimeout(120_000);
  await login(page, 'pm@e2e.test');
  const shot = async (name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    if (process.env.NET_CAPTURE) {
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      await page.screenshot({
        path: process.env.NET_CAPTURE + '-' + info.project.name + '-' + name + '.png',
        animations: 'disabled',
      });
    }
  };
  async function post(path: string, data: unknown) {
    const res = await page.request.post(path, { data });
    expect(res.ok(), await res.text()).toBeTruthy();
    return res.json();
  }
  const { id: customerId } = await post('/api/crm/customers', {
    displayName: 'Brookside House',
    email: 'brookside-' + Date.now() + '@example.test',
    property: { address1: '5 Pine Rd', city: 'Media', state: 'PA', postalCode: '19063' },
  });
  const { quoteId } = await post('/api/proposals/os/proposals', { customerId, name: 'Home network and surveillance' });
  const { revision } = await (await page.request.get('/api/proposals/workspace')).json();
  const lines = [
    {
      id: 'switch',
      name: 'UniFi Pro Max 24 PoE',
      sku: 'USW-Pro-Max-24-PoE',
      manufacturer: 'Ubiquiti',
      model: 'USW-Pro-Max-24-PoE',
      quantity: 1,
      priceCents: 79900,
      costCents: 60000,
      laborHours: 1,
      location: 'Rack',
      system: 'Network',
    },
    {
      id: 'camera',
      name: 'UniFi G6 Turret Camera',
      sku: 'UVC-G6-Turret-W',
      manufacturer: 'Ubiquiti',
      model: 'UVC-G6-Turret-W',
      quantity: 2,
      priceCents: 25200,
      costCents: 18000,
      laborHours: 1,
      location: 'Exterior',
      system: 'Surveillance',
    },
  ];
  await post('/api/proposals/workspace', { revision, command: { type: 'quote.save', quoteId, patch: { lines } } });
  await page.goto('/proposals/engineering');
  await expect(page.getByTestId('engineering-reviews')).toBeVisible();
  await shot('engineering');
  const open = async () => {
    await page.getByTestId('network-launch').click();
    await expect(page.getByRole('dialog', { name: 'Network Planner' })).toBeVisible();
    await expect(page.locator('.np')).toBeVisible();
  };
  const close = () => page.getByRole('button', { name: 'Close', exact: true }).last().click();
  await open();
  await page.getByRole('button', { name: 'Try a Flex with two cameras' }).click();
  await expect(page.locator('.np-head')).toContainText('Within limits');
  await page.getByLabel('Parent port').selectOption('1');
  await expect(page.locator('.np-head')).toContainText('Blocked');
  await expect(page.locator('.np-checks')).toContainText('20 W');
  await page.getByLabel('Parent port').selectOption('17');
  await expect(page.locator('.np-head')).toContainText('Within limits');
  await page.locator('.np-content').evaluate(el => el.scrollTo(0,0));
  await shot('example');
  await page.getByRole('button',{name:'Power',exact:true}).click();
  await page.getByLabel('Load source').selectOption('measured');
  await page.getByLabel('Total measured watts').fill('300');
  await expect(page.locator('.np-power-result strong')).toHaveText('7 min');
  await page.locator('.np-content').evaluate(el => el.scrollTo(0,0));
  await shot('power');
  await page.getByRole('button',{name:'Design',exact:true}).click();
  const preview = page.locator('.np-retention');
  await expect(preview).toContainText('3.94 TB');
  await preview.getByLabel('Recording time').selectOption('100');
  await expect(preview).toContainText('15.76 TB');
  await expect(page.locator('.np-head')).toContainText('Within limits');
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.locator('.np-options')).toContainText('Flex 2.5G');
  await expect(page.locator('.np-feeds').first()).toContainText('46 W');
  await shot('compare');
  await close();
  await page.goto('/proposals/quotes/' + quoteId + '?tab=overview');
  await page.getByTestId('proposal-section-picker').click();
  await page.getByRole('menuitemradio', { name: 'Engineering' }).click();
  await expect(page.getByTestId('engineering-review')).toContainText('All reviews');
  await shot('quote');
  await open();
  await expect(page.locator('.np-map')).toContainText('UniFi G6 Turret Camera #2');
  await shot('planner');
  await page.locator('.np-node').filter({ hasText: 'Camera #2' }).click();
  await page.getByLabel('Parent port').selectOption('5');
  await page.getByLabel('Lock assignment').check();
  await expect(page.getByLabel('Parent port')).toBeDisabled();
  await page.getByLabel('Lock assignment').uncheck();
  await page.getByLabel('Power source').selectOption('U-PoE+');
  await expect(page.getByRole('button', { name: 'Apply to draft' })).toBeDisabled();
  await page.getByLabel('Power source').selectOption('');
  await page.getByRole('button', { name: 'Apply to draft' }).click();
  await expect(page.locator('.np-note')).toContainText('Wiring saved');
  await close();
  await open();
  await page.getByRole('button', { name: 'Port list' }).click();
  await expect(page.locator('.np-group button').filter({ hasText: 'Camera #2' })).toContainText('Port 5');
  await shot('ports');
  await close();
  await page.goto('/proposals/quotes/' + quoteId + '?tab=protech');
  await page.getByTestId('button-design-racks').click();
  await expect(page.getByTestId('button-job-new-rack')).toBeVisible();
  await shot('rack');
  await open();
  await expect(page.locator('.np-head')).toContainText('No approved map');
  await expect(page.getByRole('button', { name: 'Apply to draft' })).toHaveCount(0);
});
