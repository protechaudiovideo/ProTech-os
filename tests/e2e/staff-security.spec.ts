import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { hashPassword } from '../../server/auth/password';
import { totp } from '../../server/auth/totp';

test('an existing staff member rotates, enrolls, signs back in and replaces a lost phone', async ({ page }) => {
  const email = randomUUID() + '@e2e.test';
  const password = 'long legacy password';
  const next = 'my new long password!';
  const client = new pg.Client({connectionString:E2E_DB});
  await client.connect();
  try {
    await client.query(`insert into core.users (email,name,password_hash,role_id)
      select $1,'Rotation test',$2,id from core.roles where key='technician'`,[email, await hashPassword(password)]);
  } finally { await client.end(); }

  const el = (id: string) => page.getByTestId(id);
  const login = async (pw: string) => {
    await page.goto('/login');
    await el('input-email').fill(email);
    await el('input-password').fill(pw);
    await el('button-sign-in').click();
    await expect(el('input-mfa-code')).toBeVisible();
    expect((await page.request.get('/api/auth/me')).status()).toBe(401);
  };
  const enroll = async () => {
    const key = await el('mfa-secret').innerText();
    await el('input-mfa-code').fill(totp(key, Math.floor(Date.now()/30000)));
    await el('button-verify-mfa').click();
    const codes = el('mfa-recovery-codes').locator('li');
    await expect(codes).toHaveCount(8);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    const backup = await codes.first().innerText();
    await el('button-continue-mfa').click();
    await expect(el('grid-modules')).toBeVisible();
    return backup;
  };
  await login(password);
  await el('input-new-password').fill(next);
  await el('input-confirm-password').fill(next);
  const backup = await enroll();
  await page.request.post('/api/auth/logout');
  await login(next);
  await expect(el('input-new-password')).toHaveCount(0);
  await el('button-use-recovery').click();
  await el('checkbox-replace-authenticator').check();
  await el('input-mfa-code').fill(backup);
  await el('button-verify-mfa').click();
  await expect(el('mfa-secret')).toBeVisible();
  expect((await page.request.get('/api/auth/me')).status()).toBe(401);
  expect(await enroll()).not.toEqual(backup);
});
