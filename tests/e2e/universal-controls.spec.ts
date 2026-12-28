import { expect, test, type Locator, type Page } from '@playwright/test';
import { login } from './login';

test.use({ serviceWorkers: 'block' });

const widths = (mobile: boolean) => mobile ? [320, 393] : [1440];

async function openAt(page: Page, path: string, width: number) {
  await page.setViewportSize({ width, height: 852 });
  await page.goto(path);
}

async function expectPageFits(page: Page) {
  await expect.poll(() => page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth
  )).toBeLessThanOrEqual(1);
}

// Measure the rendered text, not just the outer control. A control can fit
// while the end of its label sits under the dropdown arrow.
async function expectRoleFits(trigger: Locator) {
  await expect.poll(() => trigger.evaluate(el => {
    const label = el.querySelector(':scope > span');
    const arrow = el.querySelector('svg');
    if (!label?.textContent || !arrow) return false;
    const range = document.createRange();
    range.selectNodeContents(label);
    const text = range.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const icon = arrow.getBoundingClientRect();
    return text.width > 0 && label.scrollWidth <= label.clientWidth + 1 &&
      text.left >= box.left && text.right + 2 <= icon.left &&
      text.top >= box.top - 1 && text.bottom <= box.bottom + 1 && icon.right <= box.right + 1;
  })).toBe(true);
}

test('Automations has white thumbs in both themes and keyboard-operable disclosures', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  // Use the seeded enabled and disabled rules without changing either setting.
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(value => localStorage.setItem('protech-theme', value), theme);
    await openAt(page, '/admin/automations', isMobile ? (theme === 'dark' ? 320 : 393) : 1440);
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(theme === 'dark');
    for (const enabled of [true, false]) {
      const track = page.getByTestId('list-automations').getByRole('switch', { checked: enabled }).first();
      const thumb = track.locator('[data-slot="switch-thumb"]');
      await expect(thumb).toHaveCSS('background-color', 'rgb(255, 255, 255)');
      for (const size of ['87.5%', '125%', '']) {
        await page.evaluate(value => { document.documentElement.style.fontSize = value; }, size);
        await expect.poll(() => track.evaluate((el, checked) => {
          const handle = el.querySelector('[data-slot="switch-thumb"]')!.getBoundingClientRect();
          const rail = el.getBoundingClientRect();
          const inset = checked ? rail.right - handle.right : handle.left - rail.left;
          return Math.abs(inset - (handle.top - rail.top));
        }, enabled)).toBeLessThan(1);
      }
    }
    const rule = page.getByTestId('card-automation-proposal_accepted');
    for (const name of ['Trigger and action', 'Recent activity']) {
      const summary = rule.locator('summary').filter({ hasText: name });
      const chevron = summary.locator('[data-slot="disclosure-chevron"]');
      await expect(chevron).toBeVisible();
      await summary.press('Enter');
      await expect(summary.locator('..')).toHaveJSProperty('open', true);
      await expect(chevron).toHaveCSS('rotate', '90deg');
      await summary.press('Space');
      await expect(summary.locator('..')).toHaveJSProperty('open', false);
    }
    await expectPageFits(page);
  }
});

test('read-only automation rules preserve white switch thumbs and accessible activity', async ({ page, isMobile }) => {
  await login(page, 'pm@e2e.test');
  await openAt(page, '/admin/automations', isMobile ? 393 : 1440);
  await expect(page.getByTestId('text-read-only')).toBeVisible();
  const rule = page.getByTestId('card-automation-labor_hours');
  const control = rule.getByRole('switch');
  await expect(control).toBeDisabled();
  await expect(control.locator('[data-slot="switch-thumb"]')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await rule.locator('summary').filter({ hasText: 'Recent activity' }).press('Enter');
  await expect(rule.getByTestId('activity-labor_hours')).toBeVisible();
  await expectPageFits(page);
});

test('Roles and Users keep headers clear of dividers and role text clear of arrows', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  for (const width of widths(isMobile)) {
    await openAt(page, '/admin/roles', width);
    if (isMobile) await expect(page.getByTestId('role-filter')).toBeVisible();
    const heading = page.getByRole('columnheader').filter({ hasText: /Admin/ }).first();
    await expect(heading).toContainText(/\d+ (person|people)/);
    const insets = await heading.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(el);
      const contents = range.getBoundingClientRect();
      return [contents.top - bounds.top, bounds.bottom - contents.bottom];
    });
    expect(Math.min(...insets)).toBeGreaterThanOrEqual(5);
    await expectPageFits(page);

    await openAt(page, '/admin/users', width);
    for (const [email, role] of [['admin@e2e.test', 'Admin'], ['pm@e2e.test', 'Project Manager'], ['va@e2e.test', 'Virtual Assistant']]) {
      const row = page.getByTestId('row-user-' + email);
      const select = row.getByTestId('select-role-' + email);
      await expect(select).toContainText(role);
      await expectRoleFits(select);
      if (!isMobile) continue;
      const summary = row.locator('summary');
      await expect(summary).toContainText('Active');
      const [name, picker, more] = await Promise.all([
        summary.boundingBox(), select.boundingBox(), row.getByRole('button', { name: 'More', exact: true }).boundingBox(),
      ]);
      const centers = [name, picker, more].map(box => box!.y + box!.height / 2);
      expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(2);
      await summary.press('Enter');
      await expect(row.locator('details')).toHaveJSProperty('open', true);
      await expect(row.locator('details')).toContainText(email);
      await expectPageFits(page);
      await summary.press('Enter');
    }
    await expectPageFits(page);
  }
});

test('Auto SMS keeps a single switcher, consistent field gaps and unsaved edits across all six sections', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  const writes: string[] = [];
  await page.route('**/api/autosms/**', route => {
    if (route.request().method() === 'GET') return route.continue();
    writes.push(route.request().method());
    return route.abort();
  });
  for (const width of widths(isMobile)) {
    await openAt(page, '/auto-sms/settings', width);
    const picker = page.getByTestId('section-picker-autosms');
    const company = page.getByTestId('input-company-name');
    await expect(company).toBeVisible();
    for (const field of [company, page.getByTestId('select-send-mode')]) {
      const gap = await field.evaluate(el => {
        const label = el.closest('[data-slot="field-stack"]')!.querySelector('label')!;
        return el.getBoundingClientRect().top - label.getBoundingClientRect().bottom;
      });
      expect(gap).toBeCloseTo(6, 0);
    }
    const mode = page.getByTestId('select-send-mode');
    await expect(mode).toHaveAttribute('aria-describedby', 'sms-delivery-help');
    const helperGap = await mode.evaluate(el =>
      document.getElementById('sms-delivery-help')!.getBoundingClientRect().top - el.getBoundingClientRect().bottom
    );
    expect(helperGap).toBeCloseTo(4, 0);
    await company.fill('Temporary UI draft');
    await company.blur();
    if (isMobile) {
      await expect(page.getByTestId('tab-general')).toBeHidden();
      await picker.click();
      await expect(page.getByRole('menuitemradio')).toHaveCount(6);
      await expect(page.getByTestId('section-option-general')).toHaveAttribute('aria-checked', 'true');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toBeHidden();
    } else {
      await expect(picker).toBeHidden();
      const tabs = page.getByRole('tablist', { name: 'SMS settings' }).getByRole('tab');
      await expect(tabs).toHaveCount(6);
      expect(await tabs.evaluateAll(nodes => new Set(nodes.map(el => el.getBoundingClientRect().y)).size)).toBe(1);
    }
    for (const [id, target] of [
      ['clicksend', page.getByTestId('text-outbound-state')],
      ['scheduling', page.getByTestId('select-quiet-start')],
      ['rules', page.getByText('Scheduling Rules', { exact: true })],
      ['calendar', page.getByTestId('text-calendar-status')],
      ['optouts', page.getByTestId('input-new-optout')],
      ['general', company],
    ] as const) {
      if (isMobile) {
        await picker.click();
        await page.getByTestId('section-option-' + id).click();
      } else {
        await page.getByTestId('tab-' + id).click();
      }
      await expect(target).toBeVisible();
      await expectPageFits(page);
    }
    await expect(company).toHaveValue('Temporary UI draft');
  }
  expect(writes).toEqual([]);
});
