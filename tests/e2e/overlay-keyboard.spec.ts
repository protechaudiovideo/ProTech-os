import { expect, test } from '@playwright/test';
import { login } from './login';

test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 320, height: 700 } : { width: 1440, height: 900 });
  await login(page, 'admin@e2e.test');
  const origin = new URL(page.url()).origin;
  await page.route('**/*', route => {
    const r = route.request();
    return r.method() === 'GET' && new URL(r.url()).origin === origin ? route.continue() : route.abort();
  });
});

test('a controlled policy sheet takes focus and returns it to the opening row', async ({ page, isMobile }) => {
  await page.goto('/onboarding/policies');
  const trigger = page.getByTestId('row-policy-acceptable-tech-use');
  await trigger.focus();
  await page.keyboard.press('Enter');
  const sheet = page.getByTestId('sheet-policy');
  await expect(sheet).toBeVisible();
  await expect.poll(() => sheet.evaluate(node => node.contains(document.activeElement))).toBe(true);
  if (isMobile) {
    await expect(sheet.getByRole('heading', { name: 'Acceptable technology use' })).toBeFocused();
  }
  await sheet.getByRole('textbox', { name: 'Policy text' }).focus();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('a tabbed field clears the dialog footer and Escape returns to Add equipment', async ({ page }) => {
  await page.route('**/api/service/sites/keyboard', route => route.fulfill({ json: {
    site: { id: 'keyboard', name: 'Sample room' }, customerName: 'Test client',
    equipment: [], jobs: [], tickets: [], unifi: { state: 'no_host', label: 'No host' },
    plan: null, permissions: { works: true, runs: false },
  } }));
  await page.goto('/service/sites/keyboard');
  const trigger = page.getByTestId('button-add-equipment');
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Add equipment' });
  await expect(dialog).toBeVisible();
  await dialog.locator('#eq-topic').focus();
  await page.keyboard.press('Tab');
  const guide = dialog.getByLabel('Public manufacturer guide for this model');
  await expect(guide).toBeFocused();
  // The field can be inside the viewport while its bottom edge sits under the footer.
  await expect.poll(() => guide.evaluate(element => {
    const box = element.getBoundingClientRect();
    return [box.top + 1, box.bottom - 1].every(y =>
      element.contains(document.elementFromPoint(box.left + box.width / 2, y)));
  })).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});
