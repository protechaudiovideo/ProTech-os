import { expect, test } from '@playwright/test';
import { routerDefaults, type RouterRun, type RouterStatus } from '../../shared/openrouter';
import { login } from './login';

test('OpenRouter setup, budget, paid test comparison and recent activity', async ({ page }) => {
  const status: RouterStatus = {
    settings: structuredClone(routerDefaults), connected: false, remainingCents: null, creditsCents: null,
    spentMicros: 0, reservedMicros: 0, taskSpentMicros: { products: 0, tests: 0 }, history: [],
  };
  const checkWidth = async () => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  };
  // Stand in for OpenRouter, including all paid requests.
  await page.route('**/api/admin/openrouter**', async route => {
    const req = route.request();
    if (req.method() === 'PUT') {
      status.settings = req.postDataJSON().settings;
      status.connected = true;
    }
    if (req.url().endsWith('/test')) {
      const runs = req.postDataJSON().models.map((model: string, index: number): RouterRun => ({
        id: 'sample-' + index, model, task: 'tests', query: 'Test product', status: 'completed', costMicros: 1800,
        startedAt: new Date().toISOString(), result: { manufacturer: 'Example', name: 'Sample camera', sku: 'EX-CAM', sources: [], description: 'Sample description', priceCents: null }, error: null,
      }));
      status.history = runs;
      return route.fulfill({json:{runs}});
    }
    if (req.url().endsWith('/research')) {
      const run: RouterRun = {
        ...status.history[0], task: 'products', id: 'product', query: req.postDataJSON().query,
        result: { manufacturer: 'Example', name: 'Sample camera', sku: 'EX-CAM', description: 'Weatherproof camera',
          priceCents: 10900, sources: ['https://example.com/' + 'a'.repeat(120)] },
      };
      status.history.unshift(run);
      return route.fulfill({json:{run}});
    }
    if (req.method() === 'DELETE') {
      status.connected = false;
      status.settings.enabled = false;
    }
    return route.fulfill({json:status});
  });
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/integrations');
  const entry = page.getByTestId('service-openrouter');
  await expect(entry).toContainText('Setup needed');
  await expect(page.getByTestId('service-plaud')).toBeVisible();
  await entry.click();
  const card = page.getByTestId('card-openrouter');
  await expect(card.getByRole('button', {name: 'Connect OpenRouter'})).toBeVisible();
  await checkWidth();
  await card.getByText('Enter an API key instead').click();
  const key = card.getByLabel('OpenRouter API key');
  await expect(key).toHaveAttribute('type','password');
  await key.fill('sk-or-test-only-fake-secret-no-network');
  await card.getByRole('switch', {name: 'Enable OpenRouter'}).click();
  const limit = card.locator('#openrouter-limit');
  await limit.fill('12.50');
  await card.getByRole('button',{name: 'Save settings'}).click();
  await expect(card.getByText('Enabled',{exact:true})).toBeVisible();
  expect(status.settings.monthlyLimitCents).toBe(1250);
  expect(status.settings.zdr).toBe(true);
  await expect(key).toHaveValue('');
  await limit.fill('2.50');
  await card.getByRole('button',{name:'Cancel',exact:true}).click();
  await expect(limit).toHaveValue('12.5');
  await card.locator('#router-comparison').click();
  await page.getByRole('option', { name: 'Gemini 3.5 Flash Lite' }).click();
  await card.getByRole('button', {name:'Compare', exact:true}).click();
  await expect(card.getByText('Sample description').first()).toBeVisible();
  expect(status.history.map(run => run.model)).toEqual(['google/gemini-3.1-flash-lite', 'google/gemini-3.5-flash-lite']);
  await checkWidth();
  const product = card.getByLabel('Product name or model number');
  await product.fill('EX-CAM');
  await card.getByRole('button', {name:'Look up', exact:true}).click();
  await expect(card.getByText('Reference price $109.00').first()).toBeVisible();
  expect(status.history[0].query).toBe('EX-CAM');
  await checkWidth();
  await card.getByRole('switch', {name: 'Enable OpenRouter'}).click();
  await card.getByRole('button', {name: 'Save settings'}).click();
  await expect(card.getByText('Paused', {exact: true})).toBeVisible();
  await expect(product).toBeHidden();
  await card.getByRole('button', {name:'Disconnect',exact:true}).click();
  await card.getByRole('button', {name:'Disconnect OpenRouter'}).click();
  await expect(card.getByRole('button',{name:'Connect OpenRouter'})).toBeVisible();
});
