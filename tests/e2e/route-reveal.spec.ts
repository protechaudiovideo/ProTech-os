import { expect, test } from '@playwright/test';
import { MODULES } from '../../shared/modules';

test.use({ serviceWorkers: 'block', reducedMotion: 'no-preference' });

test('nested routes reveal once, with separate back timing and no filter or reduced motion replay', async ({ page, baseURL }) => {
  const modules = MODULES.map(m => ({ ...m, level: 'manage' }));
  const user = { id: 'qa', name: 'Route tester', email: 'qa@example.invalid', isAdmin: true,
    access: Object.fromEntries(modules.map(m => [m.key, m.level])) };
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user }, '/api/modules': modules, '/api/inbox/count': { open: 0 },
    '/api/notifications': { items: [], unread: 0 }, '/api/notifications/preferences': { categories: [] },
  };
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(baseURL!).origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    return route.fulfill({ json: fixtures[url.pathname] ?? [] });
  });
  await page.goto('/settings');
  const link = page.getByTestId('settings-personal');
  await expect(link).toBeVisible();
  const main = page.locator('[data-shell-main]');
  // Record actual animation requests before the click so a slow runner cannot miss a short reveal.
  await main.evaluate(el => {
    const animate = el.animate.bind(el);
    el.animate = (...args) => {
      const animation = animate(...args);
      const effect = animation.effect as KeyframeEffect;
      if (animation.id === 'pt-route') {
        el.dataset.reveals = (el.dataset.reveals ?? '') + effect.getTiming().duration + ',';
        if (effect.getKeyframes().some(frame => frame.transform)) el.dataset.moved = '';
      }
      return animation;
    };
  });
  await link.click();
  await expect(page).toHaveURL(/\/settings\/personal$/);
  await expect(main).toHaveAttribute('data-reveals', '300,');
  await page.evaluate(() => history.replaceState(history.state, '', '?filter=test#section'));
  await page.goBack();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(main).toHaveAttribute('data-reveals', '300,230,');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(main).not.toHaveAttribute('data-route-revealing', '');
  await link.click();
  await expect(page).toHaveURL(/\/settings\/personal$/);
  await expect(main).toHaveAttribute('data-reveals', '300,230,');
  await expect(main).not.toHaveAttribute('data-moved', '');
});

// Exercise a real click on each layout. Hold the actual animation at 80ms so
// a call on an empty table or animation of an invisible layer cannot pass.
test('same-path client details and delayed Devices rows visibly transition', async ({ page, baseURL }) => {
  const modules = MODULES.map(m => ({ ...m, level: 'manage' }));
  const user = { id: 'qa', name: 'Route tester', email: 'qa@example.invalid', isAdmin: true,
    access: Object.fromEntries(modules.map(m => [m.key, m.level])) };
  const job = { customerId: 'a', customerName: 'Harbor House', jobName: 'Living room audio',
    name: 'Living room audio', projectId: '1', requests: [], gates: [], fromInventory: [],
    timing: { state: 'later', label: 'Scheduled' }, blocked: [], installDate: '2027-02-05' };
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user }, '/api/modules': modules, '/api/inbox/count': { open: 0 },
    '/api/notifications': { items: [], unread: 0 }, '/api/notifications/preferences': { categories: [] },
    '/api/purchasing/to-order': { other: [], jobs: [job] }, '/api/purchasing/meta': { canEdit: true },
    '/api/rackbuilder/home': { jobs: [], unlinked: [] },
    '/api/rackbuilder/devices': [{ id: 'sample', model: 'Test receiver', ru: 2, category: 'audio' }],
  };
  let deliver!: () => void;
  const response = new Promise<void>(resolve => { deliver = resolve; });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(baseURL!).origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname === '/api/rackbuilder/devices') await response;
    return route.fulfill({ json: fixtures[url.pathname] ?? [] });
  });
  await page.addInitScript(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args);
      if (animation.id === 'pt-route') {
        animation.pause();
        animation.currentTime = 80;
        const main = this as HTMLElement;
        main.dataset.reveals = (main.dataset.reveals ?? '') + animation.effect!.getTiming().duration + ',';
        main.dataset.atReveal = main.querySelector('[data-testid="row-device-sample"]') ? 'rows' : 'other';
      }
      return animation;
    };
  });
  const main = page.locator('[data-shell-main]');
  const check = async (expected: string) => {
    await expect(main).toHaveAttribute('data-reveals', expected);
    const opacity = await main.evaluate(el => parseFloat(getComputedStyle(el).opacity));
    expect(opacity).toBeGreaterThan(0);
    expect(opacity).toBeLessThan(.8);
    await main.evaluate(el => el.getAnimations().forEach(a => a.finish()));
    await expect(main).toHaveCSS('opacity', '1');
  };
  await page.goto('/purchasing');
  const client = page.getByText('Harbor House', { exact: true }).first();
  await client.click();
  await expect(page.getByTestId('card-job-1')).toBeVisible();
  await check('300,');
  await page.goBack();
  await expect(client).toBeVisible();
  await check('300,230,');
  await page.goto('/rack-builder');
  const desktop = page.getByTestId('tab-rb-devices');
  await page.getByTestId('section-picker').first().waitFor({ state: 'attached' });
  if (await desktop.first().isVisible()) await desktop.first().click();
  else {
    await page.getByTestId('section-picker').first().click();
    await page.getByRole('menuitem', { name: 'Devices' }).click();
  }
  try {
    await expect(page.getByTestId('input-device-search')).toBeVisible();
    await page.waitForTimeout(350); // Simulate data arriving after a full 300ms entrance.
    expect(await main.getAttribute('data-reveals')).toBeNull();
  } finally {
    deliver();
  }
  await expect(page.getByTestId('row-device-sample')).toBeVisible();
  await check('300,');
  await expect(main).toHaveAttribute('data-at-reveal', 'rows');
});

test('Proposals waits for its own router and reveals local catalog sections', async ({ page }) => {
  const { login } = await import('./login');
  await login(page, 'admin@e2e.test');
  await page.goto('/proposals/opportunities');
  const main = page.locator('[data-shell-main]');
  await expect(page.getByRole('heading', { level: 1 }).first()).toContainText('Opportunities');
  const observe = async () => main.evaluate(el => {
    const animate = el.animate.bind(el);
    el.animate = (...args) => {
      const animation = animate(...args);
      if (animation.id === 'pt-route') {
        el.dataset.destination = (el.dataset.destination ?? '') +
          el.querySelector('[data-route-path]')?.getAttribute('data-route-path') + ',';
      }
      return animation;
    };
  });
  await observe();
  const projects = page.locator('.pilot-sections:visible').getByText('Projects', { exact: true });
  if (await projects.isVisible()) await projects.click();
  else {
    await page.getByTestId('section-picker').first().click();
    await page.getByRole('menuitem', { name: 'Projects', exact: true }).click();
  }
  await expect(main).toHaveAttribute('data-destination', '/proposals/projects,');
  await page.goto('/proposals/catalog');
  const library = page.getByRole('tab', { name: /library/i });
  await expect(library).toBeVisible();
  await observe();
  await library.click();
  await expect(library).toHaveAttribute('aria-selected', 'true');
  await expect(main).toHaveAttribute('data-destination', '/proposals/catalog,');
});
