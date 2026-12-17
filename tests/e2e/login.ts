import { expect, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { newRecoveryCodes, recoveryHash } from '../../server/auth/totp';
import { E2E_USERS, PASSWORD } from './users';

// A fixture user can sign in many times in the same 30 seconds. Give each login
// a fresh single-use recovery code so the real TOTP replay check stays intact.
async function fixtureRecoveryCode(email: string) {
  if (!E2E_USERS.some(user => user.email === email)) throw new Error('Expected a seeded test account');
  const [code] = newRecoveryCodes();
  const client = new pg.Client({ connectionString: E2E_DB });
  await client.connect();
  try {
    const result = await client.query(
      `update core.mfa_factors f set recovery_hashes = array_append(f.recovery_hashes, $1)
       from core.users u where u.id = f.user_id and u.email = $2`,
      [recoveryHash(code), email],
    );
    expect(result.rowCount).toBe(1);
    return code;
  } finally {
    await client.end();
  }
}

export async function login(page: Page, email: string, password = PASSWORD) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(password);
  await page.getByTestId('button-sign-in').click();
  if (password !== PASSWORD) return; // The wrong-password test checks the error.
  await page.getByTestId('button-use-recovery').click();
  await page.getByTestId('input-mfa-code').fill(await fixtureRecoveryCode(email));
  await page.getByTestId('button-verify-mfa').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}
