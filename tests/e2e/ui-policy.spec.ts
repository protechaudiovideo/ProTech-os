import { expect, test } from '@playwright/test';
import { login } from './login';

test('buttons, menu choices and dialogs stay solid beside glass search', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  await page.evaluate(() => localStorage.setItem('protech-glass', 'on'));
  await page.goto('/design');
  const primary = page.getByTestId('design-button-primary');
  await expect(primary).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
  if (!isMobile) await expect(page.locator('[data-glass-host] > #global-search-input')).toBeAttached();
  await expect(page.locator('[data-design-search] > [aria-label="Sample search"]')).toBeVisible();
  await expect(primary.locator(':scope > canvas')).toHaveCount(0);
  await expect(primary).toHaveCSS('color','rgb(255, 255, 255)');
  await expect(primary).toHaveCSS('background-color','rgb(43, 165, 247)');
  await expect(primary).toHaveCSS('font-size', '14px');
  await expect(page.locator('[data-clear-control=outline] canvas')).toHaveCount(0);
  const sample = page.getByLabel('Sample search');
  expect(await sample.evaluate(el => getComputedStyle(el, '::placeholder').fontSize)).toBe('14px');
  for (const [key, role] of [['menu', 'menu'], ['select', 'listbox'], ['dialog', 'dialog']] as const) {
    await page.getByTestId('design-kit-' + key).click();
    const surface = page.getByRole(role).last();
    await expect(surface).toBeVisible();
    if (role === 'dialog') {
      await expect(surface.locator(':scope > canvas')).toHaveCount(0);
    } else {
      await expect(surface.locator(':scope > canvas')).toHaveCount(0);
      await expect(surface.getByRole(role === 'menu' ? 'menuitem' : 'option').first()).toHaveCSS('font-size', '14px');
    }
    await page.keyboard.press('Escape');
    await expect(surface).toBeHidden();
  }
});

test('directory filters and payment summaries stay reachable without sideways scrolling', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  await page.setViewportSize({ width: isMobile ? 320 : 1440, height: 852 });
  for (const [route, name] of [['customers', 'clients'], ['projects', 'projects'], ['products', 'products']]) {
    await page.goto('/' + route);
    const search = page.getByLabel('Search ' + name, { exact: true });
    await expect(search).toBeVisible();
    const row = page.getByTestId('page-toolbar');
    await expect(row.locator('.pilot-dock input')).toHaveCount(1);
    await expect(page.locator('.pilot-sections:visible, [data-testid="section-picker"]:visible')).toHaveCount(1);
    const field = (await search.boundingBox())!;
    expect(field.height).toBeLessThanOrEqual(isMobile ? 44 : 36);
    if (isMobile) {
      expect(field.y).toBeGreaterThan(740);
    } else {
      const title = (await row.getByRole('heading').boundingBox())!;
      expect(field.x).toBeGreaterThan(title.x + title.width);
      expect(field.x).toBeGreaterThan(840);
      expect(Math.abs(field.y + field.height / 2 - title.y - title.height / 2)).toBeLessThan(2);
    }
    await search.fill('Example');
    await search.clear();
    if (route === 'projects') {
      const stage = page.getByTestId('group-project-stage').locator('select');
      await expect(stage).toBeInViewport({ ratio: 0.99 });
      expect((await stage.boundingBox())!.width).toBeGreaterThan(60);
      await stage.selectOption({ index: 1 });
      await stage.selectOption('');
    }
  }
  await page.goto('/payments');
  for (const id of ['stat-pending', 'select-payment-status', 'select-payment-method-filter']) {
    await expect(page.getByTestId(id)).toBeInViewport({ ratio: 0.99 });
  }
});

test('status controls fit on narrow phones and document titles have space beside the tablet sidebar', async ({ page, baseURL }, info) => {
  await login(page, 'admin@e2e.test');
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/auto-sms');
  await expect(page.getByTestId('stat-confirmed')).toBeVisible();
  const stats = page.locator('[data-testid^="stat-"]');
  // Keep all four summaries on one line without clipping their labels.
  expect(await stats.evaluateAll(rows => new Set(rows.map(row => row.getBoundingClientRect().top)).size)).toBe(1);
  expect(await stats.evaluateAll(rows => rows.every(row => row.scrollWidth <= row.clientWidth + 1))).toBe(true);

  // An empty workspace shows a welcome panel instead of the board's stage tabs.
  const workspace = '/api/proposals/workspace';
  let { revision } = await (await page.request.get(workspace)).json();
  async function save(command: object) {
    const response = await page.request.post(workspace, { headers: { Origin: baseURL! }, data: { command, revision } });
    await expect(response).toBeOK();
    const saved = await response.json();
    revision = saved.revision;
    return saved.selectedId;
  }
  const name = `Media room ${info.project.name} ${Date.now().toString(36)}`;
  const clientId = await save({ type: 'client.save', client: { name: `Layout fixture ${name}` } });
  await save({ type: 'opportunity.create', clientId, name });
  await page.goto('/proposals/opportunities');
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  const tabs = page.locator('.board-pick-chip');
  await expect(tabs.first()).toBeVisible();
  expect(await tabs.evaluateAll(rows => rows.every(row => row.scrollWidth <= row.clientWidth + 1))).toBe(true);
  await page.route('**/api/sign/documents', route => route.fulfill({ json: [{
    id: 'review', title: 'Change order for the family room audio installation', status: 'Completed',
    createdAt: '2026-01-01T12:00:00Z', updatedAt: '2026-01-01T12:00:00Z', recipients: [], fields: [], pageCount: 2,
  }] }));
  await page.goto('/sign/documents');
  const status = page.getByTestId('select-status');
  const sort = page.getByTestId('select-sort');
  await expect(status).toBeVisible();
  await expect(sort).toBeVisible();
  expect((await status.boundingBox())!.y).toBe((await sort.boundingBox())!.y);
  await page.setViewportSize({ width: 820, height: 900 });
  const title = page.getByText('Change order for the family room audio installation');
  await expect(title).toBeVisible();
  expect((await title.boundingBox())!.height).toBeLessThan(80);
  await expect(page.getByTestId('select-sort')).toBeInViewport({ ratio: 0.99 });
});

test('the shared kit keeps clear actions, selectable controls and directory rows consistent', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/design');
  const primary = page.getByTestId('design-button-primary');
  await expect(primary).toHaveCSS('border-radius', '999px');
  await expect(primary).toHaveCSS('background-image', 'none');
  const rows = page.getByTestId('design-list').locator('ul');
  await expect(rows).toHaveCSS('border-radius', '12px');
  await expect(rows).toHaveCSS('box-shadow', 'none');
  const segment = page.getByTestId('design-segmented');
  const target = segment.getByRole('button').nth(1);
  await target.click();
  await expect(target).toHaveAttribute('aria-pressed', 'true');
  await expect(segment.locator('[aria-pressed=true]')).toHaveCount(1);
  for (const id of ['check', 'switch']) {
    const choice = page.locator('#design-kit-' + id);
    await expect(choice).toBeChecked();
    await choice.focus();
    await page.keyboard.press('Space');
    await expect(choice).not.toBeChecked();
    await choice.click();
    await expect(choice).toBeChecked();
  }
  for (const [key, role] of [['select', 'listbox'], ['menu', 'menu']] as const) {
    const trigger = page.getByTestId('design-kit-' + key);
    await trigger.click();
    const popup = page.getByRole(role).last();
    await expect(popup).toHaveCSS('border-radius', '14px');
    await expect(popup.getByRole(key === 'select' ? 'option' : 'menuitem').first()).toHaveCSS('border-radius', '10px');
    await page.keyboard.press('Escape');
    await expect(popup).toBeHidden();
  }
});

test('shared search stays usable with the renderer enabled and with solid surfaces', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.evaluate(() => localStorage.setItem('protech-glass', 'on'));
  await page.goto('/proposals/projects');
  const pill = page.locator('.pilot-dock [data-design-search="page"]');
  const input = pill.locator('input');
  // Projects loads its workspace after the shell mounts. Software WebGL can
  // keep that loading state visible beyond the normal five-second assertion.
  await expect(input).toBeVisible({ timeout: 15_000 });
  await expect(pill).toHaveAttribute('data-glass-host', '');
  const canvas = pill.locator('canvas');
  await expect(canvas).toHaveAttribute('aria-hidden', 'true');
  await expect(canvas).toHaveCSS('pointer-events', 'none');
  await input.fill('Smith');
  await expect(input).toBeFocused();
  await expect(page.locator('[data-shell-main] [data-glass-host]:not([data-clear-control],[data-design-search],[role=tablist])')).toHaveCount(0);
  await page.emulateMedia({ forcedColors: 'active' });
  if (await page.evaluate(() => matchMedia('(forced-colors: active)').matches)) {
    await expect(canvas).toHaveCount(0);
    await expect(input).toHaveValue('Smith');
    await expect(input).toBeFocused();
  }
  await page.emulateMedia({ forcedColors: 'none' });
  await expect(canvas).toHaveCount(1);
});

test('device opt-out keeps both CSS and rendered glass off', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('protech-glass', 'off'));
  await login(page, 'admin@e2e.test');
  await page.goto('/inventory/staging');
  const search = page.locator('.pilot-search');
  await expect(search.locator('input')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-solid-surfaces', '');
  await expect(page.locator('[data-glass-host]')).toHaveCount(0);
  await expect(search).toHaveCSS('backdrop-filter', 'none');
  await expect(search).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await search.locator('input').fill('test');
  await expect(search.locator('input')).toBeFocused();
});

test('a long detail title keeps its back arrow and single action beside it on phones', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone toolbar');
  await login(page, 'admin@e2e.test');
  const id = '00000000-0000-4000-8000-000000000000';
  const createdAt = '2026-12-21T15:30:00Z';
  await page.route('**/api/proposals/os/consultations/' + id, route => route.fulfill({ json: {
    id, createdAt, recordedAt: createdAt, title: 'Dining room audio consultation', status: 'needs_person',
    statusLabel: 'Needs review', suggestions: [], ready: {}, segments: [], runs: [], openQuestionList: [],
  } }));
  await page.route('**/api/proposals/os/consultations/estimates/native/' + id, route => route.fulfill({ json: { run: null } }));
  await page.route('**/api/purchasing/returns/' + id, route => route.fulfill({ json: {
    id, createdAt, requestedAt: createdAt, quantity: 2, itemName: 'Surface mount bracket', status: 'closed',
    vendor: 'North Supply', statusLabel: 'Closed', createdByName: 'Sam', reason: 'Mounting depth changed',
  } }));
  for (const [prefix, title] of [
    ['/proposals/consultations/', 'Dining room audio consultation'],
    ['/protrack/returns/', 'Surface mount bracket'],
  ]) {
    await page.goto(prefix + id);
    const bar = page.getByTestId('page-toolbar');
    await expect(bar.locator('h1')).toContainText(title);
    for (const width of [320, 393]) {
      await page.setViewportSize({ width, height: 852 });
      const heading = (await bar.locator('h1').boundingBox())!;
      for (const selector of ['[data-app-back]', '.page-actions']) {
        const control = (await bar.locator(selector).boundingBox())!;
        expect(control.y + control.height / 2).toBeGreaterThanOrEqual(heading.y);
        expect(control.y + control.height / 2).toBeLessThanOrEqual(heading.y + heading.height);
      }
      expect(await bar.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
  }
});

test('activity leaves the app name readable without expanding the phone header', async ({page}) => {
  await login(page, 'admin@e2e.test');
  await page.setViewportSize({width:320,height:568});
  for (const path of ['/projects', '/layout', '/inventory', '/protrack']) {
    await page.goto(path);
    const header = page.locator('[data-shell-header]');
    const title = header.getByTestId('text-app-title');
    await expect(header.getByRole('link', {name:'Activity',exact:true})).toBeVisible();
    await page.evaluate(() => { document.documentElement.style.fontSize = '125%'; });
    await expect.poll(() => title.evaluate(el => Math.max(el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight))).toBeLessThanOrEqual(1);
    const report = header.getByRole('button', { name: 'Report a bug', exact: true });
    await expect(report).toBeInViewport({ ratio: 1 });
    await report.click({ trial: true });
    await header.getByRole('link', { name: 'Activity', exact: true }).click({ trial: true });
    const sizes = await header.evaluate(el => [el.clientHeight, parseFloat(getComputedStyle(el).minHeight)]);
    expect(sizes[0]).toBeLessThanOrEqual(sizes[1] + 1);
  }
});
