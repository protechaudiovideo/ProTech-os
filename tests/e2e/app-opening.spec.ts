import { expect, test, type Page } from '@playwright/test';
import { MODULES } from '../../shared/modules';

test.use({ viewport: { width: 393, height: 852 }, serviceWorkers: 'block' });

async function mockOpening(page: Page, baseURL: string, heldPath?: string) {
  const modules = MODULES.map(m => ({ ...m, level: 'manage' }));
  const user = { id: 'qa', name: 'Tester', email: 'tester@example.invalid', role: 'admin', isAdmin: true,
    access: Object.fromEntries(modules.map(m => [m.key, m.level])) };
  const data: Record<string, unknown> = {
    '/api/auth/state': { user }, '/api/modules': modules, '/api/inbox/count': { open: 0 },
    '/api/notifications': { items: [], unread: 0 }, '/api/notifications/preferences': { categories: [] },
    '/api/protrack/auth/user': user, '/api/protrack/packages/counts': { deployed: 0, processed: 0, canceled: 0 },
    '/api/protrack/email/settings': { lastEmailScan: null },
    '/api/inventory/auth/me': { user }, '/api/inventory/locations': [{ id: 'wh', slug: 'warehouse', name: 'Warehouse', type: 'warehouse' }],
    '/api/timeclock/auth/me': { id: 'qa', role: 'technician', username: 'qa', firstName: 'Test', lastName: 'User' },
    '/api/timeclock/time-entries/active': null, '/api/timeclock/settings/require-project': { requireProject: true },
    '/api/projects/auth/user': user, '/api/projects/settings/features': {},
  };
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let requested = false;
  await page.route('**/*', async route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== new URL(baseURL).origin) return route.abort();
    if (!pathname.startsWith('/api/')) return route.continue();
    if (pathname === heldPath) {
      requested = true;
      await pending;
    }
    return route.fulfill({ json: pathname in data ? data[pathname] : [] });
  });
  return { release, requested: () => requested };
}

for (const [path, request, app, icon, ready] of [
  ['/protrack', '/api/protrack/auth/user', 'Package Track', 'package', 'button-add-package'],
  ['/inventory', '/api/inventory/auth/me', 'Inventory', 'boxes', 'input-mobile-search'],
  ['/timeclock', '/api/timeclock/auth/me', 'Timeclock', 'clock', 'card-clock-in'],
  // The app icon is available even before session and module data arrive.
  ['/jobs', '/api/auth/state', 'Projects', 'folder-kanban', 'input-search-projects'],
] as const) {
  test(`${app} displays one branded loading status during a slow opening`, async ({ page, baseURL }) => {
    const gate = await mockOpening(page, baseURL!, request);
    try {
      await page.goto(path);
      await expect.poll(gate.requested).toBe(true);
      const status = page.getByRole('status', { name: 'Loading ' + app, exact: true });
      await expect(status).toBeVisible();
      await expect(page.locator('[data-app-opening]:visible')).toHaveCount(1);
      await expect(status).toContainText('Loading');
      await expect(status.locator('svg.lucide-' + icon)).toBeVisible();
      const ring = status.locator('[data-loading-ring]');
      await expect(ring).toBeVisible();
      if (path === '/protrack') {
        const moving = () => ring.evaluate(el => el.getAnimations({ subtree: true }).some(a => a.playState === 'running'));
        await expect.poll(moving).toBe(true);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await expect.poll(moving).toBe(false);
        await expect(status).toBeVisible();
      }
    } finally {
      gate.release();
    }
    await expect(page.getByTestId(ready)).toBeVisible();
    await expect(page.locator('[data-app-opening]')).toHaveCount(0);
  });
}

test('a fast Apps page never paints a loading screen', async ({ page, baseURL }) => {
  await mockOpening(page, baseURL!);
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      for (const el of document.querySelectorAll('[data-app-opening]')) {
        const style = getComputedStyle(el);
        if (el.getClientRects().length && style.visibility === 'visible' && Number(style.opacity) > 0) {
          document.documentElement.setAttribute('data-opening-flash', '');
          observer.disconnect();
          break;
        }
      }
    });
    observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
  });
  await page.goto('/more');
  await expect(page.getByTestId('page-more')).toBeVisible();
  await expect(page.locator('[data-app-opening]')).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveAttribute('data-opening-flash', '');
});
