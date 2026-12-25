// Simulated failures only. Keep the signed-in OS available while a module fails.
import { expect, test } from '@playwright/test';
import { MODULES } from '../../shared/modules';

test.use({ serviceWorkers: 'block' });
test.beforeEach(async ({ page }) => {
  const modules = MODULES.map((m) => ({ ...m, level: 'manage' }));
  const user = { id: 'qa', name: 'Test User', email: 'qa@example.invalid', role: 'admin', roleName: 'Admin', isAdmin: true,
    access: Object.fromEntries(modules.map((m) => [m.key, m.level])) };
  const api = new Map<string, unknown>([
    ['/api/auth/state', { user }], ['/api/modules', modules], ['/api/inbox/count', { open: 0 }],
    ['/api/notifications', { items: [], unread: 0 }], ['/api/notifications/preferences', { categories: [] }],
  ]);
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    return api.has(path) ? route.fulfill({ json: api.get(path) })
      : route.fulfill({ status: 403, json: { error: 'Synthetic refusal' } });
  });
});

test('losing a page bundle preserves navigation and allows a deliberate reload', async ({ page }) => {
  // loadApp retries a rejected import on the next visit. Simulate an outage
  // through Back and Forward, then restore the bundle for the explicit reload.
  const driveBundle = /\/assets\/DriveApp-[^/]+\.js$/;
  await page.route(driveBundle, route => route.abort('failed'));
  await page.goto('/');
  const files = page.locator('main a[href="/files"]:visible').first();
  await files.click();
  const recovery = page.getByTestId('page-recovery');
  await expect(recovery).toBeVisible();
  await expect(page.locator('[data-shell-main]')).toContainText('Reload page');
  await recovery.getByRole('button', { name: 'Back' }).click();
  await expect(files).toBeVisible();
  await page.goForward();
  await expect(recovery).toBeVisible();
  await page.unroute(driveBundle);
  await recovery.getByRole('button', { name: 'Reload page' }).click();
  await expect(page.getByTestId('input-drive-search')).toBeVisible();
  await expect(recovery).toHaveCount(0);
});

test('failed inbox reads are distinct from an empty inbox and can recover', async ({ page }) => {
  await page.goto('/inbox');
  await expect(page.getByTestId('text-inbox-empty')).toHaveCount(0);
  await page.getByRole('alert').getByText('Try again').waitFor();
  await page.route('**/api/inbox', route => route.fulfill({ json: { items: [], groups: [], open: 0 } }));
  await page.getByRole('alert').getByText('Try again').click();
  await expect(page.getByTestId('text-inbox-empty')).toBeVisible();
});

test('an events error object cannot crash Auto SMS', async ({ page }) => {
  await page.goto('/auto-sms');
  const main = page.locator('[data-shell-main]');
  const events = main.getByRole('alert').filter({ hasText: 'access to events' });
  await expect(events).toBeVisible();
  await page.route('**/api/autosms/events?*', route => route.fulfill({ json: [] }));
  await events.getByText('Try again').click();
  await expect(events).toHaveCount(0);
  await expect(page.getByTestId('input-search-events')).toBeVisible();
  await expect(page.getByTestId('page-recovery')).toHaveCount(0);
});

test('a missing startup bundle leaves a working reload link', async ({ page }) => {
  // WebKit can ask again after an unsuccessful preload. Keep the entry
  // unavailable until the real recovery link has appeared.
  const entry = /\/assets\/index-[^/]+\.js$/;
  await page.route(entry, route => route.abort('failed'));
  await page.goto('/inbox');
  const reload = page.getByRole('link', { name: 'Reload page' });
  await expect(reload).toBeVisible({ timeout: 12_000 });
  await page.unroute(entry);
  await reload.click();
  await expect(page.getByTestId('text-page-title')).toHaveText('Inbox');
});
