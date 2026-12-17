import { expect, test } from '@playwright/test';
import { login } from './login';

test.use({ serviceWorkers: 'block' });

test('Projects settings scroll on the page even when the last glass switch overflows', async ({ page, isMobile, browserName }) => {
  test.skip(!isMobile, 'Phone settings navigation');
  await login(page, 'admin@e2e.test');
  // Software GPUs normally skip the switch canvas that triggers this regression.
  await page.evaluate(() => localStorage.setItem('protech-glass', 'on'));
  const options = ['system', 'status'].flatMap(type => Array.from({ length: 10 }, (_, i) => ({
    id: type + i, type, value: type + ' ' + i, sortOrder: i, isActive: true,
  })));
  await page.route('**/api/projects/dropdown-options*', route => route.fulfill({ json: options }));
  await page.goto('/jobs');
  await page.getByTestId('tab-more').tap();
  await page.getByTestId('nav-settings').tap();
  await page.getByTestId('tab-dropdowns').tap();
  await page.getByTestId('tab-system').tap();
  const last = page.getByTestId('row-option-system9');
  await expect(last.locator('canvas')).toBeAttached();
  await expect(last).not.toBeInViewport();
  await page.getByTestId('button-add-option').tap();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).tap();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('body')).not.toHaveAttribute('data-scroll-locked', /.+/);

  // Mobile WebKit supports taps but has no native swipe API in Playwright.
  const innerScrollers = await last.evaluate(row => {
    const found = [];
    for (let p = row.parentElement; p && p !== document.scrollingElement; p = p.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) found.push(p.className);
    }
    return found;
  });
  expect(innerScrollers).toEqual([]);
  if (browserName === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    const { width, height } = page.viewportSize()!;
    const point = (step: number) => [{ x: width / 2, y: height * (0.8 - step * 0.05) }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(0) });
    for (let i = 1; i <= 10; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(i) });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  }
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 0.95 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByTestId('tab-status').tap();
  await expect(page.getByTestId('row-option-status9')).toBeAttached();
  await page.getByRole('button', { name: 'Projects settings' }).tap();
  await expect(page.getByTestId('tab-dropdowns')).toBeVisible();
});
