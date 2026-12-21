import { expect, test } from '@playwright/test';
import type { EstimateRun } from '../../shared/estimating';

// The client must only transmit the operation ID. Synthetic responses exercise replay,
// retry and reopening a completed result without a database, provider key or paid call.
test('independent PLAUD replay shows evidence, comparison and API usage', async ({ page }) => {
  test.setTimeout(50000);
  const startedAt = '2026-12-16T18:00:00.000Z';
  const user = { id: 'sample', name: 'Sam', access: { proposals: 'edit' } };
  const transcript = {
    id: 'test-recording', title: 'Office consultation', opportunityName: 'Office', status: 'applied',
    sourceKind: 'plaud-mcp', sourceId: 'sample', createdAt: startedAt,
    appliedQuoteId: 'q0', appliedQuoteNumber: 'Q-11', charCount: 27,
    segments: [{ id: 'S0001', text: 'One new display in the office.' }],
  };
  const result: EstimateRun = {
    id: 'second', status: 'completed', startedAt, finishedAt: startedAt, inputTokens: 100, outputTokens: 10,
    costCents: 10, error: null, report: {
      title: 'Conference display', scope: 'Install a display', summary: 'Office display', assumptions: [], questions: [],
      customer: 'Sample', matchReason: 'Matched by phone', recordedAt: null,
      items: [{ name: 'Display', sku: 'TEST-123', room: 'Office', quantity: 1, hours: 1, equipmentCents: 40000, evidence: 'One new display in the office.' }],
      history: {
        eligible: 3, matches: [{ quoteId: 'q1', number: 'Q-9', score: 90, hours: 2, actualHours: null, marginPercent: null,
          purchasedCents: null, changeOrders: null, serviceCalls: null, fieldIssues: null }],
        adjustments: [], accessories: [], notes: [],
      },
      hours: 1, equipmentCents: 40000, laborCents: 25000, feesCents: 0, taxCents: 0, totalCents: 65000, rateCents: 25000, taxPercent: 0,
      checks: [], engineering: { status: 'local', findings: [], searches: 0, costCents: 0 },
      benchmark: { number: 'Q-11', totalCents: 70000, hours: 1.2, differences: ['Labor allowance changed.'] },
    },
  };
  const upgraded: EstimateRun = {
    ...result, id: 'third', costCents: 15.25, report: {
      ...result.report!, version: 2, totalCents: 77500, hours: 1.5, laborCents: 37500,
      laborMix: { equipmentRatio: 37500 / 40000, laborShare: 37500 / 77500, reference: null },
      engineering: { status: 'completed', searches: 1, findings: [], costCents: 22.5 },
      stages: [{ stage: 'OpenAI estimating', costCents: 15.25 }, { stage: 'Engineering', costCents: 22.5 }],
      previous: { equipmentCents: 40000, laborCents: 25000, feesCents: 0, taxCents: 0, totalCents: 65000,
        hours: 1, costCents: 10, count: 1, differences: ['Revised mounting allowance.'] },
      gaps: [{ question: 'Check mounting surface.', critical: true }], checks: ['Check mounting surface.'],
      laborTasks: [{ task: 'Mounting', credit: 1, hours: 0.5, basis: 'Wall access allowance.' }],
      revisions: [{ round: 1, searches: 2, added: [], notes: ['Mount included with display.'] }],
    },
  };
  let run: EstimateRun | null = null;
  const posts: unknown[] = [];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/estimates/studio/test-recording/recheck')) {
      expect(route.request().method()).toBe('GET');
      return route.fulfill({json:{runId:'second',notes:['Provisional map'],issues:['Check camera count.']}});
    }
    if (path.endsWith('/estimates/studio/test-recording')) {
      if (route.request().method() === 'POST') {
        posts.push(route.request().postDataJSON());
        run = posts.length === 1
          ? { ...result, id: 'first', status: 'failed', error: 'Test failure', report: null }
          : { ...result, status: 'running', finishedAt: null, report: null };
      } else if (run?.status === 'running') run = posts.length === 3 ? upgraded : result;
      return route.fulfill({ json: { run } });
    }
    const responses: Record<string, unknown> = {
      '/api/auth/state': { user }, '/api/modules': [],
      '/api/proposals/auth/state': { authenticated: true, user },
      '/api/proposals/workspace': { clients: [], opportunities: [], quotes: [], projects: [], company: {}, products: [] },
      '/api/proposals/proposal-assistant/test-recording': transcript,
      '/api/proposals/proposal-assistant': { ai: { configured: false } },
    };
    return route.fulfill({ json: responses[path] ?? { items: [] } });
  });
  await page.goto('/proposals/studio/test-recording');
  const panel = page.getByTestId('estimating');
  await panel.getByRole('button', { name: 'Run replay' }).click();
  await expect(panel).toContainText('Test failure');
  await panel.getByRole('button', { name: 'Retry replay' }).click();
  await expect(panel).toContainText('Preparing the estimate');
  await expect(panel).toContainText('$650.00', { timeout: 12000 });
  await panel.getByRole('button',{name:'Recheck equipment'}).click();
  await expect(panel.getByText('Check camera count.')).toBeVisible();
  expect(posts).toHaveLength(2);
  await panel.getByText('Compared with Q-11').click();
  await expect(panel.getByText('Labor allowance changed.')).toBeVisible();
  await expect(panel).toContainText('−$50.00');
  await panel.getByText('Historical comparison').click();
  await expect(panel.getByRole('link', { name: 'Q-9' })).toHaveAttribute('href', '/proposals/quotes/q1');
  await panel.getByText('Pricing and evidence').click();
  const laborMix = panel.getByRole('table', { name: 'Labor mix' });
  await expect(laborMix).toHaveCount(0);
  await expect(panel.getByText(transcript.segments[0].text)).toBeVisible();
  await panel.getByText('Engineering', { exact: true }).click();
  await expect(panel.getByText(/No web searches recorded/)).toBeVisible();
  await expect(panel).toContainText('$0.10');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await page.reload();
  await expect(panel).toContainText('$650.00');
  await expect(panel.getByRole('button', { name: /replay/i })).toHaveCount(0);
  expect(posts).toEqual([{ requestId: expect.any(String) }, { requestId: expect.any(String) }]);
  expect(posts[1]).not.toEqual(posts[0]);
  run = { ...result, upgradeAvailable: true };
  await page.reload();
  const upgrade = panel.getByRole('button', { name: 'Run upgraded replay' });
  await expect(upgrade).toBeVisible();
  await expect(panel).toContainText('$650.00');
  await upgrade.click();
  await expect(panel).toContainText('Preparing the estimate');
  await expect(panel.getByText('Incomplete estimate')).toBeVisible({ timeout: 12000 });
  const table = panel.getByRole('table', { name: 'Estimate comparison' });
  await panel.getByText('Pricing and evidence').click();
  await expect(laborMix.getByRole('cell')).toHaveText(['93.8%', '48.4%']);
  await expect(laborMix).not.toContainText('reference');
  await expect(table.getByRole('columnheader')).toHaveText(['Measure', 'Q-11', 'Previous', 'Current']);
  await expect(table.getByRole('row').filter({ hasText: 'Total' }).getByRole('cell')).toHaveText(['$700.00', '$650.00', '$775.00']);
  await panel.getByText('Review before presenting').click();
  await expect(panel.getByText('Check mounting surface.')).toHaveCount(1);
  await panel.getByText('Changes since previous replay').click();
  await expect(panel.getByText('Revised mounting allowance.')).toBeVisible();
  await panel.getByText('Installation labor').click();
  await expect(panel.getByText(/1 h already included/)).toBeVisible();
  await expect(panel.getByText('0.5 h added')).toBeVisible();
  await panel.getByText('Automatic corrections').click();
  await expect(panel.getByText('Mount included with display.')).toBeVisible();
  await panel.getByText('Estimated API usage').click();
  await expect(panel.getByText('$0.38', { exact: true })).toBeVisible();
  await expect(panel.getByText('OpenAI estimating · $0.15')).toBeVisible();
  await expect(panel.getByText(/Previous replay · \$0\.10/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await page.reload();
  await expect(table).toBeVisible();
  await expect(panel.getByRole('button', { name: /replay/i })).toHaveCount(0);
  expect(posts).toHaveLength(3);
  expect(posts[2]).toEqual({ requestId: expect.any(String) });
  expect(posts[2]).not.toEqual(posts[1]);
  run = { ...result, report: {
    ...result.report!, equipmentCents: 100000, totalCents: 125000,
    laborMix: { equipmentRatio: 0.25, laborShare: 0.2, reference: 'wiring' },
  } };
  await page.reload();
  await panel.getByText('Pricing and evidence').click();
  await expect(laborMix).toContainText('Wiring reference');
  await expect(laborMix.getByRole('cell')).toHaveText(['50%', '25%', '33.3%', '20%']);
  await expect(panel.getByText(/Check the scope for missing labor/)).toBeVisible();
  await expect(panel).toContainText('$1,250.00');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  expect(posts).toHaveLength(3);
  user.access.proposals = 'view';
  await page.reload();
  await expect(page.getByText('Source passages', { exact: true })).toBeVisible();
  await expect(panel).toHaveCount(0);
});
