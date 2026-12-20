import { test, expect } from '@playwright/test';
import { login } from './login';

const settings = {
  enabled: true,
  auto: true,
  keyConfigured: true,
  keySource: 'sales',
  notionSource: 'proposals',
  monthlyLimit: 50,
  used: 50,
};
const usage = {
  estimatedUsd: 12.356,
  sampleCount: 2,
  sampleUsd: 0.768,
  incomplete: 1,
  searches: 124,
  reused: 52,
  inputTokens: 70000,
  cachedTokens: 10000,
  outputTokens: 8500,
  recent: [
    {
      date: new Date().toISOString(),
      title: 'Q-103',
      outcome: 'failed',
      estimatedUsd: null,
      searches: 0,
      incomplete: true,
      reused: 0,
    },
    {
      date: new Date().toISOString(),
      title: 'Q-102',
      outcome: 'completed',
      estimatedUsd: 0.232,
      searches: 2,
      incomplete: false,
      reused: 3,
    },
    {
      date: new Date().toISOString(),
      title: 'Q-101',
      outcome: 'reused',
      estimatedUsd: 0,
      searches: 0,
      incomplete: false,
      reused: 4,
    },
  ],
};

test('owner reviews usage and grants or declines exactly one extra design review', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const pending = [
    { id: 'request-1', title: 'Q-104 · Study', requestedAt: new Date().toISOString() },
    { id: 'request-2', title: 'Q-105 · Theater', requestedAt: new Date().toISOString() },
  ];
  const decisions: string[] = [];
  let extraUsed = 0;
  await page.route('**/api/proposals/os/engineering/reviews', (r) =>
    r.fulfill({
      json: { reviews: [], settings, usage, allowance: { owner: true, extraUsed, pending } },
    }),
  );
  await page.route('**/api/proposals/os/engineering/allowance/*', (r) => {
    expect(r.request().method()).toBe('POST');
    const id = r.request().url().split('/').at(-1);
    const { decision } = r.request().postDataJSON();
    decisions.push(id + '/' + decision);
    const entry = pending.findIndex((p) => p.id === id);
    expect(entry).toBeGreaterThanOrEqual(0);
    pending.splice(entry, 1);
    if (decision === 'approve-once') extraUsed++;
    return r.fulfill({ json: { ok: true } });
  });
  await page.goto('/proposals/engineering');
  const activity = page.getByRole('region', { name: 'OpenAI research usage' });
  await expect(activity).toContainText('50 of 50');
  await expect(activity).toContainText('$12.36');
  await expect(activity).toContainText('$0.77 for 2 web tests');
  await expect(activity).toContainText('incomplete for 1 run');
  await activity.getByText('Cost details and recent activity').click();
  await expect(activity.getByRole('listitem').filter({ hasText: 'Q-103' })).toContainText('Unavailable');
  await expect(activity.getByRole('listitem').filter({ hasText: 'Q-102' })).toContainText('$0.23');
  await expect(activity.getByRole('listitem').filter({ hasText: 'Q-101' })).toContainText('$0.00');
  const requests = page.getByRole('region', { name: 'Extra review requests' });
  await requests.getByText('Review request').first().click();
  const dialog = page.getByRole('dialog', { name: 'Allow one extra review?' });
  await expect(dialog).toContainText('Q-104 · Study');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(decisions).toEqual([]);
  await requests.getByText('Review request').first().click();
  await dialog.getByRole('button', { name: 'Approve one run' }).click();
  await expect(requests).toContainText('1 awaiting approval');
  await expect(activity).toContainText('1 extra review');
  await requests.getByText('Review request').click();
  await dialog.getByRole('button', { name: 'Decline' }).click();
  await expect(requests).toHaveCount(0);
  expect(decisions).toEqual(['request-1/approve-once', 'request-2/decline']);
  await expect(activity).toContainText('50 of 50');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
});

test('admins outside the owner account can see estimates but cannot authorize spending', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.route('**/api/proposals/os/engineering/reviews', (r) =>
    r.fulfill({
      json: {
        reviews: [],
        settings: { ...settings, used: 0 },
        usage,
        allowance: { owner: false, extraUsed: 0, pending: [] },
      },
    }),
  );
  await page.goto('/proposals/engineering');
  await expect(page.getByRole('region', { name: 'OpenAI research usage' })).toContainText('Automatic');
  await expect(page.getByText('Review request')).toHaveCount(0);
  await expect(page.locator('details.eng-settings')).toHaveCount(0);
});

test('an editor sees the approval hold and can still read local findings', async ({ page, baseURL }, info) => {
  await login(page, 'pm@e2e.test');
  async function post(path: string, data: unknown) {
    const response = await page.request.post(path, { headers: { Origin: baseURL! }, data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  }
  const customer = await post('/api/crm/customers', { displayName: 'Allowance ' + info.project.name });
  const { quoteId } = await post('/api/proposals/os/proposals', {
    customerId: customer.id,
    name: 'Approval ' + info.project.name,
  });
  const path = '/api/proposals/os/engineering/quotes/' + encodeURIComponent(quoteId);
  const saved = await (await page.request.get(path)).json();
  let calls = 0;
  await page.route('**' + path, async (r) => {
    if (r.request().method() === 'POST') {
      expect(r.request().postDataJSON().research).toBe(true);
      calls++;
    }
    return r.fulfill({
      json: {
        ...saved,
        automatic: true,
        atLimit: true,
        status: 'local',
        researchEnabled: !calls,
        allowanceStatus: calls ? 'pending' : undefined,
      },
    });
  });
  await page.goto('/proposals/quotes/' + quoteId + '?tab=engineering');
  const panel = page.getByTestId('engineering-review');
  await expect(panel).toContainText('Extra reviews need owner approval.');
  await panel.getByRole('button', { name: 'Request extra review' }).click();
  await expect(panel).toContainText('Awaiting approval');
  await expect(panel.getByRole('button', { name: 'Request extra review' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Edit intent' })).toBeEnabled();
  await expect(panel).not.toContainText('Online research is off');
  expect(calls).toBe(1);
});
