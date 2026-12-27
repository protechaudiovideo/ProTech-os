import { expect, test } from '@playwright/test';
import { login } from './login';

test.use({ serviceWorkers: 'block', timezoneId: 'America/New_York' });

test('Package activity groups routine MCP work and keeps individual handoffs visible', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const events = [
    { action: 'process', source: 'app', details: 'Amp, black|1234|Stored in NextFab', photoCount: 0 },
    { action: 'update', details: 'Updated package (delivery location)', packageName: 'Wall mount' },
    { action: 'refresh', details: 'Requested tracking refresh', packageName: 'TV' },
    { action: 'update', details: 'Marked as a return', packageName: 'Speaker', isReturn: true, photoCount: 1 },
    { action: 'update', details: 'Updated package', packageName: 'Switch' },
    { action: 'update', details: 'Updated package', packageName: 'Hub', userId: 'b', userName: 'Casey' },
    { action: 'update', details: 'Updated package', packageName: 'Other hub', userId: 'b', userName: 'Casey' },
    { action: 'archive', details: 'Marked as picked up', packageName: 'Older item' },
    { action: 'edit_status', source: 'app', details: 'Phone|5678|Picked up', photoCount: 2 },
    { action: 'bulk_process', source: 'app', details: 'Bracket, white|123|NextFab, Mount, black|456|NextFab' },
  ].map((entry, i) => ({
    id: String(i), userId: 'a', userName: 'Sam', entityType: 'package', source: 'mcp',
    createdAt: new Date(Date.parse('2026-12-16T17:00:00Z') - (i + (i >= 6 ? 6 : 0)) * 60_000).toISOString(),
    ...entry,
  }));
  let actions: string | null = null;
  await page.route('**/api/protrack/admin/audit-logs?*', route => {
    actions = new URL(route.request().url()).searchParams.get('action');
    return route.fulfill({ json: actions === 'mark_return,undo_return' ? [events[3]] : events });
  });
  await page.goto('/protrack/audit-logs');
  await expect(page.getByTestId('text-results-count')).toHaveText('10 entries');
  const row = (index: number) => page.getByTestId(`audit-log-${index}`);
  await expect(row(0)).toContainText('Sam · No photos');
  await expect(page.getByTestId('log-name-0-0')).toHaveText('Amp, black');
  await expect(row(3)).toContainText('Marked as a return');
  await expect(row(3)).toContainText('Sam via MCP · 1 photo');
  for (const index of [4, 5, 6]) await expect(row(index)).toBeVisible();
  await expect(row(7)).toContainText('Photo count unknown');
  await expect(row(8)).toContainText('Sam · 2 photos');
  await expect(page.getByTestId('log-name-9-1')).toHaveText('Mount, black');

  const group = page.getByTestId('audit-group-1').locator('summary');
  await expect(group).toContainText('2 changes via MCP');
  await expect(row(1)).toBeHidden();
  await group.click();
  await expect(row(1)).toContainText('Wall mount');
  await expect(row(2)).toContainText('Requested tracking refresh');
  await group.focus();
  await page.keyboard.press('Enter');
  await expect(row(1)).toBeHidden();

  const toggle = page.getByTestId('button-activity-filters');
  const select = page.getByTestId('select-action-filter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(select).toBeHidden();
  await toggle.click();
  await select.click();
  await page.keyboard.press('Escape');
  await expect(select).toBeFocused();
  await select.click();
  await page.getByRole('option', { name: 'Returns', exact: true }).click();
  await expect(page.getByTestId('text-results-count')).toHaveText('1 entry');
  expect(actions).toBe('mark_return,undo_return');
  await toggle.click();
  await page.getByTestId('button-clear-filters').click();
  await expect(page.getByTestId('text-results-count')).toHaveText('10 entries');

  for (const width of [320, 393, 820, 1440]) {
    await page.setViewportSize({ width, height: 600 });
    await toggle.click();
    await expect(select).toBeVisible();
    for (const button of [toggle, page.getByTestId('button-refresh-logs')]) {
      const box = await button.boundingBox();
      expect(Math.abs(box!.width - box!.height)).toBeLessThanOrEqual(1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await toggle.click();
  }
});
