import { expect, test, type Locator, type Page } from '@playwright/test';
import { login } from './login';

// Pause the real selection animation at a reproducible intermediate position.
// That lets the second click interrupt the first even on a slow CI machine.
async function checkTravel(page: Page, track: Locator, count: number) {
  await expect(track).toBeVisible();
  await track.scrollIntoViewIfNeeded();
  const options = track.locator('button');
  await expect(options).toHaveCount(count);
  const marker = track.locator('[data-glass-highlight]');
  await expect(marker).toHaveCount(1);
  expect(await options.evaluateAll(buttons => buttons.every(button =>
    button.scrollWidth <= button.clientWidth + 1 &&
    Math.abs(button.getBoundingClientRect().top - buttons[0].getBoundingClientRect().top) < 2,
  ))).toBe(true);

  const probe = await track.evaluateHandle(node => {
    const distances: number[] = [];
    const observer = new MutationObserver(() => {
      const selected = node.querySelector('[data-glass-highlight]');
      if (!selected) return;
      const animation = selected.getAnimations().find(a =>
        a.effect instanceof KeyframeEffect && a.effect.getKeyframes().some(k => k.transform),
      );
      if (!animation) return;
      if (!distances.length) {
        animation.pause();
        animation.currentTime = Number(animation.effect!.getTiming().duration) / 5;
      }
      const target = selected.closest('button')!.getBoundingClientRect();
      const frame = selected.getBoundingClientRect();
      distances.push((frame.left + frame.right - target.left - target.right) / 2);
    });
    observer.observe(node, { subtree: true, attributes: true, attributeFilter: ['data-glass-highlight'] });
    return { observer, distances };
  });

  await options.last().click();
  await expect(options.last().locator('[data-glass-highlight]')).toBeVisible();
  expect(await probe.evaluate(p => p.distances[0])).toBeLessThan(-1);
  await options.first().click();
  await expect(options.first().locator('[data-glass-highlight]')).toBeVisible();
  expect(await probe.evaluate(p => p.distances[1])).toBeGreaterThan(1);
  await expect(marker).toHaveCSS('transform', 'none');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await options.nth(1).click();
  await expect(options.nth(1).locator('[data-glass-highlight]')).toBeVisible();
  await expect(marker).toHaveCount(1);
  expect(await probe.evaluate(p => {
    p.observer.disconnect();
    return p.distances.length;
  })).toBe(2);
  await probe.dispose();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
}

test('the same marker moves, reverses and respects reduced motion across apps', async ({ page, isMobile }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await login(page, 'admin@e2e.test');
  await page.setViewportSize({ width: isMobile ? 320 : 1440, height: 852 });
  await page.goto('/service/contracts');
  await checkTravel(page, page.getByRole('group', { name: 'Contract view' }), 3);

  await page.goto('/accounting');
  await checkTravel(page, page.getByTestId('card-sync-log').getByRole('tablist'), 5);
  await expect(page.getByTestId('filter-waiting')).toHaveAttribute('aria-selected', 'true');

  // The desktop table has sortable headings. Exercise the mobile sort bar
  // with local data independent of the last balance refresh or portal state.
  const invoices = ['A', 'B'].map((name, i) => ({
    invoiceNumber: name, reference: name, balanceCents: 100 + i, amountCents: 100 + i,
    issueDate: '2025-01-0' + (i + 1), dueDate: '2025-02-0' + (i + 1),
  }));
  await page.route('**/api/balances', route => route.fulfill({ json: {
    sites: [{ id: 'snapav', name: 'Snap AV', data: { invoices, paymentMethods: [] } }], paymentsLive: false,
  } }));
  await page.setViewportSize({ width: isMobile ? 320 : 393, height: 852 });
  await page.goto('/balances/invoices/snapav');
  await checkTravel(page, page.getByRole('group', { name: 'Sort invoices' }), 4);
  const first = page.getByTestId('invoice-card-list').getByRole('listitem').first();
  await expect(first).toHaveAttribute('data-testid', 'invoice-card-A');
  await page.getByTestId('mobile-sort-issueDate').click();
  await expect(page.getByTestId('mobile-sort-issueDate')).toHaveAccessibleName('Issued, descending');
  await expect(first).toHaveAttribute('data-testid', 'invoice-card-B');
});
