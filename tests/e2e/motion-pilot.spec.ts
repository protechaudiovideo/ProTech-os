import { expect, test } from '@playwright/test';
import { MODULES } from '../../shared/modules';

test.use({ viewport: { width: 393, height: 852 }, serviceWorkers: 'block' });

test.beforeEach(async ({ page, baseURL }) => {
  const modules = MODULES.map(m => ({ ...m, level: 'manage' }));
  const user = { id: 'qa', name: 'Pilot tester', email: 'tester@example.invalid', role: 'admin', isAdmin: true,
    access: Object.fromEntries(modules.map(m => [m.key, m.level])) };
  const packages = Array.from({ length: 23 }, (_, i) => ({
    id: 'pkg' + i, trackingNumber: String(55000000345 + i), name: 'Cable ' + i, carrier: 'ups', status: 'in_transit',
    deliveryLocation: 'Warehouse', currentLocation: 'Sample', photos: [], labels: [], isArchived: false,
  }));
  const data: Record<string, unknown> = {
    '/api/auth/state': { user }, '/api/modules': modules, '/api/inbox/count': { open: 0 },
    '/api/notifications': { items: [], unread: 0 }, '/api/notifications/preferences': { categories: [] },
    '/api/inventory/auth/me': { user }, '/api/inventory/locations': [{ id: 'wh', slug: 'warehouse', name: 'Warehouse', type: 'warehouse' }],
    '/api/protrack/auth/user': user, '/api/protrack/packages': packages, '/api/protrack/packages/active': packages,
    '/api/protrack/packages/counts': { deployed: 23, processed: 0, canceled: 0 },
    '/api/protrack/packages/returns': { packages: [], canOpenReturn: false, canEdit: true },
    '/api/protrack/email/settings': { lastEmailScan: null },
  };
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(baseURL!).origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    return route.fulfill({ json: data[url.pathname] ?? [] });
  });
});

for (const reduced of [false, true]) {
  test.describe(reduced ? 'Reduce Motion' : 'Standard motion', () => {
    test.use({ reducedMotion: reduced ? 'reduce' : 'no-preference' });

    test('partial sidebar pull settles and the drawer stays operable', async ({ page }) => {
      await page.goto('/more');
      const toggle = page.getByTestId('button-sidebar-toggle');
      const drawer = page.getByTestId('apps-panel');
      await expect(page.locator('html')).toHaveAttribute('data-edge-panel', '');
      await toggle.focus();
      await page.evaluate(() => {
        const touch = (type: string, x: number) => document.body.dispatchEvent(Object.assign(
          new Event(type, { bubbles: true, cancelable: true }), { touches: [{ clientX: x, clientY: 200 }] },
        ));
        touch('touchstart', 5);
        touch('touchmove', 87);
      });
      await expect.poll(() => drawer.evaluate(el => Math.round(el.getBoundingClientRect().right))).toBe(82);
      // Listen before release so a slow test runner cannot miss the short return.
      const returned = await drawer.evaluate(el => new Promise<boolean>(resolve => {
        let sliding = false;
        el.addEventListener('transitionrun', event => {
          if (event.target === el && (event as TransitionEvent).propertyName === 'transform') sliding = true;
        });
        const observer = new MutationObserver(() => {
          if (!el.isConnected) {
            observer.disconnect();
            resolve(sliding);
          }
        });
        observer.observe(document.body, { childList: true, subtree: true });
        // Repeating the final coordinate models a finger at rest, not a flick.
        document.body.dispatchEvent(Object.assign(new Event('touchmove', { bubbles: true, cancelable: true }), {
          touches: [{ clientX: 87, clientY: 200 }],
        }));
        document.body.dispatchEvent(Object.assign(new Event('touchend', { bubbles: true, cancelable: true }), { touches: [] }));
      }));
      expect(returned).toBe(!reduced);
      await expect(toggle).toBeFocused();
      await expect(page.locator('#root')).not.toHaveAttribute('inert', '');
      await toggle.press('Enter');
      await expect(drawer).toHaveAttribute('data-state', 'open');
      await expect(drawer).toBeInViewport({ ratio: 0.99 });
      await expect(page.locator('#root')).toHaveAttribute('inert', '');
      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);
      await expect(toggle).toBeFocused();
    });

    for (const [route, trigger, enter, exit] of [
      ['/inventory', 'button-filters', 220, 170],
      ['/sign/contacts', 'button-add-contact', 160, 120],
    ] as const) {
      test(route + ' keeps the panel and backdrop in sync', async ({ page }) => {
        await page.goto(route);
        const button = page.getByTestId(trigger);
        const panel = page.getByRole('dialog');
        // Capture native transitions before Radix unmounts the closed surfaces.
        const events: { state: string; surface: string; ms: number; transforms: string[] }[] = [];
        await page.exposeFunction('recordMotion', (event: typeof events[number]) => events.push(event));
        await page.evaluate(() => {
          document.addEventListener('transitionrun', event => {
            const el = event.target as HTMLElement;
            if (!el.matches('[role="dialog"],[data-covers-bar][data-state]')) return;
            const css = el.getAnimations().find(a => (a as CSSTransition).transitionProperty === event.propertyName);
            const effect = css?.effect as KeyframeEffect | undefined;
            if (!effect) return;
            (window as Window & { recordMotion?: (record: unknown) => void }).recordMotion?.({
              state: el.dataset.state, surface: el.matches('[role="dialog"]') ? 'panel' : 'backdrop',
              ms: Math.round(Number(effect.getTiming().duration)),
              transforms: effect.getKeyframes().map(k => k.transform),
            });
          });
        });
        await button.click();
        await expect(panel).toBeVisible();
        await panel.evaluate(async el => {
          await new Promise(requestAnimationFrame);
          await Promise.allSettled(el.getAnimations().map(a => a.finished));
        });
        await page.keyboard.press('Escape');
        await expect(panel).toHaveCount(0);
        await expect(page.locator('[data-covers-bar][data-state]')).toHaveCount(0);
        await expect(button).toBeFocused();
        if (reduced) {
          expect(events.every(e => e.ms <= 1)).toBeTruthy();
        } else {
          for (const surface of ['panel', 'backdrop']) {
            for (const [state, ms] of [['open', enter], ['closed', exit]] as const) {
              expect(events).toContainEqual(expect.objectContaining({ surface, state, ms }));
            }
          }
          if (route === '/sign/contacts') {
            // The old diagonal animation translated by half of the dialog width and height.
            const transforms = events.filter(e => e.surface === 'panel').flatMap(e => e.transforms);
            expect(transforms.join(' ')).not.toMatch(/-50%|-48%/);
          }
        }
      });
    }

    test('all 23 packages share one reveal and search preserves the results container', async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('protrack-view-choice', 'grid'));
      await page.goto('/protrack');
      const results = page.locator('[data-package-results]');
      const cards = results.locator(':scope > [data-package-card]');
      const search = page.getByTestId('input-search').filter({ visible: true });
      for (const mode of ['grid', 'list']) {
        if (mode === 'list') await page.getByTestId('button-view-list').click();
        await expect(results).toHaveAttribute('data-package-results', mode);
        await expect(cards).toHaveCount(23);
        const ms = await results.evaluate(el => {
          const style = getComputedStyle(el);
          return style.animationName === 'none' ? 0 : Math.round(parseFloat(style.animationDuration) * 1000);
        });
        expect(ms).toBe(reduced ? 0 : 120);
        await expect(cards.last()).toHaveCSS('opacity', '1');
        const container = await results.elementHandle();
        await search.fill('Cable 22');
        await expect(cards).toHaveCount(1);
        await search.clear();
        await expect(cards).toHaveCount(23);
        expect(await container.evaluate(el => el.isConnected)).toBeTruthy();
      }
    });
  });
}

test.describe('Interruptions', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('closing filters during entry reverses from the current position', async ({ page }) => {
    await page.goto('/inventory');
    const button = page.getByTestId('button-filters');
    await expect(button).toBeVisible();
    const sample = await button.evaluate(async trigger => {
      const next = () => new Promise(requestAnimationFrame);
      (trigger as HTMLButtonElement).click();
      await next();
      await next();
      const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const backdrop = document.querySelector<HTMLElement>('[data-covers-bar][data-state]')!;
      // Freeze the entrance at one quarter, independent of test-runner speed.
      for (const surface of [panel, backdrop]) {
        for (const a of surface.getAnimations()) {
          a.pause();
          a.currentTime = Number(a.effect!.getTiming().duration) * 0.25;
        }
      }
      const read = () => ({ x: panel.getBoundingClientRect().x, opacity: Number(getComputedStyle(backdrop).opacity) });
      const before = read();
      panel.querySelector<HTMLButtonElement>('button:has(.sr-only)')!.click();
      await next();
      return { before, after: read() };
    });
    expect(sample.before.opacity).toBeGreaterThan(0);
    expect(sample.before.opacity).toBeLessThan(0.99);
    expect(sample.after.opacity).toBeLessThanOrEqual(sample.before.opacity + .02);
    expect(sample.after.x).toBeGreaterThanOrEqual(sample.before.x - 1);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(button).toBeFocused();
  });

  test('closing a contact keeps fields in place through exit and reopens blank', async ({ page }) => {
    await page.goto('/sign/contacts');
    const button = page.getByTestId('button-add-contact');
    const name = page.getByTestId('input-contact-name');
    await button.click();
    await name.fill('Test contact');
    const dismiss = page.getByRole('button', { name: 'Cancel', exact: true });
    // A sticky footer in a glass pane could cover the Company input on WebKit.
    await expect.poll(async () => {
      const company = (await page.getByTestId('input-contact-company').boundingBox())!;
      return (await dismiss.boundingBox())!.y - company.y - company.height;
    }).toBeGreaterThan(0);
    const retained = await dismiss.evaluate(async cancel => {
      const dialog = cancel.closest('[role="dialog"]')!;
      await Promise.allSettled(dialog.getAnimations().map(a => a.finished));
      (cancel as HTMLButtonElement).click();
      await new Promise(requestAnimationFrame);
      return dialog.getAttribute('data-state') === 'closed' &&
        dialog.querySelector<HTMLInputElement>('[data-testid="input-contact-name"]')?.value === 'Test contact';
    });
    expect(retained).toBe(true);
    await expect(button).toBeFocused();
    await button.click();
    await expect(name).toHaveValue('');
  });
});
