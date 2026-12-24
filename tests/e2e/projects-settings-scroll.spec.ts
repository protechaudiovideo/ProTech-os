import { expect, test, type Locator } from '@playwright/test';
import { login } from './login';

test.use({ serviceWorkers: 'block' });

test('Projects settings scroll on the page to the last active switch after closing a dialog', async ({ page, isMobile, browserName }) => {
  const press = (target: Locator) => isMobile ? target.tap() : target.click();
  await login(page, 'admin@e2e.test');
  // Form switches stay flat even when the device enables glass for navigation.
  await page.evaluate(() => localStorage.setItem('protech-glass', 'on'));
  const options = ['system', 'status'].flatMap(type => Array.from({ length: 10 }, (_, i) => ({
    id: type + i, type, value: type + ' ' + i, sortOrder: i, isActive: true,
  })));
  await page.route('**/api/projects/dropdown-options*', route => route.fulfill({ json: options }));
  await page.goto('/jobs');
  await press(page.getByTestId(isMobile ? 'section-picker' : 'tab-more'));
  await press(page.getByTestId('nav-settings').filter({ visible: true }));
  await press(page.getByTestId('tab-dropdowns'));
  await press(page.getByTestId('tab-system'));
  const last = page.getByTestId('row-option-system9');
  const active = last.getByRole('switch', { name: 'Active · system 9', exact: true });
  await expect(active).toBeChecked();
  await expect(active.locator('canvas')).toHaveCount(0);
  await expect(last).not.toBeInViewport();
  await press(page.getByTestId('button-add-option'));
  await press(page.getByRole('dialog').getByRole('button', { name: 'Cancel' }));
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
  if (!isMobile) {
    await page.getByTestId('row-option-system0').hover();
    await page.mouse.wheel(0, 400);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  } else if (browserName === 'chromium') {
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
  await expect(active).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await press(page.getByTestId('tab-status'));
  await expect(page.getByRole('switch', { name: 'Active · status 9', exact: true })).toBeChecked();
  if (isMobile) await page.getByRole('button', { name: 'Go back', exact: true }).tap();
  await expect(page.getByTestId('tab-dropdowns')).toBeVisible();
});
