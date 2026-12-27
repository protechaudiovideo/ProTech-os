import { expect, test, type Locator } from '@playwright/test';
import { MODULES } from '../../shared/modules';

// Independent of the runtime presets so changing a shared value can't silently
// move every consumer away from the approved Safari Half speed preview.
const approved = {
  press: [130, 240], focus: [220, 180], selection: [330],
  menu: [290, 200], route: [300, 230], panel: [490, 390],
};

test.use({ serviceWorkers: 'block', reducedMotion: 'no-preference' });
test.beforeEach(async ({ page, baseURL }) => {
  const modules = MODULES.map(m => ({ ...m, level: 'manage' }));
  const user = { id: 'qa', name: 'Motion tester', email: 'qa@example.invalid', role: 'admin', isAdmin: true,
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
  await page.goto('/design');
  await expect(page.getByTestId('design-button-primary')).toBeVisible();
});

// CSS repeats a shorter duration list across the property list.
function backgroundMs(element: Locator) {
  return element.evaluate(el => {
    const style = getComputedStyle(el);
    const properties = style.transitionProperty.split(', ');
    const durations = style.transitionDuration.split(', ');
    if (style.transitionProperty === 'none') return 0;
    const index = Math.max(properties.lastIndexOf('background-color'), properties.lastIndexOf('all'));
    if (index < 0) return 0;
    return Math.round(parseFloat(durations[index % durations.length]) * 1000);
  });
}

test('the root publishes the approved preview timings to shared controls and portals', async ({ page }) => {
  const curve = await page.evaluate(() => getComputedStyle(document.documentElement)
    .getPropertyValue('--pt-ease-out').trim().replace(/\s+/g, ''));
  expect(curve).toMatch(/^cubic-bezier\(0?\.18,0?\.76,0?\.26,1\)$/);
  const values = await page.evaluate(reference => {
    const css = getComputedStyle(document.documentElement);
    return Object.fromEntries(Object.entries(reference).map(([role, pair]) => [role,
      pair.map((_, i) => css.getPropertyValue(`--pt-${role}-${i ? 'exit' : 'enter'}`).trim()),
    ]));
  }, approved);
  for (const [role, times] of Object.entries(approved)) {
    expect(values[role], role).toEqual(times.map(ms => ms + 'ms'));
  }
});

for (const reduced of [false, true]) {
  test(`text buttons, fields and search use shared feedback with reduced motion ${reduced}`, async ({ page }) => {
    if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' });
    const button = page.getByTestId('design-button-primary');
    await button.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await button.hover();
    await page.mouse.down();
    try {
      expect(await backgroundMs(button)).toBe(reduced ? 0 : approved.press[0]);
    } finally {
      await page.mouse.up();
    }
    expect(await backgroundMs(button)).toBe(reduced ? 0 : approved.press[1]);
    const field = page.locator('#design-po');
    const search = page.getByLabel('Sample search', { exact: true });
    for (const [input, face] of [[field, field], [search, page.locator('[data-design-search]').filter({ has: search })]]) {
      await input.focus();
      await expect(input).toBeFocused();
      expect(await backgroundMs(face)).toBe(reduced ? 0 : approved.focus[0]);
      await input.blur();
      expect(await backgroundMs(face)).toBe(reduced ? 0 : approved.focus[1]);
    }
  });
}

test('a second selection continues from the visible marker and respects Reduce Motion', async ({ page }) => {
  const group = page.getByTestId('design-segmented');
  await group.scrollIntoViewIfNeeded();
  const travel = await group.evaluate(async el => {
    const buttons = el.querySelectorAll('button');
    const marker = () => el.querySelector<HTMLElement>('[data-glass-highlight]')!;
    const left = () => marker().getBoundingClientRect().left;
    const move = async (index: number, fraction: number) => {
      buttons[index].click();
      await Promise.resolve(); // React discrete event commit, before the next paint.
      const animation = marker().getAnimations().find(a =>
        (a.effect as KeyframeEffect).getKeyframes().some(f => f.transform));
      if (!animation) throw new Error('Expected the shared selection travel animation');
      animation.pause();
      animation.currentTime = fraction * Number(animation.effect!.getTiming().duration);
      return animation;
    };
    const start = left();
    const first = await move(1, .25);
    const interrupted = left();
    const second = await move(2, 0);
    const resumed = left();
    // Leave the second move paused so a preference change must release it.
    return { start, interrupted, resumed, end: buttons[2].getBoundingClientRect().left, prior: first.playState,
      duration: second.effect!.getTiming().duration };
  });
  expect(travel.duration).toBe(approved.selection[0]);
  expect(travel.prior).toBe('idle');
  expect(travel.interrupted).toBeGreaterThan(travel.start);
  expect(travel.interrupted).toBeLessThan(travel.end);
  expect(Math.abs(travel.interrupted - travel.resumed)).toBeLessThan(1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(group.locator('[data-glass-highlight]')).toHaveCSS('transform', 'none');
  await page.getByTestId('design-seg-active').click();
  await expect(group.locator('[aria-pressed=true]')).toHaveCount(1);
  await expect(page.getByTestId('design-seg-active')).toHaveAttribute('aria-pressed', 'true');
  expect(await group.locator('[data-glass-highlight]').evaluate(el => getComputedStyle(el).transform)).toBe('none');
});
