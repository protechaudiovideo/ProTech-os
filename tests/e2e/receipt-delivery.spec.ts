import { expect, test } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('payment detail distinguishes a settled payment from an uncertain receipt email', async ({ page, isMobile }, info) => {
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  try {
    await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await login(page, 'admin@e2e.test');
    const [payment] = (await db.query(`
      with buyer as (insert into core.customers(display_name) values ('Taylor Example') returning id)
      insert into core.payments(customer_id,method,provider,status,amount_cents,applied_cents,fee_cents,
        provider_ref,settled_at,receipt_state,receipt_detail)
      select id,'ach','stripe','succeeded',24000,24000,200,gen_random_uuid()::text,now(),'held','The email service refused it (0).' from buyer
      returning id`)).rows;
    await page.goto('/payments?payment=' + payment.id);
    const detail = page.getByTestId('payment-detail');
    await expect(detail).toContainText('Check the email provider');
    await expect(detail).not.toContainText('Receipt emailed.');
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.BILLING_SHOTS) await page.screenshot({
      path: `${process.env.BILLING_SHOTS}/${info.project.name}-receipt-delivery.png`, animations: 'disabled',
    });
    await db.query(`insert into core.payment_receipts(payment_id, phase, state, started_at, finished_at, provider_id, detail)
      values ($1,'processing','uncertain',now()-interval '1 day',now()-interval '1 day',null,'Check the email provider before sending another copy. No automatic retry.'),
             ($1,'paid','sent',now(),now(),'private-evidence',null)`, [payment.id]);
    await page.reload();
    await expect(detail.getByTestId('receipt-processing')).toContainText('Email status unknown');
    await expect(detail.getByTestId('receipt-paid')).toContainText('provider accepted');
    await expect(detail).not.toContainText('private-evidence');
    await expect(detail.getByRole('button', { name: /resend/i })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  } finally {
    await db.end();
  }
});
