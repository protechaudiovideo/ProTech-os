import { expect, test } from '@playwright/test';
import { easternDate } from '../../shared/today';
import { login } from './login';

const path = '/proposals/consultations';
const endpoint = '**/api/proposals/os/consultations/performance';

test('consultation performance stays private even on a direct link', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  let requests = 0;
  await page.route(endpoint, route => { requests++; return route.abort(); });
  await page.goto(path + '?performance=1');
  await expect(page.getByTestId('button-new-consultation')).toBeVisible();
  await expect(page.getByTestId('estimator-performance')).toHaveCount(0);
  await expect(page.getByTestId('performance-report')).toHaveCount(0);
  expect(requests).toBe(0);
});

test('owner can review proposals and completed work without sending anything', async ({ page }, info) => {
  test.setTimeout(90_000);
  await login(page, 'admin@e2e.test');
  const name = 'Performance fixture ' + info.project.name + Date.now();
  const customer = await page.request.post('/api/crm/customers', { data: { displayName: name } });
  expect(customer.status()).toBe(201);
  const created = await page.request.post('/api/proposals/os/proposals', {
    data: { customerId: (await customer.json()).id, name },
  });
  expect(created.status()).toBe(201);
  const { quoteId } = await created.json();
  const jobs = await page.request.get('/api/crm/projects?q=Theater&status=all');
  const jobId = (await jobs.json()).items.find((j: { name: string }) => j.name === 'Theater').id;
  const bySystem = { Audio: { reviewed: 1, unchanged: 0 } };
  const summary = { reviewed: 1, unchanged: 0, material: 1, byCategory: { Labor: 1 }, bySystem };
  const learning = {
    ...summary, tracked: 3, pending: 1, reviewed: 2, unchanged: 1, sent: 1, accepted: 0, weekly: summary,
    recent: [
      { displayName: name, quoteId, number: 'Q-15', version: 1, reviewedAt: null, changes: [], deltaCents: 0 },
      { displayName: 'Audio', quoteId: 'prior', number: 'Q-14', version: 1, reviewedAt: new Date().toISOString(), changes: ['Labor'], deltaCents: 10000 },
    ],
  };
  const field = {
    total: 1, items: [{ jobId, jobName: 'Theater', completedOn: easternDate(), quotedHours: 5, originalHours: null,
      varianceHours: null, issues: ['Check time entries.'], remoteHours: 1, programmingHours: 1, personHours: 6 }],
  };
  let stage: 'error' | 'proposals' | 'all' = 'error';
  const methods: string[] = [];
  await page.route(endpoint, route => {
    methods.push(route.request().method());
    if (stage === 'error') return route.fulfill({ status: 503, json: { error: 'Temporary error' } });
    return route.fulfill({ json: { learning, field: stage === 'all' ? field : null } });
  });
  await page.goto(path);
  const opener = page.getByTestId('estimator-performance');
  await opener.click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByText('Temporary error')).toBeVisible();
  stage = 'proposals';
  await panel.getByText('Try again').click();
  await expect(panel).toContainText('0 of 1 presented');
  await expect(panel).toContainText('+$100.00');
  await expect(panel).not.toContainText('Completed projects');
  await panel.getByText('By system').click();
  await expect(panel).toContainText('0 of 1 unchanged');
  await panel.getByRole('button', { name: 'All time' }).click();
  await expect(panel).toContainText('1 of 2 presented');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  if (!info.project.use.isMobile) await expect(opener).toBeFocused();
  stage = 'all';
  await page.goto(path + '?performance=1');
  await expect(panel).toContainText('Check records');
  await panel.getByText('Theater', { exact: true }).click();
  await expect(panel.getByText('Check time entries.')).toBeVisible();
  await panel.getByText('View project').click();
  await expect(page.getByTestId('text-page-title')).toHaveText('Smith Residence');
  await expect(page.getByTestId('job-display-name')).toHaveText('Theater');
  await page.goto(path + '?performance=1');
  await panel.getByRole('link', { name: new RegExp(name) }).click();
  await expect(page).toHaveURL(new RegExp('/quotes/' + quoteId + '[?]tab=review'));
  await expect(page.getByTestId('proposal-section-picker')).toHaveAccessibleName(/Review/);
  expect(methods).toEqual(['GET', 'GET', 'GET', 'GET']);
});
