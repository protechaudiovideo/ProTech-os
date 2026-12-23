import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

async function fit(page: Page) {
  const overflow = await page.getByRole('dialog').evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
}

test('only the owner can open current and previous operating records, including missing AI receipts', async ({
  page,
}) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/');
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/today/operations')) requests.push(request.url());
  });
  const open = page.getByRole('button', { name: 'Owner review' });
  await expect(open).toBeVisible();
  expect(requests).toHaveLength(0);
  await open.click();
  const modal = page.getByRole('dialog');
  await expect(modal.getByText('Inquiries to match')).toBeVisible();
  await expect(modal.getByText('AI usage', { exact: true })).toBeAttached();
  await expect(modal.getByText('Decisions you handled')).toBeAttached();
  await fit(page);
  await modal.getByRole('button', { name: 'Last month' }).click();
  await expect(modal.getByRole('button', { name: 'This month' })).toBeVisible();
  expect(requests.some((url) => url.includes('period=previous'))).toBe(true);
  await fit(page);
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
});

test('owner records are unavailable to the field and an unavailable source does not look like zero', async ({
  page,
}) => {
  await login(page, 'pm@e2e.test');
  await page.goto('/');
  await expect(page.getByTestId('grid-today')).toBeVisible();
  await expect(page.getByTestId('review-operations')).toHaveCount(0);
  expect((await page.request.get('/api/today/operations')).status()).toBe(403);
  await page.context().clearCookies();
  await login(page, 'admin@e2e.test');
  await page.route('**/api/today/operations?*', (route) => route.fulfill({ status: 503, body: '{}' }));
  await page.goto('/');
  await page.getByTestId('review-operations').click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('Unable to verify');
  await expect(page.getByRole('dialog').getByText('Overdue callbacks')).toHaveCount(0);
});
