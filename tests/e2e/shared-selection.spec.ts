import { expect, test, type Locator, type Page } from '@playwright/test';
import { login } from './login';

// Pause the real selection animation at a reproducible intermediate position.
// That lets the second click interrupt the first even on a slow CI machine.
async function checkTravel(page: Page, track: Locator, count: number) {
  await expect(track).toBeVisible();
  await track.scrollIntoViewIfNeeded();
  const options = track.locator(':scope > button');
  await expect(options).toHaveCount(count);
  await expect(track.locator('[data-choice-summary]')).toHaveCount(0);
  const marker = track.locator('[data-glass-highlight]');
  await expect(marker).toHaveCount(1);
  await expect(marker).toBeVisible();
  expect(await options.evaluateAll(buttons => buttons.every(button =>
    button.scrollWidth <= button.clientWidth + 1 &&
    Math.abs(button.getBoundingClientRect().top - buttons[0].getBoundingClientRect().top) < 2,
  ))).toBe(true);

  const expectAligned = async (option: Locator) => {
    await expect.poll(() => option.evaluate(button => {
      const target = button.getBoundingClientRect();
      const highlight = button.querySelector('[data-glass-highlight]')!.getBoundingClientRect();
      return Math.max(Math.abs(highlight.left - target.left), Math.abs(highlight.right - target.right));
    })).toBeLessThanOrEqual(1);
  };
  const probe = await track.evaluateHandle(node => {
    const distances: number[] = [];
    const observer = new MutationObserver(() => {
      const selected = node.querySelector('[data-glass-highlight]');
      if (!selected) return;
      const animation = selected.getAnimations().find(a =>
        a.effect instanceof KeyframeEffect && a.effect.getKeyframes().some(k => k.transform),
      );
      if (!animation) return;
      if (!distances.length) {
        animation.pause();
        animation.currentTime = Number(animation.effect!.getTiming().duration) / 5;
      }
      const target = selected.closest('button')!.getBoundingClientRect();
      const frame = selected.getBoundingClientRect();
      distances.push((frame.left + frame.right - target.left - target.right) / 2);
    });
    observer.observe(node, { subtree: true, attributes: true, attributeFilter: ['data-glass-highlight'] });
    return { observer, distances };
  });

  await options.last().click();
  await expect(options.last().locator('[data-glass-highlight]')).toBeVisible();
  expect(await probe.evaluate(p => p.distances[0])).toBeLessThan(-1);
  await options.first().click();
  await expect(options.first().locator('[data-glass-highlight]')).toBeVisible();
  expect(await probe.evaluate(p => p.distances[1])).toBeGreaterThan(1);
  await expect(marker).toHaveCSS('transform', 'none');
  await expectAligned(options.first());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await options.nth(1).click();
  await expect(options.nth(1).locator('[data-glass-highlight]')).toBeVisible();
  await expectAligned(options.nth(1));
  await expect(marker).toHaveCount(1);
  expect(await probe.evaluate(p => {
    p.observer.disconnect();
    return p.distances.length;
  })).toBe(2);
  await probe.dispose();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
}

async function expectSeparate(track: Locator, count: number, all?: Locator) {
  await expect(track).toBeVisible();
  await expect(track.locator('button')).toHaveCount(count);
  const peers = track.locator(':scope > button');
  await expect(peers).toHaveCount(all ? count - 1 : count);
  const summary = track.locator('[data-choice-summary]');
  await expect(summary).toHaveCount(all ? 1 : 0);
  if (all) {
    await expect(summary.locator('button').and(all)).toBeVisible();
    const pill = (await all.boundingBox())!;
    const row = (await peers.first().boundingBox())!;
    expect(pill.y + pill.height).toBeLessThan(row.y);
    expect(Math.abs(pill.x - row.x)).toBeLessThanOrEqual(1);
    expect(pill.height).toBeLessThanOrEqual(row.height);
    expect(await all.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  await expect(track).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(track.locator('[data-glass-highlight]')).toBeHidden();
  await expect.poll(() => peers.evaluateAll(options => {
    const box = options[0].getBoundingClientRect();
    const active = (button: Element) => button.matches('[aria-pressed=true],[aria-selected=true]');
    const idle = options.find(b => !active(b))!;
    const base = getComputedStyle(idle).backgroundColor;
    const showsSelection = (button: Element) => (getComputedStyle(button).backgroundColor !== base) === active(button);
    const reset = options[0].parentElement!.querySelector('[data-choice-summary] > button');
    if (reset && !showsSelection(reset)) return false;
    return base !== 'rgba(0, 0, 0, 0)' && options.every((option, index) => {
      const bounds = option.getBoundingClientRect();
      return showsSelection(option) &&
        Math.abs(bounds.width - box.width) <= 1 && Math.abs(bounds.height - box.height) <= 1 &&
        Math.abs(bounds.top - box.top) <= 1 &&
        option.scrollWidth <= option.clientWidth + 1 &&
        (!index || bounds.left > options[index - 1].getBoundingClientRect().right);
    });
  })).toBe(true);
}

async function switchSeparate(track: Locator, count: number, all?: Locator) {
  await expectSeparate(track, count, all);
  const options = track.locator(':scope > button');
  for (const target of [options.last(), all ?? options.first(), all ? options.first() : options.nth(1)]) {
    await target.click();
    await expect(track.locator('[aria-selected=true],[aria-pressed=true]').and(target)).toHaveCount(1);
    await expect(target.locator('[data-glass-highlight]')).toHaveCount(1);
    await expectSeparate(track, count, all);
  }
}

test('joined controls respect motion settings and longer phone groups select independently', async ({ page, isMobile }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await login(page, 'admin@e2e.test');
  await page.setViewportSize({ width: isMobile ? 320 : 1440, height: 852 });
  await page.goto('/service/contracts');
  await checkTravel(page, page.getByRole('group', { name: 'Contract view' }), 3);

  await page.goto('/accounting');
  const filters = page.getByTestId('card-sync-log').getByRole('tablist');
  if (isMobile) await switchSeparate(filters, 5, page.getByTestId('filter-all'));
  else await checkTravel(page, filters, 5);
  await expect(page.getByTestId('filter-waiting')).toHaveAttribute('aria-selected', 'true');

  // The desktop table has sortable headings. Exercise the mobile sort bar
  // with local data independent of the last balance refresh or portal state.
  const invoices = ['A', 'B'].map((name, i) => ({
    invoiceNumber: name, reference: name, balanceCents: 100 + i, amountCents: 100 + i,
    issueDate: '2025-01-0' + (i + 1), dueDate: '2025-02-0' + (i + 1),
  }));
  await page.route('**/api/balances', route => route.fulfill({ json: {
    sites: [{ id: 'snapav', name: 'Snap AV', data: { invoices, paymentMethods: [] } }], paymentsLive: false,
  } }));
  await page.setViewportSize({ width: isMobile ? 320 : 393, height: 852 });
  await page.goto('/balances/invoices/snapav');
  await switchSeparate(page.getByRole('group', { name: 'Sort invoices' }), 4);
  const first = page.getByTestId('invoice-card-list').getByRole('listitem').first();
  await expect(first).toHaveAttribute('data-testid', 'invoice-card-A');
  await page.getByTestId('mobile-sort-issueDate').click();
  await expect(page.getByTestId('mobile-sort-issueDate')).toHaveAccessibleName('Issued, descending');
  await expect(first).toHaveAttribute('data-testid', 'invoice-card-B');
});

for (const [route, label, stage] of [
  ['quotes', 'Status filter', /^Draft/],
  ['projects', 'Project status', /^Planning/],
] as const) {
  test(`${route} preserves the filter across the phone cutoff and resets with All on both layouts`, async ({ page }) => {
    await login(page, 'admin@e2e.test');
    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto(`/proposals/${route}`);
    const group = page.getByRole('group', { name: label });
    const all = group.getByRole('button', { name: /^All\s*\d+$/ });
    const choice = group.getByRole('button', { name: stage });
    await expectSeparate(group, 5, all);
    await expect(all).toHaveAttribute('aria-pressed', 'true');
    await choice.click();
    for (const width of [768, 767, 320]) {
      await page.setViewportSize({ width, height: 852 });
      if (width < 768) await expectSeparate(group, 5, all);
      else {
        await expect(group.locator(':scope > button')).toHaveCount(5);
        await expect(group.locator('[data-choice-summary]')).toHaveCount(0);
        await expect(choice.locator('[data-glass-highlight]')).toBeVisible();
      }
      await expect(choice).toHaveAttribute('aria-pressed', 'true');
      await expect(all).toHaveAttribute('aria-pressed', 'false');
    }
    const reset = async () => {
      await all.click();
      await expect(all).toHaveAttribute('aria-pressed', 'true');
      await expect(choice).toHaveAttribute('aria-pressed', 'false');
      await expect(group.locator('[aria-pressed=true]')).toHaveCount(1);
    };
    await reset();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(all.locator('[data-glass-highlight]')).toBeVisible();
    await choice.click();
    await expect(choice).toHaveAttribute('aria-pressed', 'true');
    await reset();
    await expect(all.locator('[data-glass-highlight]')).toBeVisible();
  });
}

test('a phone scroll reveals the fifth stage without selecting it or moving a lens', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/proposals/opportunities');
  const row = page.getByRole('tablist', { name: 'Stage' });
  const strip = page.locator('.tab-strip').filter({ has: row });
  const stages = row.getByRole('tab');
  await expect(stages).toHaveCount(5);
  await expect(strip.getByRole('button')).toHaveCount(0);
  await expect(strip).toHaveCSS('scroll-snap-type', 'x mandatory');
  await expect(row).not.toHaveCSS('touch-action', 'pan-y');
  await row.getByRole('tab', { selected: true }).press('Home');

  // The scrollport clips the row. Four complete targets stay inside it and
  // only a narrow, faded edge of the fifth is visible at either end.
  async function expectEdge(edge: 'left' | 'right') {
    await expect.poll(() => strip.evaluate((rail, edge) => {
      const box = rail.getBoundingClientRect();
      const left = Math.max(0, box.left);
      const right = Math.min(innerWidth, box.right);
      const visible = [...rail.querySelectorAll('[role=tab]')].map(tab => {
        const r = tab.getBoundingClientRect();
        return (Math.min(r.right, right) - Math.max(r.left, left)) / r.width;
      });
      const peek = edge === 'right' ? visible.pop()! : visible.shift()!;
      const style = getComputedStyle(rail);
      return {
        whole: visible.filter(f => f >= 0.98).length,
        partial: peek > 0 && peek < 0.5,
        left: rail.hasAttribute('data-fade-left'),
        right: rail.hasAttribute('data-fade-right'),
        fade: (style.maskImage || style.webkitMaskImage).includes('gradient'),
      };
    }, edge)).toEqual({ whole: 4, partial: true, left: edge === 'left', right: edge === 'right', fade: true });
  }

  for (const width of [320, 393]) {
    await page.setViewportSize({ width, height: 852 });
    await expectSeparate(row, 5);
    await expectEdge('right');
    // Releasing a pointer over a different button used to select that stage.
    await stages.nth(2).dragTo(stages.nth(1));
    await expect(stages.first()).toHaveAttribute('aria-selected', 'true');
    await strip.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    await expectEdge('left');
    await expect(stages.first()).toHaveAttribute('aria-selected', 'true');
    if (isMobile) await stages.last().tap();
    else await stages.last().click();
    await expect(stages.last()).toHaveAttribute('aria-selected', 'true');
    await expectSeparate(row, 5);
    await stages.last().press('Home');
    await expectEdge('right');
  }
});
