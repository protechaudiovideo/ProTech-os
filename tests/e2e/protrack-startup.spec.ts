import { expect, test, type Page } from '@playwright/test';
import { MODULES } from '../../shared/modules';

test.use({ viewport: { width: 393, height: 852 }, serviceWorkers: 'block' });

function gate() {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  return { pending, release };
}

// Hold individual responses open so request ordering and cache visibility can
// be tested independently of device speed, animation timing and network latency.
async function mockPackages(page: Page, baseURL: string) {
  const modules = MODULES.map(m => ({ ...m, level: 'manage' }));
  const user = { id: 'qa', name: 'Test user', email: 'qa@example.invalid', role: 'admin', isAdmin: true,
    access: Object.fromEntries(modules.map(m => [m.key, m.level])) };
  const state = {
    user, profileStatus: 200, profileReads: 0, activeReads: 0,
    profileDelay: Promise.resolve(), activeDelay: Promise.resolve(), name: 'Sample cable',
  };
  const data: Record<string, unknown> = {
    '/api/modules': modules, '/api/inbox/count': { open: 0 },
    '/api/notifications': { items: [], unread: 0 }, '/api/notifications/preferences': { categories: [] },
    '/api/protrack/packages/counts': { deployed: 1, processed: 0, canceled: 0 },
    '/api/protrack/packages/returns': { packages: [], canOpenReturn: false, canEdit: true },
    '/api/purchasing/returns': { items: [] }, '/api/purchasing/native-returns': { items: [] },
    '/api/protrack/email/settings': { lastEmailScan: null },
  };
  await page.route('**/*', async route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== new URL(baseURL).origin) return route.abort();
    if (!pathname.startsWith('/api/')) return route.continue();
    if (pathname === '/api/auth/state') return route.fulfill({ json: { user: state.user } });
    if (pathname === '/api/protrack/auth/user') {
      state.profileReads++;
      await state.profileDelay;
      return route.fulfill({ status: state.profileStatus, json: state.profileStatus === 200 ? state.user : { message: 'Forbidden' } });
    }
    if (pathname === '/api/protrack/packages/active') {
      state.activeReads++;
      await state.activeDelay;
      return route.fulfill({ json: [{
        id: 'pkg', name: state.name, trackingNumber: '55000000345', carrier: 'ups', status: 'in_transit',
        deliveryLocation: 'Warehouse', currentLocation: 'Sample', photos: [], labels: [], isArchived: false,
      }] });
    }
    return route.fulfill({ json: data[pathname] ?? [] });
  });
  return state;
}

for (const status of [200, 403]) {
  test(`Package Track starts the list in parallel and gates visibility on the profile (${status})`, async ({ page, baseURL }) => {
    const state = await mockPackages(page, baseURL!);
    const profile = gate();
    state.profileDelay = profile.pending;
    state.profileStatus = status;
    try {
      await page.goto('/protrack');
      await expect.poll(() => [state.profileReads, state.activeReads]).toEqual([1, 1]);
      await expect(page.getByTestId('card-package-pkg')).toHaveCount(0);
      await expect(page.getByTestId('button-add-package')).toHaveCount(0);
    } finally {
      profile.release();
    }
    if (status === 403) {
      await expect(page.getByTestId('text-protrack-no-access')).toBeVisible();
      await expect(page.getByText(state.name)).toHaveCount(0);
      await expect(page.getByTestId('button-add-package')).toHaveCount(0);
    } else {
      await expect(page.getByTestId('text-package-name-pkg')).toHaveText(state.name);
      expect(state.activeReads).toBe(1);
    }
  });
}

for (const changedUser of [false, true]) {
  test(`Package Track refreshes on return and ${changedUser ? 'isolates a new account' : 'keeps existing cards visible'}`, async ({ page, baseURL }) => {
    if (changedUser) await page.clock.install();
    const state = await mockPackages(page, baseURL!);
    await page.goto('/more');
    const link = page.getByTestId('more-module-protrack');
    const name = page.getByTestId('text-package-name-pkg');
    await link.click();
    await expect(name).toHaveText('Sample cable');
    await page.goBack();
    await expect(link).toBeVisible();
    if (changedUser) {
      // A different account signed in on another tab. Refresh the OS session
      // on focus after its one-minute freshness interval, without a page reload.
      state.user = { ...state.user, id: 'other', email: 'other@example.invalid' };
      await page.clock.fastForward(65_000);
      await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
      await expect(page.getByTestId('more-account')).toContainText(state.user.email);
    }
    const refresh = gate();
    state.activeDelay = refresh.pending;
    state.name = 'Updated cable';
    try {
      await link.click();
      await expect.poll(() => state.activeReads).toBe(2);
      await expect(page.getByTestId('button-add-package')).toBeVisible();
      if (changedUser) {
        expect(state.profileReads).toBeGreaterThan(1);
        await expect(name).toHaveCount(0);
      } else {
        await expect(name).toBeVisible();
        await expect(name).toHaveText('Sample cable');
      }
    } finally {
      refresh.release();
    }
    await expect(name).toHaveText('Updated cable');
    expect(state.activeReads).toBe(2);
  });
}

test('opening Returns directly skips the active shipment list', async ({ page, baseURL }) => {
  const state = await mockPackages(page, baseURL!);
  await page.goto('/protrack/returns');
  await expect(page.getByTestId('text-no-return-packages')).toBeVisible();
  expect(state.activeReads).toBe(0);
});
