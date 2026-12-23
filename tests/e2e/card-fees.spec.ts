import { expect, test } from '@playwright/test';
import { login } from './login';

test('finance sees the saved card setting separately from what clients pay', async ({ page, isMobile }, info) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 1000 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const endpoint = '/api/money/payments/settings';
  const original = await (await page.request.get(endpoint)).json();
  expect(original.stripe.mode === 'off' || original.stripe.fake).toBe(true);
  expect(original.settings.livePayments).toBe(false);
  const { livePayments: _live, ...settings } = original.settings;
  const save = async (data: object) => {
    const result = await page.request.put(endpoint, { headers: { Origin: new URL(page.url()).origin }, data });
    expect(result.status()).toBe(200);
  };
  try {
    for (const enabled of [false, true]) {
      await save({ ...settings, cardFeeEnabled: enabled, cardFeePercent: 3 });
      await page.goto('/payments');
      const amount = page.locator('#ps-co');
      await expect(amount).toBeVisible();
      await amount.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await page.evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
      if (process.env.FEE_SHOTS) await page.screenshot({
        path: process.env.FEE_SHOTS + '/' + info.project.name + (enabled ? '-card-configured.png' : '-card-disabled.png'),
        animations: 'disabled',
      });
      const fee = page.getByTestId('card-fee-status');
      await expect(fee).toContainText('0% for clients');
      await expect(fee).toContainText(enabled ? 'On · 3%' : 'Off · 3%');
      await expect(page.getByTestId('switch-card-fee')).toHaveCount(0);
      await expect(page.getByTestId('input-card-fee')).toHaveCount(0);
      if (enabled) await expect(fee).toContainText(original.stripe.fake ? 'Simulated credit card' : 'cannot verify');
      const [saveResponse] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === 'PUT'),
        page.getByTestId('button-save-payment-settings').click(),
      ]);
      expect(saveResponse.status()).toBe(200);
      const data = saveResponse.request().postDataJSON();
      for (const key of ['livePayments', 'cardFeePercent', 'cardFeeEnabled']) expect(data).not.toHaveProperty(key);
      const saved = (await (await page.request.get(endpoint)).json()).settings;
      expect(saved).toMatchObject({ cardFeeEnabled: enabled, cardFeePercent: 3, livePayments: false });
    }
  } finally {
    await save(settings);
  }
});
