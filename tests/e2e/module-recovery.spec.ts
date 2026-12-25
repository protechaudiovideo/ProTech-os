import { expect, test } from '@playwright/test';
import { login } from './login';

test('missing module pages keep a recovery link without restoring duplicate invoice links', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  for (const [base, app] of [
    ['/auto-sms', 'Auto SMS'], ['/inventory', 'Inventory'], ['/jobs', 'Projects'],
    ['/protrack', 'Package Track'], ['/timeclock', 'Timeclock'], ['/balances', 'Account Balances'],
  ]) {
    await page.goto(base + '/review/missing');
    const heading = page.getByRole('heading', { name: '404 Page Not Found', level: 1 });
    await expect(heading).toBeVisible();
    await page.getByRole('link', { name: 'Go to ' + app, exact: true }).click();
    await expect(page).toHaveURL(url => url.pathname.replace(/\/$/, '') === base);
    await expect(heading).toBeHidden();
  }
  await expect(page.getByTestId('button-refresh-all')).toBeVisible();
  await page.goto('/balances/invoices/snapav');
  await expect(page.getByTestId('text-site-name')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Back to dashboard' })).toHaveCount(0);
});
