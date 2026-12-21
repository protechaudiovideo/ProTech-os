import { test, expect } from '@playwright/test';
import { login } from './login';

test('payment settings separate Stripe from email and require typed LIVE confirmation', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/payments');
  const settings = page.getByTestId('section-payment-settings');
  await expect(settings).toBeVisible();
  await expect(settings).toContainText('This switch leaves email delivery unchanged.');
  await expect(settings).toContainText('it is off, so they are held');
  await settings.evaluate(el => el.scrollIntoView({ block: 'start' }));
  await page.evaluate(() => document.fonts.ready);
  if (process.env.PAYMENT_SHOTS) await page.screenshot({path: process.env.PAYMENT_SHOTS + '-' + info.project.name + '.png', animations:'disabled'});
  await page.getByTestId('switch-live-payments').click();
  await expect(page.getByTestId('button-confirm-live')).toBeDisabled();
  await page.getByTestId('input-live-confirm').fill('LIVE');
  await expect(page.getByTestId('button-confirm-live')).toBeEnabled();
  await page.getByRole('button', {name:'Cancel'}).click();
  await expect(page.getByTestId('switch-live-payments')).not.toBeChecked();
});
