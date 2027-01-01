import { test, expect } from '@playwright/test';
import { login } from './login';

test('Settings opens a directory with app mutes, preserves each channel, never sends on edit', async ({page}) => {
  await login(page,'admin@e2e.test');
  let tests = 0;
  page.on('request', r => { if (r.url().endsWith('/api/notifications/test')) tests++; });
  await page.goto('/settings');
  await page.getByTestId('settings-notifications').click();
  await expect(page.getByTestId('button-push-test')).toBeVisible();
  await expect(page.getByTestId('row-notification-app-drive')).toContainText('No notifications');
  await expect(page.getByTestId('row-notification-app-drive').getByRole('switch')).toHaveCount(0);
  await expect(page.getByTestId('row-notification-app-protrack')).toBeVisible();
  await page.getByTestId('open-notification-app-inventory').click();
  const low = page.getByTestId('switch-pref-app-event:inventory:low_stock');
  const master = page.getByTestId('mute-inventory');
  const before = await low.getAttribute('aria-checked');
  await master.click();
  await expect(low).toBeDisabled();
  await page.reload();
  await expect(master).not.toBeChecked();
  await expect(low).toBeDisabled();
  await master.click();
  await expect(low).toBeEnabled();
  await expect(low).toHaveAttribute('aria-checked', before!);
  expect(tests).toBe(0);
  await expect(page.getByTestId('row-notification-activity')).toHaveCount(0);
  await page.goto('/notifications');
  await expect(page.getByTestId('card-notification-preferences')).toHaveCount(0);
  await expect(page.getByTestId('notification-settings-link')).toBeVisible();
});

test('activity is searchable, expandable and restricted by app and role', async ({page}) => {
  await login(page,'admin@e2e.test');
  await page.goto('/settings');
  await page.getByTestId('settings-activity').click();
  await expect(page.getByTestId('activity-search')).toBeVisible();
  await page.getByTestId('activity-search').fill('Smith Residence');
  const first = page.getByTestId('activity-row').filter({hasText:'Smith Residence'}).first();
  await expect(first).toBeVisible();
  await first.getByRole('button').click();
  await expect(first).toHaveAttribute('data-state','open');
  await page.getByTestId('activity-search').fill('No matching data xyz');
  await expect(page.getByText('No matching changes')).toBeVisible();
  await page.goto('/inventory');
  await page.getByTestId('app-activity-inventory').click();
  await expect(page).toHaveURL(/\/activity\/inventory$/);
  await expect(page.getByTestId('activity-search')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

test('technicians cannot request company history or company notification switches', async ({page}) => {
  await login(page,'tech@e2e.test');
  for (const key of ['all','core','payments']) {
    expect((await page.request.get('/api/activity?module='+key)).status()).toBe(403);
  }
  await page.goto('/settings/notifications/timeclock');
  await expect(page.getByTestId('mute-timeclock')).toBeVisible();
  await expect(page.getByTestId('toggle-row-notifyClockEvents')).toHaveCount(0);
});

test('long record names and changed values stay readable inside activity rows', async ({page}) => {
  await login(page, 'admin@e2e.test');
  const name = 'RackAudioProcessorSerialNumberAndWarrantyDocumentForNorthWestTowerLevelThreeProjectReference234567891234';
  await page.route('**/api/activity?*', route => route.fulfill({json: {
    items: [{ id:'a1', at:'2026-12-31T23:00:00Z', module:'inventory', action:'update', entity:'item',
      entityId:'rack1', actor:'Sam', actorKind:'user', label:name, changes:[{ field:'name', before:name, after:name + 'B' }] }],
    next:null, visibility:'all',
  }}));
  await page.goto('/activity/all');
  const row = page.getByTestId('activity-row');
  await row.getByRole('button').press('Enter');
  await expect(row.locator('dd')).toContainText(name + 'B');
  for (const width of [320, 820, 1440]) {
    await page.setViewportSize({width, height:800});
    for (const el of [row.getByRole('button'), row.locator('dd'), row.locator('dl')]) {
      await expect.poll(() => el.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    }
  }
});
