import { expect, test } from '@playwright/test';
import { login } from './login';
import type { DToolsSyncStatus } from '../../shared/dtools-sync';

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' });

test('admin sync progresses once, refreshes the workspace, and separates payment requests from archived invoices', async ({ page, isMobile }) => {
  const width = isMobile ? 320 : 1440;
  await page.setViewportSize({ width, height: isMobile ? 740 : 900 });
  await login(page, 'admin@e2e.test');
  const state: DToolsSyncStatus = {
    configured: true, automatic: false, scheduler: true, archive: { invoice: 145, transaction: 132, deposit: 95 }, run: null,
  };
  const actions: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/api/agent/tools/dtools_sync_status', route => route.fulfill({ json: { result: state } }));
  await page.route('**/api/agent/tools/dtools_sync', route => {
    const { action } = route.request().postDataJSON();
    actions.push(action);
    if (action === 'start') {
      state.automatic = true;
      state.run = {
        id: 2, startedAt: '2026-12-25T14:00:00Z', finishedAt: null, phase: 'project', status: 'running',
        message: 'Checking project details.', issues: [],
        counts: { project: { total: 52, processed: 16, created: 1, updated: 0, review: 0, failed: 0, unchanged: 15, amountCents: null } },
      };
    }
    if (action === 'continue' && state.run) {
      state.run.status = 'partial';
      state.run.finishedAt = '2026-12-25T14:03:00Z';
      state.run.message = 'One link needs review.';
      state.run.issues = [{ kind: 'project', id: 'long-source-id-012345678901234567890123456789', message: 'Multiple possible customers.' }];
      const counts = { client: 442, opportunity: 101, project: 52, quote: 197, changeOrder: 39, service: 26, product: 950, order: 51, time: 82, file: 26 };
      for (const [kind, total] of Object.entries(counts)) {
        const review = kind === 'project' ? 1 : 0;
        state.run.counts[kind] = { total, processed: total, created: 1, updated: 1, unchanged: total - 2 - review, review, failed: 0,
          amountCents: kind === 'project' ? 150000999 : null };
      }
    }
    if (action === 'pause' || action === 'resume') state.automatic = action === 'resume';
    return route.fulfill({ json: { result: state } });
  });
  await page.route('**/api/agent/tools/dtools_sync_records', route => {
    const { kind, search } = route.request().postDataJSON();
    const rows = search ? [] : [{
      kind, key: 'sample', title: 'Substantial completion', number: 'I-151', status: 'Paid', amountCents: 189995, paidCents: 189995,
      dueDate: '2026-12-20', paidDate: '2026-12-19', parentTitle: 'Whole-home audio', clientName: 'Jackson Design Group',
    }];
    return route.fulfill({ json: { result: {
      runId: 2, runStatus: 'partial', rows, total: rows.length, nextOffset: null,
      payments: kind === 'payment' && { count: 1, totalCents: 189995, paidCents: 189995, conflicts: 0, unidentified: 0, unknownPaid: 0, unknownTotal: 0 },
    } } });
  });
  await page.goto('/proposals/opportunities');
  const options = page.getByRole('button', { name: 'Opportunity options' });
  await options.click();
  const trigger = page.getByRole('menuitem', { name: 'Sync with D-Tools' });
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Standalone invoices');
  await expect(dialog).toContainText('first sync');
  await dialog.getByRole('button', { name: 'Sync now' }).click();
  await expect(dialog).toContainText('16/52');
  const refresh = page.waitForResponse(r => r.url().endsWith('/api/proposals/workspace'));
  await expect(dialog).toContainText('Partially synced', { timeout: 12000 });
  expect((await refresh).ok()).toBeTruthy();
  expect(actions).toEqual(['start', 'continue']);
  const fits = async () => {
    expect(await dialog.evaluate(e => Math.max(0, ...[e, ...e.querySelectorAll('div, table')].map(c => c.scrollWidth - c.clientWidth)))).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  };
  await fits();
  await dialog.getByText('Review flagged records').click();
  await expect(dialog.getByText('Multiple possible customers.', { exact: false })).toBeVisible();
  await dialog.getByText('Source amounts').click();
  await expect(dialog).toContainText('$1,500,009.99');
  await dialog.getByText('Previous archive', { exact: true }).click();
  await expect(dialog).toContainText('Invoices 145');
  await fits();
  const daily = dialog.getByRole('switch', { name: 'Daily sync' });
  await daily.click();
  await expect(daily).not.toBeChecked();
  await daily.click();
  await expect(daily).toBeChecked();
  await dialog.getByRole('button', { name: 'View payment requests' }).click();
  await expect(dialog).toContainText('Last sync was partial');
  await expect(dialog).toContainText('$1,899.95 recorded paid');
  await dialog.getByText(/Jackson Design Group/).click();
  await expect(dialog.getByText('Dec 19, 2026')).toBeVisible();
  await fits();
  await dialog.getByRole('searchbox').fill('unmatched');
  await dialog.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(dialog).toContainText('No records found');
  await dialog.getByRole('button', { name: 'Back to summary' }).click();
  await dialog.getByRole('button', { name: 'Projects', exact: true }).click();
  await expect(dialog).toContainText('Substantial completion');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(options).toBeFocused();
  await page.goto('/proposals/projects');
  await page.getByRole('button', { name: 'Project options' }).click();
  await trigger.click();
  await expect(dialog).toContainText('Partially synced');
  expect(actions).toEqual(['start', 'continue', 'pause', 'resume']);
  expect(errors).toEqual([]);
});

test('project managers have no D-Tools sync controls or sync requests', async ({ page }) => {
  const calls: string[] = [];
  await login(page, 'pm@e2e.test');
  page.on('request', request => { if (request.url().includes('/dtools_sync')) calls.push(request.url()); });
  for (const name of ['opportunities', 'projects']) {
    await page.goto('/proposals/' + name);
    await expect(page.getByLabel('Search ' + name, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sync with D-Tools' })).toHaveCount(0);
    if (name === 'opportunities') {
      await page.getByRole('button', { name: 'Opportunity options' }).click();
      await expect(page.getByRole('menuitem', { name: 'Search proposals' })).toBeVisible();
      await expect(page.getByRole('menuitem', { name: 'Sync with D-Tools' })).toHaveCount(0);
    } else {
      await expect(page.getByRole('button', { name: 'Project options' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Search (Command K)' })).toBeVisible();
    }
  }
  expect(calls).toEqual([]);
});
