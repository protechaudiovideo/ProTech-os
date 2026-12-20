import { expect, test } from '@playwright/test';
import type { EstimateRun } from '../../shared/estimating';

// The client must only transmit the operation ID. Synthetic responses exercise replay,
// retry and reopening a completed result without a database, provider key or paid call.
test('independent PLAUD replay shows evidence, comparison and API usage', async ({ page }) => {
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
  let run: EstimateRun | null = null;
  const posts: unknown[] = [];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/estimates/studio/test-recording')) {
      if (route.request().method() === 'POST') {
        posts.push(route.request().postDataJSON());
        run = posts.length === 1
          ? { ...result, id: 'first', status: 'failed', error: 'Test failure', report: null }
          : { ...result, status: 'running', finishedAt: null, report: null };
      } else if (run?.status === 'running') run = result;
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
  await panel.getByText('Compared with Q-11').click();
  await expect(panel.getByText('Labor allowance changed.')).toBeVisible();
  await expect(panel).toContainText('−$50.00');
  await panel.getByText('Historical comparison').click();
  await expect(panel.getByRole('link', { name: 'Q-9' })).toHaveAttribute('href', '/proposals/quotes/q1');
  await panel.getByText('Pricing and evidence').click();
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
  user.access.proposals = 'view';
  await page.reload();
  await expect(page.getByText('Source passages', { exact: true })).toBeVisible();
  await expect(panel).toHaveCount(0);
});
