// Simulated failures only. Keep the signed-in OS available while a module fails.
import { expect, test } from '@playwright/test';
import { MODULES } from '../../shared/modules';


test.beforeEach(async ({ page }) => {
  const modules = MODULES.map((m) => ({ ...m, level: 'manage' }));
  const user = { id: 'qa', name: 'Test User', email: 'qa@example.invalid', role: 'admin', roleName: 'Admin', isAdmin: true,
    access: Object.fromEntries(modules.map((m) => [m.key, m.level])) };
  const api = new Map<string, unknown>([
    ['/api/auth/state', { user }], ['/api/modules', modules], ['/api/inbox/count', { open: 0 }],
    ['/api/notifications', { items: [], unread: 0 }], ['/api/notifications/preferences', { categories: [] }],
  ]);
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    return api.has(path) ? route.fulfill({ json: api.get(path) })
      : route.fulfill({ status: 403, json: { error: 'Synthetic refusal' } });
  });
});

test.describe('without a worker', () => {
  test.use({ serviceWorkers: 'block' });

  test('losing a page bundle preserves navigation and allows a deliberate reload', async ({ page }) => {
    // loadApp retries a rejected import on the next visit. Simulate an outage
    // through Back and Forward, then restore the bundle for the explicit reload.
    const driveBundle = /\/assets\/DriveApp-[^/]+\.js$/;
    await page.route(driveBundle, route => route.abort('failed'));
    await page.goto('/');
    const files = page.locator('main a[href="/files"]:visible').first();
    await files.click();
    const recovery = page.getByTestId('page-recovery');
    await expect(recovery).toBeVisible();
    await expect(page.locator('[data-shell-main]')).toContainText('Reload page');
    await recovery.getByRole('button', { name: 'Back' }).click();
    await expect(files).toBeVisible();
    await page.goForward();
    await expect(recovery).toBeVisible();
    const tab = recovery.getByRole('link', { name: 'Open in new tab' });
    await expect(tab).toHaveAttribute('target', '_blank');
    const started = await page.evaluate(() => performance.timeOrigin);
    page.once('dialog', dialog => dialog.dismiss());
    await recovery.getByRole('button', { name: 'Reload page' }).click();
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(started);
    await expect(recovery).toBeVisible();
    await page.unroute(driveBundle);
    page.once('dialog', dialog => dialog.accept());
    await recovery.getByRole('button', { name: 'Reload page' }).click();
    await expect(page.getByTestId('input-drive-search')).toBeVisible();
    await expect(recovery).toHaveCount(0);
  });

  test('failed inbox reads are distinct from an empty inbox and can recover', async ({ page }) => {
    await page.goto('/inbox');
    await expect(page.getByTestId('text-inbox-empty')).toHaveCount(0);
    await page.getByRole('alert').getByText('Try again').waitFor();
    await page.route('**/api/inbox', route => route.fulfill({ json: { items: [], groups: [], open: 0 } }));
    await page.getByRole('alert').getByText('Try again').click();
    await expect(page.getByTestId('text-inbox-empty')).toBeVisible();
  });

  test('an events error object cannot crash Auto SMS', async ({ page }) => {
    await page.goto('/auto-sms');
    const main = page.locator('[data-shell-main]');
    const events = main.getByRole('alert').filter({ hasText: 'access to events' });
    await expect(events).toBeVisible();
    await page.route('**/api/autosms/events?*', route => route.fulfill({ json: [] }));
    await events.getByText('Try again').click();
    await expect(events).toHaveCount(0);
    await expect(page.getByTestId('input-search-events')).toBeVisible();
    await expect(page.getByTestId('page-recovery')).toHaveCount(0);
  });

  test('a missing startup bundle leaves a working reload link', async ({ page }) => {
    // WebKit can ask again after an unsuccessful preload. Keep the entry
    // unavailable until the real recovery link has appeared.
    const entry = /\/assets\/index-[^/]+\.js$/;
    await page.route(entry, route => route.abort('failed'));
    await page.goto('/inbox');
    const reload = page.getByRole('link', { name: 'Reload page' });
    await expect(reload).toBeVisible({ timeout: 12_000 });
    await page.unroute(entry);
    await reload.click();
    await expect(page.getByTestId('text-page-title')).toHaveText('Inbox');
  });

  test('a changed build reports only a module and safe categories', async ({ page }) => {
    await page.goto('/');
    await page.route('**/', r => r.fulfill({ contentType: 'text/html', body: '<meta name="protech-build" content="' + '0'.repeat(64) + '">' }));
    await page.route(/\/assets\/DriveApp-[^/]+\.js$/, r => r.abort());
    const report = page.waitForRequest('**/api/page-failures');
    await page.locator('main a[href="/files"]:visible').first().click();
    await expect(page.getByText('A newer version is available')).toBeVisible();
    expect((await report).postDataJSON()).toEqual({ kind: 'asset', module: 'drive', version: 'changed' });
  });
});

test('a tab can open an old page after deployment without a reload or losing a draft', async ({ page, context }) => {
  test.setTimeout(60000);
  let missing = 0;
  await context.route(/\/assets\/DriveApp-[^/]+\.js$/, route => {
    missing++;
    return route.fulfill({ status: 404, contentType: 'text/html', body: 'Not found' });
  });
  await page.goto('/');
  const files = page.locator('main a[href="/files"]:visible').first();
  await expect(files).toBeVisible();
  // NODE_ENV=test disables main.tsx's production registration.
  await page.evaluate(() => navigator.serviceWorker.register('/sw.js').then(() => undefined));
  await page.evaluate(() => {
    const field = document.createElement('textarea');
    field.id = 'pending-note';
    document.body.appendChild(field);
  });
  const draft = page.locator('#pending-note');
  await draft.fill('Unfinished site notes');
  const start = await page.evaluate(() => performance.timeOrigin);
  await expect.poll(() => page.evaluate(async () => {
    const id = document.querySelector<HTMLMetaElement>('meta[name="protech-build"]')?.content;
    return !!navigator.serviceWorker.controller && !!await caches.match('/assets/pages-' + id + '.gz');
  }), { timeout: 30000 }).toBe(true);
  await files.click();
  await expect(page.getByTestId('input-drive-search')).toBeVisible();
  expect(missing).toBeGreaterThan(0);
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(start);
  await expect(draft).toHaveValue('Unfinished site notes');
  // A second lazy dependency goes missing while a real controlled input is in use.
  const search = page.getByTestId('input-drive-search');
  await search.fill('Living room speakers');
  const stylesheet = await page.evaluate(async () => {
    const key = (await caches.keys()).find(k => k.startsWith('protech-pages-'))!;
    const requests = await (await caches.open(key)).keys();
    return requests.find(r => r.url.endsWith('.css') && !document.querySelector('link[href="' + new URL(r.url).pathname + '"]'))!.url;
  });
  let styleMiss = false;
  await context.route(stylesheet, route => {
    styleMiss = true;
    return route.fulfill({ status: 404 });
  });
  await page.addStyleTag({ url: stylesheet });
  expect(styleMiss).toBe(true);
  await expect(search).toHaveValue('Living room speakers');
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(start);
  expect(await page.evaluate(async () => {
    const keys = (await caches.keys()).filter(k => k.startsWith('protech-pages-'));
    const entries = await Promise.all(keys.map(async k => (await caches.open(k)).keys()));
    return entries.flat().every(req => /^\/assets\/[\w.-]+\.(js|css|gz)$/.test(new URL(req.url).pathname));
  })).toBe(true);
});
