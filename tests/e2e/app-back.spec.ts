import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

const back = (page: Page) => page.getByRole('button', { name: 'Go back', exact: true });
test('shared chevron returns to the actual preceding screen and handles bookmarks', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/sign');
  await expect(page.getByTestId('link-new-document')).toBeVisible();
  await expect(back(page)).toHaveCount(0);
  await page.getByTestId('link-new-document').click();
  await expect(page).toHaveURL(/\/sign\/documents\/new$/);
  await back(page).click();
  await expect(page).toHaveURL(/\/sign$/);
  await page.goto('/sign/documents/new');
  await back(page).click();
  await expect(page).toHaveURL(/\/sign\/documents$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Documents', { useInnerText: true });
  await back(page).click();
  await expect(page).toHaveURL(/\/sign$/);
  await page.goto('/proposals/opportunities');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Opportunities', { useInnerText: true });
  await back(page).click();
  await expect(page).toHaveURL(/\/proposals\/overview$/);
});

test('only a left-edge right swipe goes back, then opens the app drawer at home', async ({ page, isMobile, browserName }) => {
  test.skip(!isMobile || browserName !== 'chromium', 'CDP touch input');
  await login(page, 'admin@e2e.test');
  await page.goto('/sign/documents');
  await expect(back(page)).toBeVisible();
  const drawer = page.getByTestId('apps-panel');
  const touch = await page.context().newCDPSession(page);
  async function pull(x: number, dx: number, dy = 0) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: 370 }] });
    for (let i = 1; i <= 10; i++) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx*i/10, y: 370 + dy*i/10 }] });
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  await pull(100, 180);
  await pull(4, 10, -130);
  // Let Chromium finish the vertical fling before testing a new edge gesture.
  await page.waitForTimeout(450);
  await pull(4, 22);
  await expect(page).toHaveURL(/\/sign\/documents$/);
  await expect(drawer).toHaveCount(0);
  await pull(4, 200);
  await expect(page).toHaveURL(/\/sign$/);
  await expect(drawer).toHaveCount(0);
  await expect(back(page)).toHaveCount(0);
  await pull(4, 210);
  await expect(drawer).toBeVisible();
  await touch.detach();
});
