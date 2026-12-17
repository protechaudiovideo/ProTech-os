import { expect, test, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const issuer = 'ProTech OS Demo';
const email = 'person@example.invalid';
const secret = 'JBSWY3DPEHPK3PXP';
const password = 'local sample password!';
const recoveryCodes = ['DEMO1-DEMO2-DEMO3-DEMO4', 'DEMO5-DEMO6-DEMO7-DEMO8'];
const token = 'a'.repeat(43);

async function mockAuth(page: Page, initial: 'setup' | 'login' | 'verify' = 'login') {
  let step: 'login' | 'setup' | 'enroll' | 'verify' | 'done' = initial;
  const posts: { path: string; body: unknown }[] = [];
  const reads: string[] = [];
  await page.route('**/api/**', route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (req.method() === 'GET') {
      reads.push(path + url.search);
      if (path === '/api/auth/state') {
        return route.fulfill({ json: {
          needsSetup: step === 'setup', user: null,
          challenge: step === 'verify' || step === 'enroll' ? {
            mode: step, email, issuer, passwordChangeRequired: step === 'verify',
            ...(step === 'enroll' && url.search === '?enroll=1' && { secret }),
          } : null,
        } });
      }
      if (path === '/api/auth/link/' + token) return route.fulfill({ json: { purpose: 'reset', email, name: 'Demo', authMethod: 'password' } });
    }
    if (req.method() === 'POST') {
      const body = req.postDataJSON();
      posts.push({ path, body });
      if (path === '/api/auth/logout') {
        step = 'login';
        return route.fulfill({ json: { ok: true } });
      }
      if (path === '/api/auth/mfa') {
        if (body.code === '000000') {
          step = 'login';
          return route.fulfill({ status: 401, json: { code: 'mfa_expired', error: 'Expired' } });
        }
        if (body.code === '111111') return route.fulfill({ status: 400, json: { error: 'Try another code.' } });
        if (!body.replaceAuthenticator) {
          const enrolled = step === 'enroll';
          step = 'done';
          return route.fulfill({ json: { ok: true, ...(enrolled && { recoveryCodes }) } });
        }
      }
      if (['/api/auth/login', '/api/auth/setup', '/api/auth/mfa', '/api/auth/link/' + token].includes(path)) {
        step = path === '/api/auth/login' ? 'verify' : 'enroll';
        return route.fulfill({ json: { mfaRequired: true } });
      }
    }
    return route.abort();
  });
  // No authenticated API calls or real provider needed after the final navigation.
  await page.route('**/', route => step === 'done' && route.request().isNavigationRequest()
    ? route.fulfill({ contentType: 'text/html', body: 'Signed in' }) : route.fallback());
  return { posts, reads };
}

test('password sign-in and recovery can require a password change and a replacement authenticator', async ({ page }) => {
  const { posts, reads } = await mockAuth(page);
  await page.clock.install();
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill('legacy');
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByText(issuer, { exact: false })).toBeVisible();
  await expect(page.getByTestId('mfa-secret')).toHaveCount(0);
  await page.getByTestId('button-use-recovery').click();
  await page.getByTestId('checkbox-replace-authenticator').check();
  await page.getByTestId('input-mfa-code').fill(recoveryCodes[0]);
  await page.getByTestId('input-new-password').fill('missing symbol');
  await page.getByTestId('input-confirm-password').fill('missing symbol');
  await page.getByTestId('button-verify-mfa').click();
  expect(posts).toHaveLength(1);
  await page.getByTestId('input-new-password').fill(password);
  await page.getByTestId('input-confirm-password').fill(password);
  await page.getByTestId('button-verify-mfa').click();
  await expect(page.getByTestId('mfa-secret')).toHaveText(secret);
  expect(posts.at(-1)).toEqual({ path: '/api/auth/mfa', body: { code: recoveryCodes[0], newPassword: password, replaceAuthenticator: true } });
  await expect(page.getByRole('link', { name: 'Open in authenticator app' })).toHaveAttribute('href',
    `otpauth://totp/ProTech%20OS%20Demo:person%40example.invalid?secret=${secret}&issuer=ProTech%20OS%20Demo`);
  await page.getByTestId('input-mfa-code').fill('012345');
  await page.getByTestId('button-verify-mfa').click();
  await expect(page.getByTestId('mfa-recovery-codes').getByRole('listitem')).toHaveText(recoveryCodes);
  await expect(page.getByTestId('mfa-secret')).toHaveCount(0);
  expect(posts.at(-1)).toEqual({ path: '/api/auth/mfa', body: { code: '012345' } });
  const count = reads.length;
  await page.clock.fastForward(120_000);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('mfa-recovery-codes')).toBeVisible();
  expect(reads).toHaveLength(count);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByTestId('button-continue-mfa').click();
  await expect(page.getByText('Signed in')).toBeVisible();
});

test('a pending password MFA challenge takes priority at root and on a link, and cancellation signs out', async ({ page }) => {
  const { posts, reads } = await mockAuth(page, 'verify');
  await page.goto('/');
  await expect(page.getByTestId('input-mfa-code')).toBeVisible();
  await page.goto('/account/' + token);
  await expect(page.getByTestId('input-mfa-code')).toBeVisible();
  expect(reads.every(path => path === '/api/auth/state')).toBe(true);
  await page.getByTestId('button-cancel-mfa').click();
  await expect(page.getByTestId('button-sign-in')).toBeVisible();
  expect(posts).toEqual([{ path: '/api/auth/logout', body: {} }]);
});

test('first admin setup requests a key and handles invalid and expired codes', async ({ page }) => {
  await mockAuth(page, 'setup');
  await page.goto('/setup');
  await page.getByTestId('input-token').fill('mock setup token');
  await page.getByTestId('input-name').fill('Demo');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(password);
  await page.getByTestId('button-setup').click();
  await expect(page.getByText(/sign in with your ProTech OS password/)).toBeVisible();
  await expect(page.getByTestId('mfa-secret')).toHaveText(secret);
  await page.getByTestId('input-mfa-code').fill('111111');
  await page.getByTestId('button-verify-mfa').click();
  await expect(page.getByTestId('text-error')).toHaveText('Try another code.');
  await page.getByTestId('input-mfa-code').fill('000000');
  await page.getByTestId('button-verify-mfa').click();
  await expect(page.getByText('Sign-in expired')).toBeVisible();
  await expect(page.getByTestId('mfa-secret')).toHaveCount(0);
  await page.getByRole('link', { name: 'Sign in again' }).click();
  await expect(page.getByTestId('button-sign-in')).toBeVisible();
});

test('resetting a password drops the link and loads the next verification step', async ({ page }) => {
  await mockAuth(page);
  await page.goto('/account/' + token);
  await page.getByTestId('input-new-password').fill(password);
  await page.getByTestId('input-confirm-password').fill(password);
  await page.getByTestId('button-set-password').click();
  await expect(page.getByTestId('mfa-secret')).toHaveText(secret);
  expect(page.url()).not.toContain(token);
});
