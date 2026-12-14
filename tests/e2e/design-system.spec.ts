// The design system's phone navigation and showcase (D-45, docs/features/design-system.md UI-041..UI-047): the bottom
// tab bar on phones (not on desktop), tabs by role, the More screen, the /design page, and content that is never
// hidden behind the bar. Runs on both projects; phone-only checks skip on desktop.
//
// DS_SCREENSHOTS=1 also saves the screenshots for Ben (docs/design-system/screens/).
import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_ROLES, MODULES } from '../../shared/modules';
import { PASSWORD } from './users';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

/** The module entries a role sees (Origin and KGEAR are one calculator entry), as in shell.spec.ts. */
function expectedModules(roleKey: string): string[] {
  const role = DEFAULT_ROLES.find((r) => r.key === roleKey)!;
  const keys = role.isAdmin ? MODULES.map((m) => m.key) : MODULES.filter((m) => (role.permissions[m.key as keyof typeof role.permissions] ?? 'none') !== 'none').map((m) => m.key);
  const merged = keys.filter((k) => k !== 'origin' && k !== 'kgear');
  if (keys.length !== merged.length) merged.push('calculator');
  return merged.sort();
}

const tabKeys = (page: Page) => page.getByTestId('bottom-tab-bar').locator('[data-testid^="tabbar-"]:not([data-testid^="tabbar-count-"])')
  .evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('tabbar-', '')));

/** Scrolls to the very end and returns how far the element's bottom is above the top of the bar (and the + button). */
async function clearanceAtEnd(page: Page, testId: string) {
  await page.waitForLoadState('networkidle').catch(() => {});
  // Twice: late content (lists that load) can make the page longer after the first scroll.
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(200);
  }
  return page.evaluate((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
    const bar = document.querySelector('[data-testid="bottom-tab-bar"]')!.getBoundingClientRect();
    const fab = document.querySelector('[data-testid="fab-outlet"]')?.getBoundingClientRect();
    const overlapsFab = fab && el.right > fab.left && el.left < fab.right;
    const limit = overlapsFab ? Math.min(bar.top, fab.top) : bar.top;
    return { gap: limit - el.bottom, top: el.top, bottom: el.bottom, barTop: bar.top, viewport: window.innerHeight };
  }, testId);
}

test('the tab bar is the phone navigation; desktop keeps the sidebar', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  if (isMobile) {
    const bar = page.getByTestId('bottom-tab-bar');
    await expect(bar).toBeVisible();
    // Fixed to the bottom edge of the screen, 56px tall (plus the home-bar strip, 0 in a browser).
    const box = (await bar.boundingBox())!;
    const vh = page.viewportSize()!.height;
    expect(Math.round(box.y + box.height)).toBe(vh);
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(56);
    // The slide-out menu stays behind the header's menu button.
    await page.getByTestId('button-sidebar-toggle').click();
    await expect(page.getByTestId('nav-home')).toBeVisible();
    await page.keyboard.press('Escape');
    // Tapping a tab goes there. Time Clock is an app, so the bar turns into its sections (D-50), the current one
    // marked, with Home in front; Home brings back the OS tabs on Today.
    await page.getByTestId('tabbar-clock').click();
    await expect(page).toHaveURL(/\/timeclock/);
    await expect(bar.getByTestId('nav-clock-in')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('tabbar-clock')).toHaveCount(0);
    await bar.getByTestId('tabbar-home').click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId('tabbar-today')).toHaveAttribute('aria-current', 'page');
  } else {
    await expect(page.getByTestId('bottom-tab-bar')).toBeHidden();
    await expect(page.getByTestId('nav-home')).toBeVisible();
    await expect(page.getByTestId('nav-admin-design-system')).toBeVisible();
  }
});

test('tabs follow the role: Inbox for admins, Packages for technicians', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  expect(await tabKeys(page)).toEqual(['today', 'jobs', 'inbox', 'clock', 'more']);
  await page.getByTestId('tabbar-jobs').click();
  await expect(page).toHaveURL(/\/jobs/);
  // Packages moved under More for admins (back to the OS tabs with Home first: Projects is an app, D-50).
  await page.getByTestId('tabbar-home').click();
  await page.getByTestId('tabbar-more').click();
  await expect(page.getByTestId('more-module-protrack')).toBeVisible();

  await page.request.post('/api/auth/logout', { headers: { Origin: new URL(page.url()).origin } });
  await page.context().clearCookies();
  await login(page, 'tech@e2e.test');
  expect(await tabKeys(page)).toEqual(['today', 'jobs', 'packages', 'clock', 'more']);
  await page.getByTestId('tabbar-packages').click();
  await expect(page).toHaveURL(/\/protrack/);
  // ProTrack's own sections take the bar, Packages current.
  await expect(page.getByTestId('bottom-tab-bar').getByTestId('tab-packages')).toHaveAttribute('aria-current', 'page');
  // No inbox for a technician, so no Inbox row in More either.
  await page.getByTestId('tabbar-home').click();
  await page.getByTestId('tabbar-more').click();
  await expect(page.getByTestId('page-more')).toBeVisible();
  await expect(page.getByTestId('more-inbox')).toHaveCount(0);
});

test('the inbox tab shows a red count only while something needs action', async ({ page, isMobile }, info) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  const origin = new URL(page.url()).origin;
  const users = await (await page.request.get('/api/admin/users')).json() as { users?: Array<{ id: string; email: string }> } | Array<{ id: string; email: string }>;
  const admin = (Array.isArray(users) ? users : users.users ?? []).find((u) => u.email === 'admin@e2e.test')!;
  const tok = await page.request.post('/api/admin/tokens', { headers: { Origin: origin }, data: { name: `GrokBot ds ${Date.now()}`, userId: admin.id, scopes: ['missioncontrol:write'] } });
  expect(tok.status()).toBe(201);
  const token = (await tok.json()).token as string;
  const res = await page.request.post('/api/inbox', {
    headers: { Authorization: `Bearer ${token}` },
    data: { type: 'decision', dedupeKey: `e2e:ds:${info.project.name}:${Date.now()}`, title: 'Move the Garcia install to Friday?', options: ['Yes', 'No'] },
  });
  expect(res.status()).toBe(201);
  const open = (await (await page.request.get('/api/inbox/count')).json()).open as number;
  expect(open).toBeGreaterThan(0);
  await page.reload();
  await expect(page.getByTestId('tabbar-count-inbox')).toHaveText(open > 99 ? '99+' : String(open));
  await expect(page.getByTestId('tabbar-inbox')).toHaveAccessibleName(/need/);
});

test('More lists every module the person can open, grouped like the sidebar', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  for (const [email, role] of [['tech@e2e.test', 'technician'], ['admin@e2e.test', 'admin']] as const) {
    await page.context().clearCookies();
    await login(page, email);
    await page.getByTestId('tabbar-more').click();
    await expect(page).toHaveURL(/\/more$/);
    await expect(page.getByTestId('tabbar-more')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('page-more')).toBeVisible();
    const rows = await page.locator('[data-testid^="more-module-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('more-module-', '')));
    expect(rows.sort()).toEqual(expectedModules(role));
    await expect(page.getByTestId('more-design')).toBeVisible();
    await expect(page.getByTestId('more-sign-out')).toBeVisible();
    if (role === 'admin') {
      await expect(page.getByTestId('more-group-admin')).toBeVisible();
      await expect(page.getByTestId('more-admin-users')).toBeVisible();
      await expect(page.getByTestId('more-invoices')).toBeVisible();
    } else {
      await expect(page.getByTestId('more-group-admin')).toHaveCount(0);
    }
    // A row opens its module, and the bar shows that app's sections (D-50), with Home in front.
    await page.getByTestId('more-module-crm').click();
    await expect(page).toHaveURL(/\/customers/);
    const bar = page.getByTestId('bottom-tab-bar');
    await expect(bar.getByTestId('tab-crm-customers')).toHaveAttribute('aria-current', 'page');
    await expect(bar.getByTestId('tabbar-home')).toBeVisible();
    await expect(page.getByTestId('text-app-title')).toHaveText('Customers');
  }
});

test('inside an app the bar holds its sections: five places at most, the rest behind More; OS pages keep the OS tabs', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  const bar = page.getByTestId('bottom-tab-bar');
  // Purchasing has six sections for an admin: at most four in the bar, Payment run and Settings behind More. Opening one
  // from More brings it into the bar (the section you're on always shows), and the menu keeps the rest.
  await page.goto('/purchasing');
  await expect(bar.getByTestId('tab-purchasing-to-order')).toHaveAttribute('aria-current', 'page');
  expect(await bar.getByRole('tab').count()).toBeLessThanOrEqual(5);
  await expect(page.locator('[data-module-tabs]')).toHaveCount(0);
  await bar.getByTestId('tab-more').click();
  await page.getByTestId('tab-purchasing-payment-run').click();
  await expect(page).toHaveURL(/\/purchasing\/payment-run/);
  await expect(bar.getByTestId('tab-purchasing-payment-run')).toHaveAttribute('aria-current', 'page');
  expect(await bar.getByRole('tab').count()).toBeLessThanOrEqual(5);
  // Moving between sections keeps the app's bar.
  await bar.getByTestId('tab-purchasing-orders').click();
  await expect(page).toHaveURL(/\/purchasing\/orders/);
  await expect(bar.getByTestId('tab-purchasing-orders')).toHaveAttribute('aria-current', 'page');
  // The Inbox is an OS page: the OS tabs stay, and its Waiting | Answered tabs stay in the page.
  await bar.getByTestId('tabbar-home').click();
  await page.getByTestId('tabbar-inbox').click();
  await expect(page.getByTestId('tabbar-inbox')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('tab-inbox-answered')).toBeVisible();
  await expect(bar.getByTestId('tab-inbox-answered')).toHaveCount(0);
  // Proposals runs its own router: its sections in the bar still go where they should.
  await page.goto('/proposals/overview');
  await bar.getByTestId('tab-studio').click();
  await expect(page).toHaveURL(/\/proposals\/studio/);
  await expect(bar.getByTestId('tab-studio')).toHaveAttribute('aria-current', 'page');
});

test('the /design page shows every design-system component', async ({ page, isMobile }) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/design');
  await expect(page.getByTestId('text-page-title')).toHaveText('Design system');
  for (const id of ['colour', 'type', 'buttons', 'badges', 'page-header', 'segmented', 'list', 'job', 'timeline', 'empty', 'sheet', 'navigation', 'writing']) {
    await expect(page.getByTestId(`design-section-${id}`)).toBeAttached();
  }
  for (const tone of ['ok', 'warn', 'danger', 'info', 'neutral']) await expect(page.getByTestId(`design-badge-${tone}`)).toHaveAttribute('data-tone', tone);
  await expect(page.getByTestId('job-header')).toContainText('Smith residence theater');
  await expect(page.getByTestId('link-directions')).toHaveAttribute('href', /maps/);
  // Nothing pushes the page sideways (UI-037).
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  // Headline numbers are filters; segments switch.
  await page.getByTestId('design-stat-transit').click();
  await expect(page.getByTestId('design-stat-transit')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('design-seg-delivered').click();
  await expect(page.getByTestId('design-seg-delivered')).toHaveAttribute('aria-pressed', 'true');
  // The timeline shows the last five steps until "Show all".
  await expect(page.getByTestId('design-timeline').locator('li')).toHaveCount(5);
  await page.getByTestId('design-timeline-show-all').click();
  await expect(page.getByTestId('design-timeline').locator('li')).toHaveCount(7);
  // The sheet: a bottom sheet on a phone, a dialog on desktop; the confirm closes it.
  await page.getByTestId('design-open-sheet').click();
  const sheet = page.getByTestId('design-sheet');
  await expect(sheet).toBeVisible();
  if (isMobile) {
    // Sits on the bottom edge once it has slid up.
    await expect.poll(async () => { const b = (await sheet.boundingBox())!; return Math.round(b.y + b.height); }).toBe(page.viewportSize()!.height);
  }
  await page.getByTestId('design-sheet-confirm').click();
  await expect(sheet).toBeHidden();
  // Light and dark preview without changing the app's theme.
  await page.getByTestId('design-preview-dark').click();
  await expect(page.getByTestId('design-preview-pane')).toHaveClass(/\bdark\b/);
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  // The page's + button: above the tab bar on phones, none on desktop.
  if (isMobile) {
    const fab = (await page.getByTestId('button-fab-design').boundingBox())!;
    const bar = (await page.getByTestId('bottom-tab-bar').boundingBox())!;
    expect(fab.y + fab.height).toBeLessThanOrEqual(bar.y);
    expect(Math.round(fab.width)).toBe(56);
  } else {
    await expect(page.getByTestId('button-fab-design')).toBeHidden();
  }
  // Leaving the page takes its + button away.
  await page.goto('/');
  await expect(page.getByTestId('grid-modules')).toBeVisible();
  await expect(page.getByTestId('fab-outlet')).toHaveCount(0);
});

test('content is never hidden behind the tab bar: the end of a long page scrolls fully above it', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  // Today: the last app in the grid.
  const last = await page.locator('[data-testid^="card-module-"]').last().getAttribute('data-testid');
  let r = await clearanceAtEnd(page, last!);
  expect(r.gap, JSON.stringify(r)).toBeGreaterThanOrEqual(0);
  // More: the last row.
  await page.goto('/more');
  await expect(page.getByTestId('more-module-crm')).toBeVisible();
  r = await clearanceAtEnd(page, 'more-sign-out');
  expect(r.gap, JSON.stringify(r)).toBeGreaterThanOrEqual(0);
  // /design is long and has a + button: its last line clears both.
  await page.goto('/design');
  await expect(page.getByTestId('design-end')).toBeAttached();
  r = await clearanceAtEnd(page, 'design-end');
  expect(r.gap, JSON.stringify(r)).toBeGreaterThanOrEqual(0);
  expect(r.bottom).toBeLessThanOrEqual(r.viewport);
});

test.describe('screenshots for Ben', () => {
  test.skip(!process.env.DS_SCREENSHOTS, 'set DS_SCREENSHOTS=1 to save docs/design-system/screens');
  test('Today, More and /design, phone and desktop, light and dark', async ({ browser }, info) => {
    test.skip(info.project.name !== 'desktop', 'one run makes both sizes');
    test.setTimeout(240_000);
    const sizes = [
      { name: 'phone', viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
      { name: 'desktop', viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
    ];
    for (const size of sizes) {
      for (const theme of ['light', 'dark'] as const) {
        const ctx = await browser.newContext({ viewport: size.viewport, deviceScaleFactor: size.deviceScaleFactor, isMobile: size.isMobile, hasTouch: size.hasTouch, colorScheme: theme });
        await ctx.addInitScript((t) => localStorage.setItem('protech-theme', t), theme);
        const page = await ctx.newPage();
        await login(page, 'admin@e2e.test');
        await page.waitForLoadState('networkidle').catch(() => {});
        const shot = (what: string) => page.screenshot({ path: `docs/design-system/screens/${what}-${size.name}-${theme}.png` });
        await shot('today');
        await page.goto('/more');
        await expect(page.getByTestId('page-more')).toBeVisible();
        await page.waitForLoadState('networkidle').catch(() => {});
        await shot('more');
        await page.goto('/design');
        await expect(page.getByTestId('design-section-writing')).toBeVisible();
        await page.waitForLoadState('networkidle').catch(() => {});
        await shot('design');
        // The job header and section bands, and the list rows, as they sit on the screen.
        await page.getByTestId('design-section-job').scrollIntoViewIfNeeded();
        await page.evaluate(() => document.querySelector('[data-testid="design-section-job"]')!.scrollIntoView({ block: 'start' }));
        await shot('design-job');
        await page.evaluate(() => document.querySelector('[data-testid="design-section-list"]')!.scrollIntoView({ block: 'start' }));
        await shot('design-list');
        await ctx.close();
      }
    }
  });
});
