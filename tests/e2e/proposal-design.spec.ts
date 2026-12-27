// Exercise the client reader and staff presentation on both devices. Link-only publication never emails a client.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { login } from './login';

async function publish(staff: Page, run: string, scope = 'Project Overview\n\nMount the display above the family room fireplace.') {
  const headers = { Origin: new URL(staff.url()).origin };
  async function post(path: string, data: object) {
    const response = await staff.request.post(path, { headers, data });
    await expect(response).toBeOK();
    return response.json();
  }
  const made = await post('/api/crm/customers', {
    displayName: 'Lakeview Residence', email: `lakeview-${run}@example.test`,
    property: { address1: '5 Pine Rd', city: 'Media', state: 'PA', postalCode: '19063' },
  });
  const { quoteId } = await post('/api/proposals/os/proposals', {
    customerId: made.id ?? made.customer.id, name: 'Home theater and family room audio',
    crew: 'with_alman', paymentTermsKey: 'standard',
  });
  const { revision } = await (await staff.request.get('/api/proposals/workspace')).json();
  const lines = [
    { id: 'ln_tv', imageUrl: '', name: '77 inch OLED TV', manufacturer: 'LG', model: 'OLED77', quantity: 1, priceCents: 300_000, costCents: 220_000, laborHours: 2, location: 'Family room', system: 'Video' },
    { id: 'ln_arc', name: 'Sonos Arc soundbar', manufacturer: 'Sonos', model: 'ARC', quantity: 1, priceCents: 99_900, costCents: 75_000, laborHours: 1, location: 'Family room', system: 'Audio', optional: true, selected: false },
    { id: 'ln_setup', kind: 'labor', name: 'System setup and walkthrough', quantity: 1, priceCents: 29_500, taxable: false },
  ];
  const patch = { lines, scope };
  await post('/api/proposals/workspace', { command: { type: 'quote.save', quoteId, patch }, revision });
  await post(`/api/proposals/os/quotes/${quoteId}/apply-rules`, {});
  const { url, sends } = await post(`/api/client-portal/proposals/${quoteId}/link`, {});
  expect(sends).toEqual([]);
  return { path: new URL(url).pathname, quoteId: quoteId as string };
}

async function openSentLink(browser: Browser, page: Page, run: string, render: 'glass' | 'default') {
  test.setTimeout(90_000);
  const staff = await browser.newPage({ viewport: page.viewportSize()! });
  try {
    await login(staff, 'admin@e2e.test');
    const { path } = await publish(staff, run);
    // Exercise the lens explicitly in visual checks. In transaction checks let
    // the production GPU detection choose the renderer, including its fallback.
    if (render === 'glass') await page.addInitScript(() => localStorage.setItem('protech-glass', 'on'));
    await page.goto(path);
  } finally { await staff.close(); }
  const cover = page.getByTestId('section-cover');
  await expect(cover).toBeVisible({ timeout: 45_000 });
  const capsule = page.locator('[data-proposal-review]');
  await expect(capsule).toBeVisible();
  await expect(capsule.getByTestId('button-review-sign')).toBeEnabled();
  if (render === 'glass') {
    await expect(capsule).toHaveAttribute('data-glass-host', '');
    await expect(capsule.locator('canvas')).toHaveCSS('pointer-events', 'none');
  } else {
    expect(await page.evaluate(() => localStorage.getItem('protech-glass'))).toBeNull();
  }
  return { cover, capsule };
}

test('a sent link shows the review capsule and adapts to forced colors', async ({ browser, page }, info) => {
  const { cover, capsule } = await openSentLink(browser, page, info.project.name, 'glass');
  // A short scope is already readable in full, including its imported heading.
  const scope = page.locator('[data-chapter=scope]');
  await expect(scope.getByText('Mount the display above the family room fireplace.')).toBeVisible();
  await expect(scope.getByRole('button', { name: /Read more/ })).toHaveCount(0);
  await cover.locator('img.is-current').evaluate((img: HTMLImageElement) => img.decode());
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({path: info.outputPath('client.png'), animations:'disabled', scale:'css'});
  const review = page.getByTestId('button-review-sign');
  await expect(review).toHaveText('Accept & Pay');
  await expect(review).toHaveCSS('background-color', 'rgb(255, 254, 250)');
  await expect(review).toHaveCSS('color', 'rgb(34, 33, 31)');
  const coverAmount = page.getByTestId('text-cover-total');
  const label = capsule.getByText('Project Total', { exact: true });
  await expect.poll(async () => {
    const [pill, caption, amount] = await Promise.all([capsule.boundingBox(), label.boundingBox(), coverAmount.boundingBox()]);
    return !!pill && !!caption && !!amount && pill.x > 0 &&
      pill.x > page.viewportSize()!.width - pill.x - pill.width &&
      caption.y + caption.height <= amount.y + 1;
  }).toBe(true);
  await expect(review).not.toHaveAttribute('data-glass-host', '');
  await page.emulateMedia({ forcedColors: 'active' });
  if (await page.evaluate(() => matchMedia('(forced-colors: active)').matches)) {
    await expect(capsule.locator('canvas')).toHaveCount(0);
    await expect(capsule).toHaveCSS('backdrop-filter', 'none');
  }
  await page.emulateMedia({ forcedColors: 'none' });
  await expect(capsule).toHaveAttribute('data-glass-host', '');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('the glass review bar stays usable over both products and pricing', async ({ browser, page }, info) => {
  const { capsule } = await openSentLink(browser, page, 'glass-sections-' + info.project.name, 'glass');
  await page.evaluate(() => document.fonts.ready);
  for (const [id, name] of [['card-included', 'products'], ['card-investment', 'pricing']]) {
    const section = page.getByTestId(id);
    await section.evaluate(el => el.scrollIntoView({ behavior: 'instant' }));
    await expect(section).toBeInViewport();
    await expect(capsule).toBeInViewport({ ratio: 1 });
    await expect(capsule.locator('canvas')).toHaveCSS('pointer-events', 'none');
    await capsule.getByTestId('button-review-sign').click({ trial: true });
    await page.screenshot({path: info.outputPath(name + '.png'), animations:'disabled', scale:'css'});
  }
});

test('a sent link reprices the selected products and restores the original room total', async ({ browser, page }, info) => {
  await openSentLink(browser, page, 'products-' + info.project.name, 'default');
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByTestId('card-included')).not.toContainText(/Mobilization|Project management/i);
  await page.getByTestId('card-included').evaluate(el=>el.scrollIntoView());
  await page.screenshot({path: info.outputPath('products.png'), animations:'disabled', scale:'css'});
  const room = page.locator('.pdoc-group-head').first();
  await expect(room).toContainText('$3,000.00');
  await expect(page.locator('.pdoc-item-equipment').first()).not.toContainText('$');
  const option = page.getByRole('checkbox').filter({ hasText: 'Sonos Arc soundbar' });
  // The checkbox changes first. The room keeps its previous subtotal until
  // the server has priced this selection and the reader has applied it.
  const [price] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'POST' &&
      new URL(r.url()).pathname.endsWith('/price') && r.request().postDataJSON().choices?.options?.length === 1,
    { timeout: 20_000 }),
    option.click().then(() => expect(option).toHaveAttribute('aria-checked', 'true', { timeout: 10_000 })),
  ]);
  expect(price.status()).toBe(200);
  expect((await price.json()).groups[0].subtotalCents).toBe(399_900);
  const priced = page.getByTestId('text-total-updated');
  await expect(priced).toBeVisible({ timeout: 15_000 });
  await expect(room).toContainText('$3,999.00');
  await expect(page.locator('.pdoc-system-head').filter({ hasText: 'Audio' })).toContainText('$999.00');
  // Returning to the original selection uses the published quote immediately.
  await option.click();
  await expect(option).toHaveAttribute('aria-checked', 'false');
  await expect(priced).toHaveCount(0);
  await expect(room).toContainText('$3,000.00');
  await expect(page.locator('.pdoc-system-head').filter({ hasText: 'Audio' })).toHaveCount(0);

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('a sent link scrolls from the cover to pricing and updates support billing', async ({ browser, page }, info) => {
  await openSentLink(browser, page, 'pricing-' + info.project.name, 'default');
  await page.evaluate(() => document.fonts.ready);
  const viewPricing = page.getByRole('button', { name: 'View pricing' });
  if (info.project.use.hasTouch) await viewPricing.tap();
  else await viewPricing.click();
  const summary = page.getByTestId('card-investment');
  const heading = page.locator('#pdoc-investment');
  // The cover focuses the heading first, then smoothly scrolls the section
  // to its CSS margin. Wait for that destination before capturing pricing.
  await expect(heading).toBeFocused();
  await expect.poll(() => summary.evaluate(section => {
    const reader = section.closest('.proposal-reader')!;
    const top = section.getBoundingClientRect().top - reader.getBoundingClientRect().top;
    return Math.abs(top - parseFloat(getComputedStyle(section).scrollMarginTop));
  }), { timeout: 15_000 }).toBeLessThanOrEqual(1);
  await expect(summary).toBeInViewport();
  await expect(summary).toContainText('Project Mobilization, Logistics & Closeout');
  await expect(heading).toBeInViewport();
  await page.screenshot({path: info.outputPath('pricing.png'), animations:'disabled', scale:'css'});
  await expect(summary.getByRole('rowheader').nth(1)).toHaveText('Installation & labor');
  await expect(page.getByTestId('summary-plan')).toContainText('Recommended · Not selected');
  const total = await page.getByTestId('text-total').innerText();
  const priced = page.getByTestId('text-total-updated');
  const priority = page.getByTestId('plan-p1');
  const none = page.getByTestId('plan-none');
  const frequency = page.getByLabel('Support billing frequency');
  // Both billing frequencies use the same confirmation marker. First require a fresh
  // response for this selection, then verify what the customer actually sees.
  async function verifyPriority(cadence: 'annual' | 'monthly', choose: () => Promise<unknown>) {
    const [price] = await Promise.all([
      page.waitForResponse(response => {
        if (response.request().method() !== 'POST' || !new URL(response.url()).pathname.endsWith('/price')) return false;
        const choices = response.request().postDataJSON().choices;
        return choices?.plan === 'p1' && choices.cadence === cadence;
      }, { timeout: 20_000 }),
      choose(),
    ]);
    expect(price.status()).toBe(200);
    expect((await price.json()).supportMonthlyCents).toBe(16_900);
    await expect(frequency).toHaveValue(cadence);
    await expect(priced).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('summary-plan')).toContainText(cadence === 'annual' ? '$1,825.20/year' : '$169.00/month');
  }
  await expect(none).toHaveAttribute('tabindex', '0');
  await verifyPriority('annual', () => priority.click());
  await verifyPriority('monthly', () => frequency.selectOption('monthly'));
  await priority.press('Space');
  await expect(frequency).toHaveValue('monthly');
  await priority.click();
  await expect(frequency).toHaveValue('monthly');
  await priority.press('End');
  await expect(none).toBeFocused();
  await expect(none).toHaveAttribute('aria-checked', 'true');
  await expect(frequency).toBeHidden();
  await none.press('ArrowDown');
  await expect(page.getByTestId('plan-p0')).toBeFocused();
  await verifyPriority('annual', () => page.keyboard.press('ArrowRight'));
  await expect(priority).toBeFocused();
  await expect(priority).toHaveAttribute('aria-checked', 'true');
  await expect(none).toHaveAttribute('tabindex', '-1');
  await expect(page.getByTestId('text-total')).toHaveText(total);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('the presenter can navigate privately between sections of a sent proposal', async ({ browser, page }, info) => {
  // Keep the same limit as the reader journeys on the software GPU.
  test.setTimeout(90_000);
  const staff = await browser.newPage({ viewport: page.viewportSize()! });
  try {
    await login(staff, 'admin@e2e.test');
    const { quoteId } = await publish(staff, 'presenter-' + info.project.name);
    await staff.goto('/proposals/quotes/'+quoteId+'?tab=overview');
    await staff.getByRole('button', {name:'Present', exact:true}).click();
    await expect(staff).toHaveURL('/proposals/quotes/'+quoteId+'/preview?present=scroll');
    await expect(staff.getByRole('main', {name:'Scrolling proposal'})).toBeVisible();
    await expect(staff.getByTestId('bar-accept')).toHaveCount(0);
    await staff.getByRole('button',{name:'Switch to animated slides'}).click();
    await staff.getByRole('button',{name:'Explore proposal'}).click();
    await expect(staff.getByRole('button',{name:'Next section'})).toBeVisible();
    await expect(staff.locator('[data-chapter]')).toHaveCount(1);
    await staff.getByRole('button',{name:'Contents', exact:true}).click();
    const contents = staff.getByRole('dialog', { name: 'Proposal contents' });
    await expect(contents).toHaveCSS('background-color', /^rgb\(/);
    await expect(contents).toHaveCSS('backdrop-filter', 'none');
    await contents.getByRole('button',{name:/Products/}).click();
    await expect(staff.getByTestId('card-included')).toBeVisible();
    await expect(staff.getByTestId('bar-accept')).toHaveCount(0);
    await staff.locator('[data-chapter] header img').evaluate((img: HTMLImageElement) => img.decode());
    await staff.screenshot({path: info.outputPath('slides.png'), animations:'disabled', scale:'css'});
    await staff.keyboard.press('Escape');
    await expect(staff.getByRole('link',{name:'Back to editor'})).toBeVisible();
  } finally { await staff.close(); }
});

test('long proposal introductions expand independently and print in full', async ({ browser, page }, info) => {
  const staff = await browser.newPage();
  const first = 'Mount a TV in the family room and add kitchen speakers.';
  const last = 'Test the wall keypad and demonstrate each room separately.';
  try {
    await login(staff, 'admin@e2e.test');
    const { path } = await publish(staff, 'reader-' + info.project.name, [
      first, 'Family room', 'Confirm the display location and route the signal cables inside the wall.',
      'Walkthrough', last,
    ].join('\n\n'));
    await page.addInitScript(() => localStorage.setItem('protech-glass', 'off'));
    await page.goto(path);
    const about = page.locator('[data-chapter=summary]');
    const scope = page.locator('[data-chapter=scope]');
    const bar = page.getByTestId('bar-accept');
    const review = page.getByTestId('button-review-sign');
    await expect(review).toHaveCount(1);
    await expect(bar).toBeInViewport();
    await expect(bar.locator('canvas')).toHaveCount(0);
    await expect(bar.locator('[data-proposal-review]')).toHaveCSS('backdrop-filter', 'none');
    const clearFooter = () => bar.evaluate(el => {
      const paper = el.parentElement!.querySelector('.proposal-reader')!;
      const safeBottom = paper.getBoundingClientRect().bottom - parseFloat(getComputedStyle(paper).scrollPaddingBottom);
      return safeBottom <= el.getBoundingClientRect().top + 1;
    });
    await expect.poll(clearFooter).toBe(true);
    const more = scope.getByRole('button', { name: /Read more/ });
    const profile = about.getByRole('button', { name: /Read more/ });
    await expect(profile).toHaveAttribute('aria-expanded', 'false');
    await expect(scope.getByText(first).filter({ visible: true })).toHaveCount(1);
    await expect(scope.getByText(last)).toBeHidden();
    await more.press('Enter');
    const less = scope.getByRole('button', { name: /Show less/ });
    await expect(less).toHaveAttribute('aria-expanded', 'true');
    await expect(scope.getByRole('heading', {name: 'Family room'})).toBeVisible();
    await expect(scope.getByRole('heading', {name: 'Walkthrough'})).toBeVisible();
    await expect(scope.getByText(last)).toBeVisible();
    await expect(profile).toHaveAttribute('aria-expanded', 'false');
    await less.press('Space');
    await expect(scope.getByText(last)).toBeHidden();
    // Tab focus must raise a partially covered choice above the review capsule.
    const option = page.getByRole('checkbox').filter({ hasText: 'Sonos Arc soundbar' });
    await option.evaluate(el => {
      const paper = el.closest('.proposal-reader')!;
      const footer = document.querySelector('[data-testid=bar-accept]')!;
      paper.scrollTop += el.getBoundingClientRect().top - footer.getBoundingClientRect().top;
    });
    await option.focus();
    await expect.poll(() => option.evaluate(el =>
      el.getBoundingClientRect().bottom <= document.querySelector('[data-testid=bar-accept]')!.getBoundingClientRect().top + 1
    )).toBe(true);
    const paper = page.locator('.proposal-reader');
    await scope.evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
    // WebKit dispatches scroll during the next render. Emulate printing from
    // the visible frame, not an in-flight programmatic scroll.
    const readingPosition = await paper.evaluate(el => new Promise<number>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(el.scrollTop)))));
    expect(readingPosition).toBeGreaterThan(0);
    await page.emulateMedia({ media: 'print' });
    await expect(scope.getByText(first).filter({ visible: true })).toHaveCount(1);
    await expect(scope.getByText(last)).toBeVisible();
    await expect(about.getByRole('heading', { name: 'Philosophy' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Read more|Show less/ })).toHaveCount(0);
    await page.emulateMedia({ media: 'screen' });
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(scope.getByText(last)).toBeHidden();
    await expect.poll(() => paper.evaluate(el => el.scrollTop)).toBeCloseTo(readingPosition, 0);
    await expect(bar).toBeInViewport();
    await expect.poll(clearFooter).toBe(true);
    await review.click();
    await expect(page.getByTestId('card-accept')).toBeInViewport();
    await expect(bar).toBeHidden();
    await expect(page.getByTestId('button-sign-accept')).toBeDisabled();
  } finally { await staff.close(); }
});
