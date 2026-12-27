// Phone usability (docs/features/design-system.md UI-030..UI-039): the screens Ben uses on the go, at an
// iPhone-sized 375 px width, with long D-Tools-style names. Each page must not scroll sideways, must not put
// anything past the right edge (outside a strip that scrolls on purpose), must not zoom on input focus (inputs at
// 16 px or more when editing) and must not have a button or link with a tap target under 32 px. Phone project only; the data it makes carries
// the run tag so reruns and the desktop project never collide.
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

test.use({ viewport: { width: 375, height: 812 } });
test.skip(({ isMobile }) => !isMobile, 'phone layouts only');

// Controls that may stay under 32 px, each with its reason. Keep this list short.
const SMALL_OK: Array<{ match: RegExp; why: string }> = [];

interface PhoneReport { sideScroll: number; offRight: string[]; smallInputs: string[]; smallTaps: string[] }

/** What the page looks like to a thumb, measured in the browser. */
async function measure(page: Page): Promise<PhoneReport> {
  return page.evaluate(() => {
    const W = document.documentElement.clientWidth;
    // showModal makes the rest of the document inert without setting the inert attribute.
    const modal = document.querySelector('dialog:modal');
    const shown = (el: Element) => {
      if (modal && !modal.contains(el)) return false;
      // Chrome keeps rectangles for collapsed <details> descendants even
      // though they cannot be focused. Exercise their editors open in returns.
      if (!el.checkVisibility()) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !el.closest('[aria-hidden="true"], [inert]');
    };
    const name = (el: Element) => {
      const id = el.getAttribute('data-testid') ?? el.getAttribute('aria-label') ?? (el.textContent ?? '').trim().slice(0, 40);
      const r = el.getBoundingClientRect();
      return `${el.tagName.toLowerCase()} "${id}" ${Math.round(r.width)}x${Math.round(r.height)}`;
    };
    // Inside something that scrolls (or clips) sideways on purpose: a tab strip, a stage bar.
    const inScroller = (el: Element) => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (['auto', 'scroll', 'hidden', 'clip'].includes(s.overflowX) && p.scrollWidth > p.clientWidth) return true;
      }
      return false;
    };
    const all = [...document.querySelectorAll('body *')].filter(shown);
    const offRight = all.filter((el) => el.getBoundingClientRect().right > W + 2 && !inScroller(el)).map(name);
    // Buttons and links; checkboxes, switches and radios are tapped through their row label instead.
    const taps = [...document.querySelectorAll('button, a[href], [role=button], [role=tab]')]
      .filter(shown).filter((el) => !['checkbox', 'switch', 'radio'].includes(el.getAttribute('role') ?? ''));
    const smallTaps = taps.filter((el) => {
      let r = el.getBoundingClientRect();
      if (r.width >= 31.5 && r.height >= 31.5) return false; // sub-pixel layout
      // Compact controls can extend their hit area with ::before. Test actual
      // center, edges and corners so a clipped or covered extension fails.
      const offsets = [-15.75, 0, 15.75];
      const misses = () => offsets.some(dx => offsets.some(dy => !el.contains(document.elementFromPoint(
        r.left + r.width / 2 + dx, r.top + r.height / 2 + dy,
      ))));
      if (!misses()) return false;
      // A long list can pass under the floating search bar. Bring this
      // control into view and require all nine points to hit the same link.
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      r = el.getBoundingClientRect();
      return misses();
    }).map(name);
    // The control type scale is 14px at rest. Check the editing size at focus,
    // when a phone can zoom, then restore focus without scrolling the page.
    const previous = document.activeElement;
    const fields = [...document.querySelectorAll<HTMLElement>('input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=range]), textarea, select')]
      .filter(shown);
    const smallInputs = fields.filter(el => {
      el.focus({ preventScroll: true });
      const style = getComputedStyle(el);
      if (window.visualViewport?.scale !== 1) return true;
      // ChoiceField opens a custom list instead of the keyboard. Exercise
      // those triggers below and retain 16px for all native editors.
      if (el.matches('select[data-choice-field][role=combobox]')) return false;
      return parseFloat(style.fontSize) < 16;
    }).map(name);
    if (previous === document.body && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    else if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    return { sideScroll: document.documentElement.scrollWidth - W, offRight: [...new Set(offRight)].slice(0, 10), smallInputs, smallTaps: [...new Set(smallTaps)] };
  });
}

async function check(page: Page, path: string, ready: () => Promise<void>) {
  await test.step(path, async () => {
    await page.goto(path);
    await ready();
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-iphone-app', '');
      document.documentElement.style.setProperty('--safe-top', '59px');
    });
    const header = page.locator('[data-shell-header]');
    await expect(header).toHaveCSS('height', '123px');
    await expect(header).toHaveCSS('backdrop-filter', 'none');
    const toggle = (await page.getByTestId('button-sidebar-toggle').boundingBox())!;
    expect(toggle.y + toggle.height / 2, path).toBe(99);
    await page.waitForLoadState('networkidle').catch(() => {});
    const r = await measure(page);
    const small = r.smallTaps.filter((t) => !SMALL_OK.some((ok) => ok.match.test(t)));
    expect.soft(r.sideScroll, `${path}: the page scrolls sideways`).toBeLessThanOrEqual(1);
    expect.soft(r.offRight, `${path}: past the right edge`).toEqual([]);
    expect.soft(r.smallInputs, `${path}: phone focus zoom or undersized field text`).toEqual([]);
    expect.soft(small, `${path}: buttons or links under 32px`).toEqual([]);
    for (const trigger of await page.locator('select[data-choice-field][role=combobox]:enabled:visible').all()) {
      await trigger.tap();
      const menu = page.locator('[data-choice-panel]');
      await expect(menu.locator('[role=option]:focus')).toBeVisible();
      expect(await page.evaluate(() => visualViewport?.scale), path).toBe(1);
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
    }
  });
}

const title = (page: Page, text?: string | RegExp) => async () => {
  const h1 = page.getByRole('heading', { level: 1 }).first();
  await expect(h1).toBeVisible();
  if (text) await expect(h1).toHaveText(text);
};

test('the on-the-go screens fit a phone: no sideways scroll, nothing off the edge, no zoom, big enough to tap', async ({ page }, info) => {
  test.setTimeout(240_000);
  const tag = `${info.project.name}${info.retry ? `-r${info.retry}` : ''}-${Date.now().toString(36)}`;
  await login(page, 'admin@e2e.test');
  const origin = new URL(page.url()).origin;
  const h = { Origin: origin };

  // Long names, as D-Tools has them (40–60 characters).
  const customerName = `Hadley-Whitmore Residence – Lower Level Theater ${tag}`;
  const customer = await page.request.post('/api/crm/customers', {
    headers: h,
    data: { displayName: customerName, email: `phone-${tag}@example.test`, phone: '(610) 555-0142', property: { label: 'Main house', address1: '1450 Old Gulph Road, Carriage House Entrance', city: 'Villanova', state: 'PA', postalCode: '19085' } },
  });
  expect(customer.status()).toBe(201);
  const customerId = (await customer.json()).id as string;
  const lead = await page.request.post('/api/crm/leads', {
    headers: h,
    data: { customerId, title: `Whole-home audio, lower level theater and outdoor speakers ${tag}`, stage: 'discovery_call', estimatedValueCents: 4_850_000, followUp: { dueOn: new Date().toLocaleDateString('en-CA') } },
  });
  expect(lead.status()).toBe(201);

  // Proposals: a client, an opportunity and a draft proposal with long names.
  await page.goto('/proposals/overview');
  const proposalsApi = (path: string, body?: unknown) => page.evaluate(async ([p, b]) => {
    const r = await fetch(p, { method: b ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    return { status: r.status, body: await r.json() };
  }, [`/api/proposals${path}`, body] as const);
  const command = async (cmd: object) => {
    const revision = (await proposalsApi('/workspace')).body.revision;
    const r = await proposalsApi('/workspace', { command: cmd, revision });
    expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(200);
    return r.body.selectedId as string;
  };
  const clientId = await command({ type: 'client.save', client: { name: customerName, contact: 'Alexandra Featherstonehaugh-Whitmore', email: `phone-${tag}@example.test`, phone: '(610) 555-0142', address: '1450 Old Gulph Road, Carriage House Entrance, Villanova, PA 19085' } });
  const opportunityId = await command({ type: 'opportunity.create', clientId, name: `Lower level theater, whole-home audio and network ${tag}`, budgetCents: 4_850_000 });
  const quoteId = await command({ type: 'quote.create', opportunityId, title: `Lower level theater and whole-home audio proposal ${tag}` });

  // The seeded D-Tools job (tests/e2e/prepare-db.ts).
  const jobs = await (await page.request.get('/api/crm/projects?status=all&q=Theater')).json() as { items: Array<{ id: string; name: string }> };
  const job = jobs.items.find((j) => j.name === 'Theater')!;
  expect(job).toBeTruthy();

  await check(page, '/', title(page, 'Today'));
  await check(page, '/inbox', title(page));
  await check(page, '/notifications', title(page));
  await check(page, '/customers', title(page, 'Clients'));
  await check(page, `/customers/${customerId}`, title(page, customerName));
  await check(page, `/projects/${job.id}`, title(page, 'Theater'));
  await check(page, '/pipeline', async () => {
    await title(page, 'Pipeline')();
    await expect(page.getByTestId('stage-picker')).toBeVisible();
  });
  await check(page, '/projects', title(page));
  await check(page, '/proposals/overview', title(page));
  await check(page, '/proposals/opportunities', title(page));
  await check(page, '/proposals/quotes', title(page));
  await check(page, `/proposals/quotes/${quoteId}`, title(page));
  await check(page, '/proposals/clients', title(page));
  await check(page, '/proposals/projects', title(page));
  await check(page, '/purchasing', title(page));
  // Returns (Ben, Dec 13): the "Request a return" box, and ProTrack's Returns section.
  await check(page, '/purchasing/returns', async () => { await title(page, 'Returns')(); await expect(page.getByTestId('card-request-return')).toBeVisible(); });
  await check(page, '/protrack/returns', async () => { await expect(page.getByTestId('text-returns-title')).toBeVisible(); });
  await check(page, '/protrack', title(page));
  await check(page, '/inventory', title(page));
  await check(page, '/jobs', title(page));
  await check(page, '/timeclock', title(page));
  await check(page, '/sign', title(page));
  await check(page, '/sign/documents', title(page));
  await check(page, '/service', title(page));
  // Photos (docs/features/photos.md): the projects home, a project's page, All photos and a job's Photos tab.
  await check(page, '/photos', title(page, 'Projects'));
  await check(page, `/photos/job-${job.id}`, async () => { await expect(page.getByTestId('photo-project-page')).toBeVisible(); });
  await check(page, '/photos/all', title(page, 'All photos'));
  await check(page, `/projects/${job.id}?tab=photos`, async () => { await expect(page.getByTestId('tab-content-photos')).toBeVisible(); });
  // Parking tickets (docs/features/parking-tickets.md): the capture page and the list.
  await check(page, '/parking-tickets/new', title(page, 'Parking ticket'));
  await check(page, '/parking-tickets', title(page, 'Tickets'));
  // Files (docs/features/files.md): the module and a job's folder.
  await check(page, '/files', title(page));
  await check(page, `/files/job/${job.id}`, title(page));
  // The design system (D-45): the tab bar's Apps page (D-51) and the /design showcase.
  await check(page, '/more', title(page, 'Apps'));
  await check(page, '/design', async () => {
    await title(page, 'Design System')();
    // The reply target only accepts taps once a draft exists.
    await page.getByRole('textbox', { name: 'Your answer' }).fill('Preview');
    await expect(page.getByRole('button', { name: 'Preview answer' })).toBeEnabled();
  });

});

test('drawer CRM search opens the matching client on a phone', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const tag = `sidebar-${Date.now().toString(36)}`;
  const customerName = `Hadley-Whitmore Residence – Lower Level Theater ${tag}`;
  const result = await page.request.post('/api/crm/customers', {
    headers: { Origin: new URL(page.url()).origin },
    data: { displayName: customerName, email: `${tag}@example.test` },
  });
  expect(result.status()).toBe(201);
  const { id } = await result.json();
  await page.goto('/customers');
  await page.getByTestId('button-sidebar-toggle').click();
  await page.getByTestId('apps-panel').getByTestId('button-crm-search').click();
  const dialog = page.getByRole('dialog', { name: 'Search CRM' });
  const search = dialog.getByTestId('input-crm-search');
  await search.fill(tag);
  await expect(search).toBeFocused();
  await expect(search).toHaveCSS('font-size', '16px');
  await expect(dialog.getByText(customerName, { exact: true })).toBeVisible();
  const r = await measure(page);
  expect.soft(r.sideScroll).toBeLessThanOrEqual(1);
  expect.soft(r.offRight).toEqual([]);
  expect.soft(r.smallTaps.filter((t) => !SMALL_OK.some((ok) => ok.match.test(t)))).toEqual([]);
  expect(r.smallInputs).toEqual([]);
  await dialog.getByRole('link', { name: customerName }).click();
  await expect(page).toHaveURL(`/customers/${id}`);
  await expect(page.getByTestId('apps-panel')).toHaveCount(0);
});

test('boards show one stage at a time on a phone, and the stage follows a card you move', async ({ page }, info) => {
  const tag = `${info.project.name}-${Date.now().toString(36)}`;
  await login(page, 'admin@e2e.test');
  const origin = new URL(page.url()).origin;
  const lead = await page.request.post('/api/crm/leads', {
    headers: { Origin: origin },
    data: { newCustomer: { displayName: `Brandywine Valley Country Club Clubhouse ${tag}` }, title: `Clubhouse ballroom distributed audio ${tag}`, stage: 'lead' },
  });
  expect(lead.status()).toBe(201);
  await page.goto('/pipeline');
  const card = page.locator('[data-testid^="card-lead-"]', { hasText: tag });
  await expect(card).toBeVisible();
  // Only the picked stage's column shows; the others are a tap away in the picker.
  await expect(page.getByTestId('column-lead')).toBeVisible();
  await expect(page.getByTestId('column-discovery_call')).toBeHidden();
  await card.locator('[data-testid^="button-next-stage-"]').click();
  await expect(page.getByTestId('column-discovery_call')).toBeVisible();
  await expect(page.getByTestId('column-lead')).toBeHidden();
  await expect(page.getByTestId('column-discovery_call').locator('[data-testid^="card-lead-"]', { hasText: tag })).toBeVisible();
  await page.getByTestId('button-stage-pick-lead').click();
  await expect(page.getByTestId('column-lead')).toBeVisible();
  await expect(card).toBeHidden();
});

test('phone navigation keeps sticky controls and scroll targets below the status bar', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/roles');
  await expect(page.locator('meta[name="apple-mobile-web-app-status-bar-style"]')).toHaveCount(0);
  const header = page.locator('[data-shell-header]');
  const picker = page.getByTestId('role-filter');
  await expect(picker).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-iphone-app', '');
    document.documentElement.style.setProperty('--safe-top', '62px');
    window.scrollTo(0, 530);
  });
  await expect(header).toHaveCSS('height', '126px');
  await expect(header).toHaveCSS('backdrop-filter', 'none');
  await expect(page.locator('html')).toHaveCSS('scroll-padding-top', '126px');
  const row = picker.locator('..');
  await expect.poll(async () => (await row.boundingBox())!.y).toBe(126);
  await picker.click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.evaluate(() => document.documentElement.style.setProperty('--safe-top', '0px'));
  await expect.poll(async () => (await row.boundingBox())!.y).toBe(56);
});

test('tablet and phone safe areas follow the device and installation mode, even in Split View', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await login(page, 'admin@e2e.test');
  // Exercise the real pre-paint device check, including desktop-mode iPadOS.
  await page.addInitScript(() => {
    const params = new URLSearchParams(location.search);
    Object.defineProperty(navigator, 'standalone', { value: params.has('installed') });
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (' + params.get('platform') + ') AppleWebKit/605.1.15' });
  });
  for (const [platform, installed, width, inset, extra] of [
    ['Macintosh', true, 834, 24, 0],
    ['iPad', true, 390, 24, 0],
    ['iPhone', false, 390, 59, 0],
    ['iPhone', true, 390, 59, 8],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/jobs?platform=' + platform + (installed ? '&installed' : ''));
    const header = page.locator('[data-shell-header]');
    await expect(header).toBeVisible();
    await page.evaluate(px => document.documentElement.style.setProperty('--safe-top', px + 'px'), inset);
    await expect(header).toHaveCSS('height', (inset + 56 + extra) + 'px');
    await expect(header).toHaveCSS('backdrop-filter', 'none');
    const tint = await page.evaluate(() => getComputedStyle(document.body, '::before').content !== 'none');
    expect(tint).toBe(extra > 0);
    await page.evaluate(() => document.documentElement.style.setProperty('--safe-top', '0px'));
    await expect(header).toHaveCSS('height', '56px');
  }
});

test('native iPhone uses one inset, with blur behind navigation only and a solid fallback', async ({page}) => {
  await login(page, 'admin@e2e.test');
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 ProTechOS-iPhone/0.2' });
  });
  await page.goto('/more');
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-native-iphone', '');
  await expect(root).not.toHaveAttribute('data-iphone-app', '');
  await root.evaluate(el => el.style.setProperty('--safe-top', '59px'));
  const header = page.locator('[data-shell-header]');
  await expect(header).toHaveCSS('height', '115px');
  await expect(header).toHaveCSS('backdrop-filter', 'none');
  const material = () => header.evaluate(el => getComputedStyle(el, '::before').backdropFilter);
  await expect.poll(material).toContain('blur(');
  await page.getByTestId('button-sidebar-toggle').click();
  const drawer = page.getByTestId('apps-panel');
  await expect(drawer).toBeVisible();
  const list = page.getByTestId('apps-panel-list');
  const first = drawer.getByTestId('nav-home');
  await expect.poll(async () => (await first.boundingBox())!.y).toBeGreaterThanOrEqual(115);
  const footer = drawer.getByTestId('panel-sign-out');
  const y = (await footer.boundingBox())!.y;
  await list.evaluate(el => el.scrollTop = el.scrollHeight);
  await expect(footer).toBeInViewport();
  expect((await footer.boundingBox())!.y).toBe(y);
  await drawer.getByRole('button', { name: 'Close menu' }).click();
  for (const attr of ['data-solid-surfaces', 'data-native-solid']) {
    await root.evaluate((el, name) => el.setAttribute(name, ''), attr);
    await expect.poll(material).toBe('none');
    await root.evaluate((el, name) => el.removeAttribute(name), attr);
  }
  await page.emulateMedia({ forcedColors: 'active' });
  await expect.poll(material).toBe('none');
});
