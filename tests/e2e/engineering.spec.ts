import { test, expect } from '@playwright/test';
import { login } from './login';

test('an editor checks a saved proposal, records a constraint and finds the review again', async ({ page, baseURL }, info) => {
  test.setTimeout(90000);
  await login(page, 'pm@e2e.test');
  async function post(path: string, data: unknown) {
    const response = await page.request.post(path, { headers: { Origin: baseURL! }, data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  }
  const customer = await post('/api/crm/customers', { displayName: 'Engineering fixture ' + info.project.name });
  const name = 'Audio test ' + info.project.name;
  const { quoteId } = await post('/api/proposals/os/proposals', { customerId: customer.id, name });
  const { revision } = await (await page.request.get('/api/proposals/workspace')).json();
  const lines = [
    { id: 'source', name: 'Episode Link', manufacturer: 'Episode', model: 'LINK', quantity: 1, location: 'Loft', system: 'Audio' },
    { id: 'tv', name: '75 inch TV', manufacturer: 'Sony', model: 'XR75', quantity: 1, location: 'Den', system: 'Video' },
  ];
  await post('/api/proposals/workspace', {
    revision,
    command: {
      type: 'quote.save',
      quoteId,
      patch: {
        scope: 'Synchronize the loft with downstairs Control4. Mount the TV in the den.',
        lines,
      },
    },
  });
  await page.goto('/proposals/quotes/' + quoteId + '?tab=overview');
  const sections = page.getByTestId('proposal-section-picker');
  await expect(sections).toHaveAccessibleName(/Overview/);
  await sections.press('Enter');
  await expect(page.getByRole('menuitemradio', { checked: true, name: 'Overview' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sections).toBeFocused();
  await sections.click();
  await page.getByRole('menuitemradio', { name: 'Engineering' }).click();
  await expect(sections).toHaveAccessibleName(/Engineering/);
  await expect(page).toHaveURL(/tab=engineering/);
  const panel = page.getByTestId('engineering-review');
  await expect(panel).toContainText('Audio transport');
  await expect(panel).toContainText('Pair each TV with its mount');
  await expect(panel.getByText('Research online', { exact: true })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Edit intent' }).click();
  await page.getByRole('textbox', { name: 'Design intent' }).fill('The loft has no existing audio wiring.');
  await page.getByRole('button', { name: 'Save and check' }).click();
  await expect(panel.getByRole('button', { name: 'Check again' })).toBeVisible();
  await panel.getByLabel('Filter findings by room').selectOption('Den');
  await expect(panel.getByText('Audio transport', { exact: true })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Answer', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Your answer' }).fill('Check the customer supplied mount.');
  await page.getByRole('button', { name: 'Save and check' }).click();
  await expect(panel).toContainText('Saved answer');
  await panel.getByRole('link', { name: 'All reviews' }).click();
  const reviews = page.getByTestId('engineering-reviews');
  await expect(reviews.getByText('Research settings')).toHaveCount(0);
  await reviews.getByText(name, { exact: true }).click();
  await expect(panel).toContainText('The loft has no existing audio wiring.');
  await expect(panel).toContainText('Check the customer supplied mount.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
});

test('an admin can set and pause an isolated online pilot without exposing its key', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/proposals/engineering');
  const settings = page.locator('details.eng-settings');
  await settings.locator('summary').click();
  await settings.locator('input[name=apiKey]').fill('sk-synthetic-e2e-placeholder');
  await settings.locator('input[name=monthlyLimit]').fill('3');
  await settings.getByText('Enable online research').click();
  await settings.getByRole('button', { name: 'Save settings' }).click();
  await expect(settings.locator('summary')).toContainText('On · 0 of 3');
  await page.reload();
  await settings.locator('summary').click();
  await expect(settings.locator('input[name=apiKey]')).toHaveValue('');
  await settings.getByText('Enable online research').click();
  await settings.getByRole('button', { name: 'Save settings' }).click();
  await expect(settings.locator('summary')).toContainText('Off · 0 of 3');
});

test('an admin checks shared connections without enabling research', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.route('**/api/proposals/os/engineering/reviews', async (route) =>
    route.fulfill({
      json: {
        reviews: [],
        settings: {
          keyConfigured: true,
          keySource: 'sales',
          notionSource: 'proposals',
          enabled: false,
          auto: false,
          used: 0,
          monthlyLimit: 0,
        },
      },
    }),
  );
  await page.route('**/api/proposals/os/engineering/connections/check', async (route) =>
    route.fulfill({ json: { openai: 'available', preferences: true, technical: true, notionWarning: false } }),
  );
  await page.goto('/proposals/engineering');
  const settings = page.locator('details.eng-settings');
  await settings.locator('summary').click();
  await expect(settings).toContainText('OpenAI · Sales drafts');
  await expect(settings).toContainText('Notion · Product preferences');
  await expect(settings.locator('input[name=apiKey]')).toHaveCount(0);
  await settings.getByRole('button', { name: 'Check connections' }).click();
  await expect(settings).toContainText('Notion returned approved product preferences and engineering rules.');
  await expect(settings).toContainText('OpenAI confirmed access');
  await expect(settings.locator('summary')).toContainText('Off · 0 of 0');
  await settings.getByText('Use a separate Engineering key').click();
  await expect(settings.locator('input[name=apiKey]')).toHaveValue('');
  await settings.getByText('Keep the Sales key').click();
  await expect(settings.locator('input[name=apiKey]')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
});

test('the web test needs confirmation and runs separately from proposal research', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const settings = {
    keyConfigured: true,
    keySource: 'sales',
    enabled: false,
    monthlyLimit: 0,
    used: 0,
    auto: false,
    notionSource: 'proposals',
  };
  let calls = 0;
  const sample = {
    status: 'cited',
    startedAt: new Date().toISOString(),
    searches: 1,
    sources: 2,
    inputCount: 330,
    outputCount: 99,
    citations: [
      {
        url: 'https://example.com/guide',
        excerpt: 'EA-300-LYNK sample excerpt',
        detail: 'Check casting',
        nextStep: 'Test the source.',
      },
    ],
  };
  await page.route('**/api/proposals/os/engineering/reviews', (r) =>
    r.fulfill({ json: { reviews: [], settings, sample: calls ? sample : null } }),
  );
  await page.route('**/api/proposals/os/engineering/connections/sample', (r) => {
    expect(r.request().postDataJSON()).toEqual({ confirm: 'paid-web-test' });
    calls++;
    return r.fulfill({ json: sample });
  });
  await page.goto('/proposals/engineering');
  const panel = page.locator('details.eng-settings');
  await panel.locator('summary').click();
  await panel.getByText('Review paid test').click();
  await panel.getByText('Cancel', { exact: true }).click();
  expect(calls).toBe(0);
  await panel.getByText('Review paid test').click();
  await panel.getByText('Run one paid test').click();
  await expect(panel).toContainText('Web search returned cited findings');
  await panel.getByText('Test details').click();
  await expect(panel).toContainText('EA-300-LYNK sample excerpt');
  await expect(panel.locator('summary').first()).toContainText('Off · 0 of 0');
  await page.reload();
  await panel.locator('summary').first().click();
  await expect(panel.getByText('Review paid test')).toHaveCount(0);
  await expect(panel).toContainText('Web search returned cited findings');
  expect(calls).toBe(1);
});

test('a failed research test requires a separate approval to retry', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const settings = {
    keyConfigured: true,
    keySource: 'sales',
    enabled: false,
    monthlyLimit: 0,
    used: 0,
    auto: false,
    notionSource: 'proposals',
  };
  let calls = 0;
  const sample = {
    status: 'failed',
    startedAt: new Date().toISOString(),
    searches: 4,
    sources: 42,
    inputCount: 38242,
    outputCount: 2251,
    citations: [],
    retryOf: '31dfb2ff-105f-4a23-a657-614347ca466f',
  };
  await page.route('**/api/proposals/os/engineering/reviews', (r) => r.fulfill({ json: { reviews: [], settings, sample } }));
  await page.route('**/api/proposals/os/engineering/connections/sample', (r) => {
    expect(r.request().postDataJSON()).toEqual({ confirm: 'paid-web-test', retryOf: sample.retryOf });
    calls++;
    return r.fulfill({ json: { ...sample, retryOf: undefined, status: 'uncited' } });
  });
  await page.goto('/proposals/engineering');
  const panel = page.locator('details.eng-settings');
  await panel.locator('summary').first().click();
  await panel.getByText('Review paid retest').click();
  expect(calls).toBe(0);
  await panel.getByText('Run one paid test').click();
  await expect(panel).toContainText('Search completed without usable exact-model evidence');
  await expect(panel.getByText('Review paid retest')).toHaveCount(0);
  await expect(panel.locator('summary').first()).toContainText('Off · 0 of 0');
  expect(calls).toBe(1);
});
