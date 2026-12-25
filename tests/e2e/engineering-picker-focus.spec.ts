import { expect, test } from '@playwright/test';
import { login } from './login';

test('Ask Engineering lets a keyboard attach and remove a job photo without sending', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const job = { id: 'd5a4e20d-c475-4473-a90e-3cda060a8b36', name: 'Media room', status: 'active' };
  const thumb = '/api/photos/rack/image/thumb';
  await page.route('**/api/crm/projects/' + job.id, route => route.fulfill({ json: job }));
  await page.route('**/api/engineering/field/' + job.id, route => route.fulfill({ json: { name: job.name, turns: [] } }));
  await page.route('**/api/photos?*', route => route.fulfill({
    json: { photos: [{ id: 'rack', caption: 'Rack', urls: { thumb } }], total: 1 },
  }));
  await page.route('**' + thumb, route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"/>',
  }));
  await page.goto('/projects/' + job.id);
  await page.getByTestId('ask-engineering').click();
  const dialog = page.getByTestId('engineering-conversation');
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  await button('Job photos').click();
  const attach = button('Attach Rack');
  await expect(attach).toBeVisible();
  // WebKit skips implicit button tab stops. Exercise both directions without focusing the thumbnails directly.
  await button('Library').press('Tab');
  await expect(attach).toBeFocused();
  await page.keyboard.press('Space');
  await expect(attach).toHaveAttribute('aria-pressed', 'true');
  await button('Camera').press('Shift+Tab');
  await expect(button('Remove photo 1')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(attach).toHaveAttribute('aria-pressed', 'false');
  await expect(button('Remove photo 1')).toHaveCount(0);
});
