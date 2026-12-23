import { expect, test } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('a new invoice shows the same bank and card terms on checkout and the printable invoice', async ({ page, isMobile }, info) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 1000 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const shot = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.PAYMENT_TERMS_SHOTS) {
      await page.screenshot({
        path: process.env.PAYMENT_TERMS_SHOTS + '/' + info.project.name + '-' + name + '.png', animations: 'disabled',
        mask: [page.locator('p.break-all span')], maskColor: '#d4d4d4',
      });
    }
  };
  await page.goto('/payments');
  await expect(page.locator('#ps-terms')).toBeVisible();
  await page.locator('#ps-terms').evaluate(el => el.scrollIntoView({ block: 'center' }));
  await shot('payment-defaults');
  const defaults = await page.locator('#ps-terms').inputValue();
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  let path: string;
  try {
    const { rows } = await db.query<{ id: string }>(
      "insert into core.customers(display_name, first_name, email) values ('Example Home', 'Taylor', 'billing@example.test') returning id"
    );
    const issued = await page.request.post('/api/money/invoices', {
      headers: { Origin: new URL(page.url()).origin },
      data: { customerId: rows[0]!.id, kind: 'other', label: 'Theater installation', amountCents: 150000, send: 'none' },
    });
    expect(issued.status()).toBe(201);
    path = new URL((await issued.json()).payUrl).pathname;
  } finally { await db.end(); }
  await page.context().clearCookies();
  await page.goto(path);
  await expect(page.getByTestId('button-pay-ach')).toBeVisible();
  await expect(page.getByTestId('button-pay-card')).toBeVisible();
  await expect(page.getByText('Invoice invoice', { exact: true })).toHaveCount(0);
  const terms = page.getByTestId('text-terms');
  await terms.scrollIntoViewIfNeeded();
  const text = await terms.innerText();
  await shot('payment-terms');
  await page.goto(path + '/invoice');
  const print = page.getByTestId('printable-invoice');
  await expect(print).toContainText(text);
  const label = print.getByText('Balance due', { exact: true });
  expect(await label.evaluate(el => parseFloat(getComputedStyle(el).paddingRight))).toBeGreaterThanOrEqual(12);
  await print.getByText(text, { exact: true }).scrollIntoViewIfNeeded();
  await shot('print-terms');
  expect(text).toBe(defaults);
  expect(text).toMatch(/bank transfer .*ACH.*card/i);
  expect(text).not.toMatch(/check/i);
  await expect(print).not.toContainText('by check');
});
