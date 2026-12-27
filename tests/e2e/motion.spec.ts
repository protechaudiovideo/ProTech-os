import { expect, test, type Page } from '@playwright/test';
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
    '/api/rackbuilder/home': { jobs: [], unlinked: [] },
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

    test('switching apps from the directory and drawer leaves only the active section menu', async ({ page }) => {
      await page.goto('/more');
      const picker = page.getByTestId('section-picker');
      const oldBars = page.locator('[data-shell-bar], [data-app-bar], [data-bar-ghost], [data-bar-switch]');
      await page.getByTestId('more-module-inventory').click();
      await expect(picker).toHaveAccessibleName('Inventory sections');
      await expect(oldBars).toHaveCount(0);
      await page.getByTestId('button-sidebar-toggle').click();
      const panel = page.getByTestId('apps-panel');
      await expect(panel).toBeInViewport({ ratio: .99 });
      await panel.locator('a[href="/protrack"]').click();
      await expect(panel).toHaveCount(0);
      await expect(picker).toBeVisible();
      await picker.click();
      await expect(page.getByRole('menu').getByTestId('tab-packages')).toBeVisible();
      await expect(page.getByTestId('nav-search')).toHaveCount(0);
      await expect(oldBars).toHaveCount(0);
    });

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

    test('the dock fades with a tapped drawer in both directions', async ({ page }) => {
      await page.goto('/rack-builder');
      const dock = page.locator('.pilot-dock');
      await expect(dock.getByRole('button', { name: 'New rack' })).toBeVisible();
      // Listen before the click, including on faster devices. Reduced motion
      // still hides covered controls, with no animated settle in either direction.
      await dock.evaluate(el => {
        el.addEventListener('transitionrun', event => {
          if (event.target === el && (event as TransitionEvent).propertyName === 'opacity') {
            el.setAttribute('data-opacity-runs', String(Number(el.getAttribute('data-opacity-runs')) + 1));
          }
        });
      });
      await page.getByTestId('button-sidebar-toggle').click();
      await expect(dock).toHaveCSS('opacity', '0');
      await expect(page.getByTestId('apps-panel')).toBeInViewport({ ratio: .99 });
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('apps-panel')).toHaveCount(0);
      await expect(dock).toHaveCSS('opacity', '1');
      expect(Number(await dock.getAttribute('data-opacity-runs'))).toBe(reduced ? 0 : 2);
    });

    for (const route of ['/more', '/inventory', '/protrack', '/rack-builder']) {
      test(route + ' restores the header after a reversed and cancelled sidebar swipe', async ({ page }) => {
        await page.goto(route);
        const toggle = page.getByTestId('button-sidebar-toggle');
        const drawer = page.getByTestId('apps-panel');
        await expect(toggle).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('data-edge-panel', '');
        const interactive = () => toggle.evaluate(el => {
          const b = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
        });
        const touch = (type: string, x: number) => page.evaluate(({ type, x }) => {
          document.body.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
            touches: type === 'touchcancel' ? [] : [{ clientX: x, clientY: 200 }],
          }));
        }, { type, x });
        const pull = async (distance: number) => {
          await touch('touchmove', 5 + distance);
          await expect.poll(() => drawer.evaluate(el => Math.round(el.getBoundingClientRect().right))).toBe(distance);
          await expect(page.locator('[data-apps-panel-root]')).toHaveAttribute('inert', '');
          const dim = await page.locator('[data-apps-panel-scrim]').evaluate(el => Number(getComputedStyle(el).opacity));
          if (hasDock) {
            expect(await dock.evaluate(el => Number(getComputedStyle(el).opacity))).toBeCloseTo(1 - dim, 2);
            await expect(dock.locator('.pilot-action button')).toHaveCSS('pointer-events', 'none');
          }
          return dim;
        };
        const dock = page.locator('.pilot-dock');
        const hasDock = route === '/protrack' || route === '/rack-builder';
        if (hasDock) await expect(dock.locator('.pilot-action button')).toBeVisible();
        await expect.poll(interactive).toBe(true);
        await touch('touchstart', 5);
        const first = await pull(80);
        const farther = await pull(165);
        const reversed = await pull(80);
        if (!reduced) {
          expect(first).toBeLessThan(1);
          expect(farther).toBeGreaterThan(0);
          expect(farther).toBeGreaterThan(first);
          expect(reversed).toBeCloseTo(first, 2);
        }
        await touch('touchcancel', 0);
        await expect(drawer).toHaveCount(0);
        if (hasDock) {
          await expect(dock).toHaveCSS('opacity', '1');
          await expect(dock.locator('.pilot-action button')).toHaveCSS('pointer-events', 'auto');
        }
        if (reduced) expect(await interactive()).toBe(true);
        await expect.poll(interactive).toBe(true);
      });
    }

    for (const [route, trigger, enter, exit] of [
      ['/inventory', 'button-filters', 490, 390],
      ['/sign/contacts', 'button-add-contact', 360, 240],
    ] as const) {
      test(route + ' keeps the panel and backdrop in sync', async ({ page }) => {
        await page.goto(route);
        const button = page.getByTestId(trigger);
        const panel = page.getByRole('dialog');
        await expect(button).toBeVisible();
        await expect(page.getByTestId('motion-check')).toHaveCount(0);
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
        await expect(page.getByTestId('motion-check')).toHaveCount(0);
        await expect(cards).toHaveCount(23);
        const ms = await results.evaluate(el => {
          const style = getComputedStyle(el);
          return style.animationName === 'none' ? 0 : Math.round(parseFloat(style.animationDuration) * 1000);
        });
        expect(ms).toBe(reduced ? 0 : 240);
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
    if (await page.evaluate(() => matchMedia('(pointer: coarse)').matches)) {
      await expect(page.getByRole('heading', { name: 'Add contact' })).toBeFocused();
    }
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

// Measure the browser's actual transition rather than just the configured duration.
// Radix may unmount on the final exit frame, so capture its outgoing effect at start.
async function exercisePanel(page: Page, trigger: string, enter: number, exit: number) {
  const button = page.getByTestId(trigger);
  const panel = page.locator('[role="dialog"]');
  await page.evaluate(() => {
    const timings = { enter: 0, exit: 0 };
    Object.assign(window, { panelTimings: timings });
    const record = (event: TransitionEvent) => {
      const el = event.target as HTMLElement;
      if (!el.matches('[role="dialog"]') || event.propertyName !== 'transform') return;
      if (event.type === 'transitionend' && el.dataset.state === 'open') {
        timings.enter = Math.round(event.elapsedTime * 1000);
      }
      if (event.type === 'transitionrun' && el.dataset.state === 'closed') {
        const motion = el.getAnimations().find(a => (a as CSSTransition).transitionProperty === 'transform');
        timings.exit = Math.round(Number(motion?.effect?.getTiming().duration));
      }
    };
    document.addEventListener('transitionend', record);
    document.addEventListener('transitionrun', record);
    document.addEventListener('motion-cleanup', () => {
      document.removeEventListener('transitionend', record);
      document.removeEventListener('transitionrun', record);
    }, { once: true });
  });
  const read = () => page.evaluate(() => (window as Window & { panelTimings?: { enter: number; exit: number } }).panelTimings);
  await button.click();
  await expect(panel).toBeVisible();
  await expect.poll(read).toEqual({ enter, exit: 0 });
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect.poll(read).toEqual({ enter, exit });
  await page.evaluate(() => document.dispatchEvent(new Event('motion-cleanup')));
}


test.describe('Shared motion', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('Apps and filters use the same clock without a comparison link', async ({ page }) => {
    await page.goto('/inventory');
    await exercisePanel(page, 'button-sidebar-toggle', 490, 390);
    await exercisePanel(page, 'button-filters', 490, 390);
    await expect(page.locator('#root')).not.toHaveAttribute('inert', '');
  });

  test('a previous comparison URL opens the ordinary app', async ({ page }) => {
    await page.goto('/inventory?motion=35');
    await exercisePanel(page, 'button-filters', 490, 390);
    await expect(page.getByTestId('motion-check')).toHaveCount(0);
  });

  test('the theme menu shares the menu timing and gives focus back', async ({ page }) => {
    await page.goto('/more');
    const trigger = page.getByTestId('button-theme');
    await trigger.focus();
    await trigger.press('Enter');
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(menu).toHaveCSS('transition-duration', '0.29s');
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test('a nested select closes without dismissing the sheet or trapping the next tap', async ({ page }) => {
    await page.goto('/inventory');
    await page.getByTestId('button-filters').click();
    const category = page.getByTestId('select-filter-category');
    await category.click();
    const options = page.getByRole('listbox');
    await expect(options).toBeVisible();
    await expect(options).toHaveCSS('transition-duration', '0.29s');
    await page.keyboard.press('Escape');
    await expect(options).toHaveCount(0);
    await expect(category).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByTestId('button-filters').click();
    await expect(category).toBeVisible();
  });

  test('press feedback keeps the tap target fixed', async ({ page }) => {
    await page.goto('/inventory');
    const trigger = page.getByTestId('button-filters');
    await expect(trigger).toBeVisible();
    const before = (await trigger.boundingBox())!;
    const layout = () => trigger.evaluate((el: HTMLElement) => [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight]);
    const resting = await layout();
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await page.mouse.down();
    await expect(trigger.locator('svg')).toHaveCSS('scale', '0.94');
    // Only the pressed glyph scales visually. The layout and the four original edges must still take the tap.
    expect(await layout()).toEqual(resting);
    expect(await trigger.evaluate((el, { x, y, width, height }) => [
      [x + .5, y + height / 2], [x + width - .5, y + height / 2],
      [x + width / 2, y + .5], [x + width / 2, y + height - .5],
    ].every(([left, top]) => el.contains(document.elementFromPoint(left, top))), before)).toBe(true);
    await page.mouse.up();
    await expect(page.getByRole('dialog')).toBeVisible();
  });
});

for (const reduced of [false, true]) {
  test.describe(reduced ? 'Reduced motion in the kit' : 'Standard motion in the kit', () => {
    test.use({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
    test('overlays open from the shared controls, restore input and release the page', async ({ page }) => {
      await page.goto('/design');
      for (const [sample, role, duration] of [
        ['kit-menu', 'menu', 290], ['kit-select', 'listbox', 290], ['kit-popover', 'dialog', 290],
        ['kit-dialog', 'dialog', 360], ['kit-alert', 'alertdialog', 360],
      ] as const) {
        const trigger = page.getByTestId('design-' + sample);
        await trigger.click();
        const surface = page.getByRole(role).filter({ visible: true });
        await expect(surface).toBeVisible();
        const timing = await surface.evaluate(el => {
          const style = getComputedStyle(el);
          return { ms: Math.round(parseFloat(style.transitionDuration) * 1000), curve: style.transitionTimingFunction };
        });
        expect(timing.ms, sample).toBe(reduced ? 0 : duration);
        if (!reduced) expect(timing.curve).toMatch(/^(linear\(|cubic-bezier\()/);
        await page.keyboard.press('Escape');
        await expect(surface).toHaveCount(0);
        await expect(page.locator('body')).not.toHaveCSS('pointer-events', 'none');
      }
    });

    test('a sample bottom sheet presents and dismisses with its backdrop', async ({ page }) => {
      await page.goto('/design');
      await page.getByTestId('design-open-sheet').click();
      const drawer = page.locator('[data-vaul-drawer]');
      await expect(drawer).toBeVisible();
      const overlay = page.locator('[data-vaul-overlay]');
      await expect(overlay).toBeVisible();
      for (const surface of [drawer, overlay]) {
        const duration = await surface.evaluate(el => Math.round(parseFloat(getComputedStyle(el).animationDuration) * 1000));
        expect(duration).toBe(reduced ? 0 : 490);
      }
      await drawer.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(drawer).toHaveCount(0);
      await expect(overlay).toHaveCount(0);
      await expect(page.locator('body')).not.toHaveCSS('pointer-events', 'none');
    });
  });
}
