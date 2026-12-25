import { expect, test } from '@playwright/test';
import { login } from './login';

test.use({ serviceWorkers: 'block' });

test('a failed saved design removal keeps the design visible and requires a new confirmation', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const demo = {
    id: 101, name: 'Garden terrace', config: { zones: [] }, zoneCount: 0, speakerCount: 0,
    createdAt: '2026-12-15T14:00:00Z', updatedAt: '2026-12-15T14:00:00Z', shareToken: null,
  };
  const other = { ...demo, id: 102, name: 'Kitchen' };
  let attempts = 0;
  // Keep every config request in memory. Never send a deletion to the app.
  await page.route('**/api/origin/configs**', route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === 'GET' && path === '/api/origin/configs') {
      return route.fulfill({ json: attempts < 2 ? [demo, other] : [other] });
    }
    if (req.method() === 'DELETE' && path === '/api/origin/configs/101') {
      attempts++;
      return attempts === 1
        ? route.fulfill({ status: 409, json: { error: 'Could not remove this design.' } })
        : route.fulfill({ json: { ok: true } });
    }
    return route.abort();
  });

  await page.goto('/calculator/origin/project-builder');
  await page.getByTestId('button-load-project').click();
  const entry = page.getByTestId('button-load-config-101');
  const remove = page.getByTestId('button-delete-config-101');
  const confirm = page.getByTestId('button-confirm-delete-config-101');
  await expect(remove).toHaveCSS('opacity', '1');
  await remove.click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(attempts).toBe(0);
  await remove.click();
  await confirm.click();
  await expect(page.getByText('Could not delete the design', { exact: true })).toBeVisible();
  await expect(page.getByText('Configuration deleted', { exact: true })).toHaveCount(0);
  await expect(entry).toBeVisible();
  await expect(confirm).toBeHidden();
  await expect(remove).toBeVisible();
  expect(attempts).toBe(1);

  await remove.click();
  await confirm.click();
  await expect(page.getByTestId('toast-origin')).toHaveText('Configuration deleted');
  await expect(entry).toHaveCount(0);
  await expect(page.getByTestId('button-load-config-102')).toBeVisible();
  expect(attempts).toBe(2);
});
