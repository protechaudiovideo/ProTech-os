import { test, expect } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('an administrator verifies an uncertain provider response before another copy is possible', async ({ page, isMobile }, info) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 1000 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  let id: string;
  try {
    const { rows } = await db.query<{ id: string }>(
      "insert into core.customers(display_name, first_name, email) values ('Example Home', 'Taylor', 'review@example.test') returning id"
    );
    const issued = await page.request.post('/api/money/invoices', {
      headers: { Origin: new URL(page.url()).origin },
      data: { customerId: rows[0]!.id, kind: 'service', label: 'Speaker service', amountCents: 49000, send: 'none' },
    });
    expect(issued.status()).toBe(201);
    id = (await issued.json()).id;
    await db.query("update core.invoices set send_state='held', send_detail='The email service refused it (0).' where id=$1", [id]);
  } finally { await db.end(); }
  const shot = async (name: string) => {
    await expect(page.getByTestId('text-send-state')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.DELIVERY_SHOTS) {
      await page.screenshot({ path: process.env.DELIVERY_SHOTS + '/' + info.project.name + '-' + name + '.png', animations: 'disabled' });
    }
  };
  await page.goto('/invoices/' + id);
  await expect(page.getByTestId('button-send-invoice')).toHaveCount(0);
  await expect(page.getByTestId('button-mark-sent')).toHaveCount(0);
  await expect(page.getByTestId('text-send-state')).toContainText('Email delivery unconfirmed');
  await shot('uncertain');
  await page.getByTestId('button-verify-delivery').click();
  await page.locator('#delivery-outcome').selectOption('sent');
  const today = await page.locator('#delivery-date').getAttribute('max');
  await page.locator('#delivery-date').fill(today!);
  await page.locator('#delivery-note').fill('Confirmed delivered in the synthetic provider record.');
  await page.getByTestId('button-save-delivery').click();
  await expect(page.getByTestId('text-send-state')).toContainText('Sent');
  await page.reload();
  await expect(page.getByTestId('text-send-state')).toContainText('Sent');
  await shot('delivered');
  await page.getByText('Invoice actions', { exact: true }).click();
  await page.getByTestId('button-resend-invoice').click();
  await expect(page.getByRole('dialog')).toContainText('review@example.test');
  await expect(page.getByTestId('button-save-delivery')).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
});
