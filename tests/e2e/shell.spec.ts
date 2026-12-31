import { expect, test } from '@playwright/test';
import { totp } from '../../server/auth/totp';
import { DEFAULT_ROLES, MODULES } from '../../shared/modules';
import { E2E_USERS } from './users';
import { login } from './login';

/** The module keys a role can open (Origin and KGEAR are separate permissions). */
function roleModules(roleKey: string): string[] {
  const role = DEFAULT_ROLES.find((r) => r.key === roleKey)!;
  if (role.isAdmin) return MODULES.map((m) => m.key).sort();
  return MODULES.filter((m) => (role.permissions[m.key as keyof typeof role.permissions] ?? 'none') !== 'none').map((m) => m.key).sort();
}

/** What the home grid and the sidebar list: Origin and KGEAR are one "calculator" entry (plan 5.11). */
function expectedModules(roleKey: string): string[] {
  // Mission Control's retired entry redirects home for non-members.
  const keys = roleModules(roleKey).filter(key => key !== 'missioncontrol');
  const merged = keys.filter((k) => k !== 'origin' && k !== 'kgear');
  if (keys.length !== merged.length) merged.push('calculator');
  if (keys.includes('projects')) merged.push('conduit');
  return merged.sort();
}

// Phase 1 exit check: users with different roles log in and see only their modules.
for (const u of E2E_USERS) {
  test(`${u.role} sees only their modules`, async ({ page }) => {
    await login(page, u.email);
    await expect(page.getByTestId('grid-modules')).toBeVisible();
    const cards = await page.locator('[data-testid^="card-module-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('card-module-', '')));
    expect(cards.sort()).toEqual(expectedModules(u.role));

    // Server check, not just a hidden menu: a module outside the role is refused when typed in.
    const forbidden = MODULES.find((m) => !roleModules(u.role).includes(m.key));
    if (forbidden) {
      await page.goto(`/m/${forbidden.key}`);
      if (forbidden.key === 'missioncontrol') {
        await expect(page).toHaveURL(/\/$/);
        await expect(page.getByTestId('grid-modules')).toBeVisible();
      } else {
        await expect(page.getByTestId('text-not-found')).toBeVisible();
      }
    }
    const adminApi = await page.request.get('/api/admin/users');
    expect(adminApi.status()).toBe(u.role === 'admin' ? 200 : 403);
  });
}

test('the technician sidebar lists the same modules and Settings', async ({ page, isMobile }) => {
  test.skip(isMobile, 'The phone layout uses the home grid; the sidebar is a drawer.');
  await login(page, 'tech@e2e.test');
  await expect(page.locator('[data-testid^="nav-module-"]').first()).toBeVisible();
  const nav = await page.locator('[data-testid^="nav-module-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('nav-module-', '')));
  expect(nav.sort()).toEqual(expectedModules('technician'));
  await expect(page.getByTestId('nav-settings-hub')).toBeVisible();
  await expect(page.getByTestId('text-user-role')).toHaveText('Technician');
});

test('phone: the menu drawer closes after a link is tapped', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'On desktop the sidebar is not a drawer.');
  await login(page, 'tech@e2e.test');
  await page.getByTestId('button-sidebar-toggle').click();
  const link = page.locator('[data-testid^="nav-module-"]').first();
  await expect(link).toBeVisible();
  await link.click();
  await expect(link).toBeHidden();
});

test('a wrong password shows a plain message', async ({ page }) => {
  await login(page, 'tech@e2e.test', 'not the password');
  await expect(page.getByTestId('text-error')).toHaveText('Email or password is not right.');
});

test('an admin invites someone, who sets a password and enrolls their authenticator', async ({ page, browser, isMobile }) => {
  test.skip(isMobile, 'Covered on desktop.');
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/users');
  await page.getByTestId('button-invite').click();
  await page.getByTestId('input-invite-name').fill('Ivy Invitee');
  const email = `ivy-${Date.now()}@e2e.test`;
  await page.getByTestId('input-invite-email').fill(email);
  await page.getByTestId('select-invite-role').click();
  await page.getByRole('option', { name: 'Virtual Assistant' }).click();
  await page.getByTestId('invite-password').click();
  await page.getByTestId('button-send-invite').click();
  const link = await page.getByTestId('input-invite-link').inputValue();
  expect(link).toMatch(/\/account\/[A-Za-z0-9_-]{20,}$/);

  const other = await browser.newContext();
  const p2 = await other.newPage();
  await p2.goto(link);
  await p2.getByTestId('input-new-password').fill('ivy long password!');
  await p2.getByTestId('input-confirm-password').fill('ivy long password!');
  await p2.getByTestId('button-set-password').click();
  const secret = (await p2.getByTestId('mfa-secret').innerText()).replace(/\s/g, '');
  await p2.getByTestId('input-mfa-code').fill(totp(secret, Math.floor(Date.now() / 30_000)));
  await p2.getByTestId('button-verify-mfa').click();
  await expect(p2.getByTestId('mfa-recovery-codes')).toBeVisible();
  await p2.getByTestId('button-continue-mfa').click();
  await expect(p2.getByTestId('grid-modules')).toBeVisible();
  await expect(p2.getByTestId('card-module-crm')).toBeVisible();
  await expect(p2.getByTestId('card-module-balances')).toHaveCount(0);
  await other.close();
});

test('light and dark mode', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await expect(page.getByTestId('grid-modules')).toBeVisible();
  await page.getByTestId('button-theme').click();
  await page.getByRole('menuitemradio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/);
});
