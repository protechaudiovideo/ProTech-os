// Synthetic, read-only fixture. All API calls are intercepted, including pairing checks.
import { expect, test } from '@playwright/test';
import { MODULES } from '../../shared/modules';

test.use({ serviceWorkers: 'block' });
test.beforeEach(async ({ page }) => {
  const modules = MODULES.map((m) => ({ ...m, level: 'manage' }));
  const user = { id: 'qa', name: 'Test User', email: 'qa@example.invalid', role: 'admin', roleName: 'Admin', isAdmin: true,
    access: Object.fromEntries(modules.map((m) => [m.key, m.level])) };
  const api = new Map<string, unknown>([
    ['/api/onboarding/reviews', { practicals: [], paperwork: [], checkins: [], access: [
      { accessId: 'demo', state: 'requested', userId: 'test-user', person: 'Sample coworker', app: 'Sample tool', updatedAt: '2026-10-04T12:00:00Z' },
    ] }],
    ['/api/onboarding/content', [
      { id: '1', key: 'current', kind: 'lesson', title: 'Current lesson', published: true, ownerApproved: true },
      { id: '2', key: 'archive', kind: 'lesson', title: 'Retired lesson', published: false, ownerApproved: true },
    ]],
    ['/api/public/missioncontrol/device-link/check', { name: 'Training screen' }],
    ['/api/auth/state', { user }], ['/api/modules', modules], ['/api/inbox/count', { open: 0 }],
    ['/api/notifications', { items: [], unread: 0 }], ['/api/notifications/preferences', { categories: [] }],
  ]);
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    return api.has(path) ? route.fulfill({ json: api.get(path) })
      : route.fulfill({ status: 403, json: { error: 'Synthetic refusal' } });
  });
});

test('a display can cancel pairing without redeeming the link', async ({ page }) => {
  let redeemed = false;
  page.on('request', req => { if (req.url().includes('/device-link/redeem')) redeemed = true; });
  await page.goto('/mission-control/device');
  await expect(page.getByTestId('text-device-error')).toContainText('incomplete');
  await page.goto('/settings');
  await page.goto('/mission-control/device#mock-link');
  await expect(page.getByTestId('text-device-intro')).toContainText('Training screen');
  await expect(page.getByText(/Pairing signs out/)).toBeVisible();
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(/\/$/);
  expect(redeemed).toBe(false);
});

test('reviewers can open the full catalog and isolate retired lessons', async ({ page }) => {
  await page.goto('/onboarding/content');
  await page.getByRole('button', { name: 'View all items' }).click();
  await expect(page.getByTestId('row-content-current')).toBeVisible();
  await page.getByRole('button', { name: 'Retired', exact: true }).click();
  await expect(page.getByTestId('row-content-archive')).toBeVisible();
  await expect(page.getByTestId('row-content-current')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('review guidance explains only the categories with work waiting', async ({ page }) => {
  await page.goto('/onboarding/reviews');
  await expect(page.getByTestId('review-access-demo')).toBeVisible();
  const helper = page.locator('details').filter({ hasText: 'What needs review?' });
  await expect(helper.getByText(/Review requests and verify/)).toBeHidden();
  await helper.locator('summary').click();
  await expect(helper.getByText(/Review requests and verify/)).toBeVisible();
  await expect(helper.locator('dt')).toHaveText(['Tool access · 1']);
});
