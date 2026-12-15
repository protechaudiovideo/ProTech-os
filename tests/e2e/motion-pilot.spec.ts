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
      ['/sign/contacts', 'button-add-contact', 200, 140],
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
        expect(ms).toBe(reduced ? 0 : 160);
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

  for (const route of ['/inventory', '/inventory?motion=ios']) {
    test(`closing filters during entry reverses from the current position on ${route}`, async ({ page }) => {
      await page.goto(route);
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
  }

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

// Verify a completed browser transition independently of the demo readout.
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
    document.addEventListener('pilot-cleanup', () => {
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
  await page.evaluate(() => document.dispatchEvent(new Event('pilot-cleanup')));
}

test.describe('Opt-in motion check', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('Inventory reports completed transitions and Done restores ordinary browsing', async ({ page }) => {
    await page.goto('/inventory?motion=slow');
    const check = page.getByTestId('motion-check');
    await expect(check).toBeVisible();
    await expect(check.getByRole('button', { name: '¼ speed' })).toBeVisible();
    await exercisePanel(page, 'button-filters', 880, 680);
    await expect(check).toContainText('880 ms');
    const thirtyFive = check.getByRole('button', { name: '35%' });
    await thirtyFive.click();
    await expect(thirtyFive).toHaveAttribute('aria-pressed', 'true');
    await expect(page).toHaveURL(/motion=35$/);
    await exercisePanel(page, 'button-filters', 629, 486);
    await expect(check).toContainText('629 ms');
    await check.getByRole('button', { name: 'Normal' }).click();
    await exercisePanel(page, 'button-filters', 220, 170);
    await expect(check).toContainText('220 ms');
    await check.getByRole('button', { name: '¼ speed' }).click();
    await expect(check.getByRole('button', { name: '¼ speed' })).toHaveAttribute('aria-pressed', 'true');
    await check.getByRole('button', { name: 'Done' }).click();
    await expect(check).toHaveCount(0);
    await exercisePanel(page, 'button-filters', 220, 170);
  });

  test('iOS feel applies to filters, switches back to 35% and clears on Done', async ({ page }) => {
    await page.goto('/inventory?motion=ios');
    const check = page.getByTestId('motion-check');
    const ios = check.getByRole('button', { name: 'iOS feel', exact: true });
    await expect(ios).toHaveAttribute('aria-pressed', 'true');
    await exercisePanel(page, 'button-filters', 420, 320);
    await expect(check).toContainText('420 ms');

    await check.getByRole('button', { name: '35%' }).click();
    await expect(page).toHaveURL(/motion=35$/);
    await expect(ios).toHaveAttribute('aria-pressed', 'false');
    await exercisePanel(page, 'button-filters', 629, 486);
    await expect(check).toContainText('629 ms');

    await ios.click();
    await expect(page).toHaveURL(/motion=ios$/);
    await expect(page.locator('html')).toHaveAttribute('data-pilot-ios');
    await check.getByRole('button', { name: 'Done' }).click();
    await expect(page).toHaveURL(/\/inventory$/);
    await expect(check).toHaveCount(0);
    await expect(page.locator('html')).not.toHaveAttribute('data-pilot-ios');
    await exercisePanel(page, 'button-filters', 220, 170);
  });

  for (const [mode, drawerIn, drawerOut, formIn, formOut, fade] of [
    ['slow', 880, 680, 800, 560, 640],
    ['35', 629, 486, 571, 400, 457],
    ['ios', 420, 320, 360, 240, 220],
  ] as const) {
    test(`Apps drawer opens and closes at motion=${mode}`, async ({ page }) => {
      await page.goto(`/inventory?motion=${mode}`);
      const check = page.getByTestId('motion-check');
      await expect(check).toBeVisible();
      await exercisePanel(page, 'button-sidebar-toggle', drawerIn, drawerOut);
      await expect(check).toContainText(`${drawerIn} ms`);
    });

    test(`Contact form opens and closes at motion=${mode}`, async ({ page }) => {
      await page.goto(`/sign/contacts?motion=${mode}`);
      const check = page.getByTestId('motion-check');
      await expect(check).toBeVisible();
      await exercisePanel(page, 'button-add-contact', formIn, formOut);
      await expect(check).toContainText(`${formIn} ms`);
    });

    test(`ProTrack completes one ${fade} ms results fade`, async ({ page }) => {
      await page.addInitScript(() => {
        document.addEventListener('animationend', event => {
          if ((event.target as HTMLElement).matches('[data-package-results]')) {
            Object.assign(window, { resultsMs: Math.round(event.elapsedTime * 1000) });
          }
        });
      });
      await page.goto(`/protrack?motion=${mode}`);
      await expect(page.getByTestId('motion-check')).toBeVisible();
      await expect.poll(() => page.evaluate(() => (window as Window & { resultsMs?: number }).resultsMs)).toBe(fade);
      await expect(page.getByTestId('motion-check')).toContainText(`${fade} ms`);
    });
  }
});

test.describe('Opt-in check with Reduce Motion', () => {
  test.use({ reducedMotion: 'reduce' });
  for (const mode of ['slow', '35', 'ios']) {
    test(`motion=${mode} respects the system preference`, async ({ page }) => {
      await page.goto(`/inventory?motion=${mode}`);
      const check = page.getByTestId('motion-check');
      await expect(check).toContainText('Reduce Motion');
      await page.getByTestId('button-filters').click();
      const panel = page.getByRole('dialog');
      await expect(panel).toBeVisible();
      expect(await panel.evaluate(el => parseFloat(getComputedStyle(el).transitionDuration))).toBeLessThanOrEqual(.001);
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await expect(check).toContainText('Reduce Motion');
    });
  }
});
