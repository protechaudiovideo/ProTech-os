import { expect, test } from '@playwright/test';

test('Package Track keeps one mobile dock and aligns short and long package tiles', async ({ page }) => {
  const user = { id: 'tester', name: 'Reviewer', email: 'viewer@example.test', access: { protrack: 'manage' } };
  const packages = ['Amp', 'Recessed media enclosure with power supply and mounting accessories', 'X'.repeat(120)]
    .map((name, i) => ({
      id: 'p' + i, name, trackingNumber: String(55000000345 + i), carrier: 'ups', status: 'in_transit',
      poNumber: i ? 'Customer' : null, deliveryLocation: 'Warehouse', currentLocation: i ? 'City, PA' : 'Long location '.repeat(8),
      estimatedDelivery: '2026-12-17T12:00:00Z', actualDelivery: null, photos: [], isArchived: false,
      labels: Array.from({ length: i * 2 }, (_, j) => ({ id: 'l' + j, name: 'Vendor ' + j, color: '#d8564a' })),
    }));
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user },
    '/api/protrack/auth/user': { ...user, role: 'admin' },
    '/api/protrack/packages/active': packages,
    '/api/protrack/packages': packages,
    '/api/protrack/packages/counts': { deployed: packages.length, processed: 0, canceled: 0 },
    '/api/protrack/packages/returns': { packages: [], canOpenReturn: false, canEdit: true },
    '/api/protrack/email/settings': { lastEmailScan: null },
  };
  await page.route('**/api/**', route => route.fulfill({ json: fixtures[new URL(route.request().url()).pathname] ?? [] }));
  await page.addInitScript(() => localStorage.setItem('protrack-view-choice', 'grid'));
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/protrack');
  const sections = page.getByRole('navigation', { name: 'Package Track sections' });
  await expect(sections.getByTestId('tab-packages')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
  for (const action of ['active', 'camera-menu', 'processed']) {
    await expect(page.getByTestId('button-bottom-' + action)).toBeInViewport();
  }
  const cards = page.locator('[data-package-card]');
  await expect(cards).toHaveCount(packages.length);
  await page.evaluate(() => document.fonts.ready);
  for (const width of [393, 320, 768]) {
    await page.setViewportSize({ width, height: 852 });
    const layout = await cards.evaluateAll(nodes => nodes.map(card => {
      const title = card.querySelector('h3')!;
      const style = getComputedStyle(title);
      const tracking = card.querySelector('[data-testid^="button-copy-tracking-"]')!;
      return {
        height: Math.round(card.getBoundingClientRect().height),
        lines: title.offsetHeight / parseFloat(style.lineHeight),
        clamp: style.webkitLineClamp,
        trackingOffset: Math.round(tracking.getBoundingClientRect().top - card.getBoundingClientRect().top),
      };
    }));
    expect(layout[0]).toMatchObject({ lines: 2, clamp: '2' });
    for (const tile of layout) expect(tile).toEqual(layout[0]);
  }
  await page.setViewportSize({ width: 393, height: 852 });
  await page.getByTestId('button-carrier-filter').filter({ visible: true }).click();
  await page.getByTestId('filter-status-canceled').click();
  await expect(page.getByTestId('button-bottom-active')).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('button-bottom-active').click();
  await expect(cards).toHaveCount(packages.length);
  await sections.getByTestId('tab-returns').click();
  await expect(page.getByTestId('text-returns-title')).toBeVisible();
  await sections.getByTestId('tab-photos').click();
  await expect(page).toHaveURL(/\/protrack\/photos$/);
  await sections.getByTestId('tab-more').click();
  await expect(page.getByTestId('link-settings')).toBeVisible();
  await expect(page.getByTestId('link-audit-logs')).toBeVisible();
});
