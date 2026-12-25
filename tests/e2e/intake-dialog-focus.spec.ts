import { expect, test } from '@playwright/test';
import { login } from './login';

// WebKit can skip buttons with implicit tab stops. Test real key presses so a
// modal cannot send focus to the CRM search or another field behind it.
test('New intake keeps keyboard focus inside the dialog and returns it to New', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  const site = { id: 'da070b2e-1764-43be-89b1-86e7d741fa53', name: 'Pine Cottage', customerId: null, customerName: null, pct: 0 };
  await page.route('**/api/intake/intakes', route => route.fulfill({ json: [site] }));
  await page.route(`**/api/intake/intakes/${site.id}`, route => route.fulfill({ json: { ...site, version: 1, answers: {}, secretsHidden: false } }));
  await page.goto('/intake');
  await expect(page.getByTestId('input-project_name')).toBeVisible();
  if (isMobile) {
    await page.getByRole('button', { name: 'Sections', exact: true }).click();
  } else {
    await page.getByTestId('question-scope_breadth').evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  }

  const trigger = page.getByTestId('button-intake-new');
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'New intake' });
  const name = dialog.getByTestId('input-intake-name');
  const close = dialog.getByRole('button', { name: 'Close', exact: true });
  await expect(name).toBeFocused();
  await name.fill('Garden room');
  for (const next of [dialog.getByRole('button', { name: 'Cancel' }), dialog.getByTestId('button-intake-confirm'), close, name]) {
    await page.keyboard.press('Tab');
    await expect(next).toBeFocused();
  }
  await page.keyboard.press('Shift+Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(trigger).toBeInViewport();
});
