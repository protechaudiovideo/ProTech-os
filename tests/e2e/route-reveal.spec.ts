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
