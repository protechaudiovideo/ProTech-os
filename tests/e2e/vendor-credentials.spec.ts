import { expect, test } from '@playwright/test';
import { login } from './login';

test('admin manages and verifies a Partner Store login without exposing either field', async ({ page }) => {
  test.setTimeout(60_000);
  await login(page, 'admin@e2e.test');
  await page.request.post('/__fake-portals/__control', { data: { reset: true } });
  await page.goto('/settings/finance');
  await page.getByRole('link', { name: /Vendor Credentials/ }).click();
  const row = page.getByTestId('credential-snapone');
  await expect(row).toContainText('Configured in Vercel');
  await row.getByRole('button', { name: 'Update credentials' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Username').fill('dealer@protech.test');
  await dialog.getByLabel('Password').fill('fake-portal-pass-1');
  await expect(dialog.getByLabel('Password')).toHaveAttribute('type', 'password');
  await dialog.getByRole('button', { name: 'Save credentials' }).click();
  await expect(row).toContainText('Saved in ProTech OS');
  await page.reload();
  await row.getByRole('button', { name: 'Update credentials' }).click();
  await expect(dialog.getByLabel('Username')).toHaveValue('');
  await expect(dialog.getByLabel('Password')).toHaveValue('');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await row.getByRole('button', { name: 'Test connection' }).click();
  await expect(row.getByRole('status')).toContainText('read in', { timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await row.getByRole('button', { name: 'Remove credentials' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove credentials' }).click();
  await expect(row).toContainText('Configured in Vercel');
  expect((await (await page.request.get('/__fake-portals/__state')).json()).submissions).toHaveLength(0);
});

test('an unconfigured balance leads directly to the Partner Store settings', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.route('**/api/balances', async route => {
    const response = await route.fetch();
    const view = await response.json();
    Object.assign(view.sites.find((s: { id: string }) => s.id === 'snapone'), {
      configured: false, data: null, status: 'error', reason: 'not_configured', message: 'Old Vercel instructions',
    });
    await route.fulfill({ json: view });
  });
  await page.goto('/balances');
  await expect(page.getByTestId('card-site-snapone')).not.toContainText('Old Vercel instructions');
  await page.getByTestId('link-credentials-snapone').click();
  await expect(page).toHaveURL(/\/admin\/vendor-credentials\?section=snapone$/);
  await expect(page.getByTestId(/^credential-/).first()).toHaveAttribute('data-testid', 'credential-snapone');
});
