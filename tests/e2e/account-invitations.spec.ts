import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block', viewport: { width: 375, height: 812 } });

const token = 'example-invitation-only-0123456789';
const recipient = { name: 'Example Invitee', email: 'invitee@example.invalid' };
const role = { id: 'f52318bd-a7af-4aad-b18d-4c9f8541c5ad', name: 'Project Manager', permissions: { projects: 'manage', inventory: 'edit' } };
const admin = { id: 'admin', name: 'Example Admin', role: 'Admin', isAdmin: true, access: {} };

for (const authMethod of ['google', 'password'] as const) {
  test(`mobile admin sends a ${authMethod}-only invite and the recipient gets just that method`, async ({ page, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    const link = `${origin}/account/${token}`;
    const invitation = { ...recipient, authMethod, purpose: 'invite' };
    const posts: unknown[] = [];
    let signedIn = true;
    let googleEnabled = true;
    await page.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      const path = url.pathname;
      if (request.isNavigationRequest() && (path === '/mock-provider' || path === '/')) {
        return route.fulfill({ contentType: 'text/html', body: 'Mock destination' });
      }
      if (!path.startsWith('/api/')) return route.continue();
      if (request.method() === 'POST') {
        posts.push({ path, body: request.postDataJSON() });
        if (path === '/api/admin/users') {
          const delivery = authMethod === 'google'
            ? { delivery: 'sent' }
            : { delivery: 'held', deliveryMessage: 'No email was sent.', link };
          return route.fulfill({ status: 201, json: { id: 'invitee', purpose: 'invite', ...delivery } });
        }
        // Simulate the two destinations locally. Never visit a real OAuth provider.
        if (path === '/api/auth/google/invite') return route.fulfill({ json: { url: origin + '/mock-provider' } });
        if (path === `/api/auth/link/${token}`) return route.fulfill({ json: { ok: true } });
        return route.abort();
      }
      const fixtures: Record<string, unknown> = {
        '/api/auth/state': { user: signedIn ? admin : null, googleEnabled, needsSetup: false },
        '/api/admin/roles': [role],
        '/api/admin/users': posts.length ? [{
          ...invitation, id: 'invitee', roleId: role.id, isActive: true, overrides: {}, inviteStatus: 'pending',
        }] : [],
        [`/api/auth/link/${token}`]: invitation,
        '/api/notifications': { items: [], unread: 0 },
      };
      return route.fulfill({ json: fixtures[path] ?? [] });
    });
    await page.goto('/admin/users');
    await page.getByTestId('button-invite').click();
    await page.getByTestId('input-invite-name').fill(recipient.name);
    await page.getByTestId('input-invite-email').fill(recipient.email);
    const submit = page.getByTestId('button-send-invite');
    await expect(submit).toBeDisabled();
    await page.getByTestId('select-invite-role').click();
    await page.getByRole('option', { name: role.name }).click();
    const access = page.getByText('Review access by app');
    await access.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Projects', { exact: true })).toBeVisible();
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await access.click();
    await expect(page.getByTestId('invite-google')).toBeChecked();
    if (authMethod === 'password') await page.getByTestId('invite-password').click();
    await expect(page.getByTestId(`invite-${authMethod}`)).toBeChecked();
    await submit.click();
    if (authMethod === 'google') {
      const row = page.getByTestId(`row-user-${recipient.email}`);
      await expect(row).toContainText('Pending');
      await expect(row).toContainText('Google only');
      await expect(page.getByTestId('input-invite-link')).toHaveCount(0);
    } else {
      await expect(page.getByTestId('invite-delivery-status')).toHaveText('No email was sent.');
      await expect(page.getByTestId('input-invite-link')).toHaveValue(link);
    }
    expect(posts).toEqual([{ path: '/api/admin/users', body: { ...recipient, roleId: role.id, authMethod, sendEmail: true } }]);

    signedIn = false;
    await page.goto(link);
    await expect(page.getByText(recipient.email, { exact: false })).toBeVisible();
    await expect(page.getByTestId('button-google')).toHaveCount(0);
    if (authMethod === 'google') {
      await expect(page.locator('input[type="password"]')).toHaveCount(0);
      await page.getByTestId('button-accept-google').click();
      await expect(page).toHaveURL(origin + '/mock-provider');
      expect(posts.slice(1)).toEqual([{ path: '/api/auth/google/invite', body: { token } }]);

      googleEnabled = false;
      await page.goto(link);
      await expect(page.getByText(/Google sign-in is unavailable/)).toBeVisible();
      await expect(page.locator('input[type="password"]')).toHaveCount(0);
      await expect(page.getByTestId('button-accept-google')).toHaveCount(0);
    } else {
      await expect(page.getByTestId('button-accept-google')).toHaveCount(0);
      const password = 'local fixture only!';
      await page.getByTestId('input-new-password').fill(password);
      await page.getByTestId('input-confirm-password').fill(password);
      await page.getByTestId('button-set-password').click();
      await expect(page).toHaveURL(origin + '/');
      expect(posts.slice(1)).toEqual([{ path: `/api/auth/link/${token}`, body: { password } }]);
    }
  });
}

test('deactivated users offer reactivation only until restored', async ({ page }) => {
  let active = false;
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'PATCH' && path === '/api/admin/users/former') {
      expect(request.postDataJSON()).toEqual({ isActive: true });
      active = true;
      return route.fulfill({ json: { ok: true } });
    }
    const fixtures: Record<string, unknown> = {
      '/api/auth/state': { user: admin, needsSetup: false },
      '/api/admin/roles': [role],
      '/api/admin/users': [{ ...recipient, id: 'former', roleId: role.id, isActive: active, overrides: {}, googleLinked: true }],
      '/api/notifications': { items: [], unread: 0 },
    };
    return route.fulfill({ json: fixtures[path] ?? [] });
  });
  await page.goto('/admin/users');
  const row = page.getByTestId(`row-user-${recipient.email}`);
  const toggle = page.getByRole('button', { name: 'Show 1 deactivated' });
  await expect(toggle).toBeVisible();
  await expect(row).toHaveCount(0);
  await toggle.click();
  await expect(row.getByRole('combobox')).toBeDisabled();
  await row.getByRole('button', { name: 'More' }).click();
  await expect(page.getByRole('menuitem')).toHaveCount(1);
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('menuitem', { name: 'Reactivate' }).click();
  await expect(row.getByRole('combobox')).toBeEnabled();
  await row.getByRole('button', { name: 'More' }).click();
  await expect(page.getByRole('menuitem', { name: 'Custom access' })).toBeVisible();
});
