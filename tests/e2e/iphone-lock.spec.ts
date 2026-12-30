import { expect, test } from '@playwright/test';
import { login } from './login';

test('older iPhone builds explain when the account preference takes effect', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'userAgent', {
    value: navigator.userAgent + ' ProTechOS-iPhone/0.3',
  }));
  await page.route('**/api/auth/state', route => route.fulfill({ json: {
    user: { id: 'tech', name: 'Tester', role: 'technician', isAdmin: false, access: {}, iphoneLock: 'off' },
  } }));
  await page.goto('/settings/personal');
  await expect(page.getByRole('switch', { name: 'Face ID' })).not.toBeChecked();
  await expect(page.getByText(/This iPhone still locks immediately/)).toBeVisible();
});

test('personal iPhone lock supports cancel, account-wide off and five minutes on re-enable', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/settings/personal');
  const toggle = page.getByRole('switch', { name: 'Face ID' });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(toggle).toBeChecked();
  await toggle.click();
  await page.getByRole('button', { name: 'Turn off', exact: true }).click();
  await expect(toggle).not.toBeChecked();
  await page.reload();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByRole('group', { name: 'Lock after leaving' })).toBeHidden();
  await toggle.click();
  const delay = page.getByRole('button', { name: 'After 5 min' });
  await expect(delay).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(delay).toHaveAttribute('aria-pressed', 'true');
  const now = page.getByRole('button', { name: 'Immediately', exact: true });
  await now.click();
  await expect(now).toHaveAttribute('aria-pressed', 'true');
  await page.goto('/settings');
  await page.getByTestId('search-settings').fill('Face ID');
  await expect(toggle).toBeChecked();
  await page.route('**/api/auth/iphone-lock', r => r.fulfill({ status: 503, json: {} }));
  await delay.click();
  await expect(page.getByRole('alert').filter({ hasText: 'Couldn’t save' })).toBeVisible();
  await expect(now).toHaveAttribute('aria-pressed', 'true');
});
