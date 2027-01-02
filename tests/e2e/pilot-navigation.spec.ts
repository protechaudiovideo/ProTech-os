import { test, expect, type Page } from '@playwright/test';
import { login } from './login';

const routes = [
  ['/inventory/staging', 'Staging', 'Low stock', '/inventory/low-stock'],
  ['/proposals/opportunities', 'Opportunities', 'Projects', '/proposals/projects'],
  ['/invoices', 'Invoices', 'Payments', '/payments'],
] as const;

async function checkTitleRow(page: Page) {
  const toolbar = page.locator('.pilot-row');
  await expect(page.locator('[data-shell-header] nav')).toHaveCount(0);
  const sections = toolbar.locator('.pilot-sections');
  await expect(sections).toBeVisible();
  const title = (await toolbar.getByRole('heading').boundingBox())!;
  const links = (await sections.boundingBox())!;
  expect(links.x).toBeGreaterThan(title.x + title.width);
  expect(Math.abs(links.y + links.height / 2 - title.y - title.height / 2)).toBeLessThan(2);
  expect(await toolbar.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
}

test('desktop sections stay with the title across apps and both Finance toolbars', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop section links');
  await page.setViewportSize({ width: 1440, height: 852 });
  await login(page, 'admin@e2e.test');
  await page.goto('/accounting');
  const nav = page.getByRole('navigation', { name: 'Finance sections' });
  for (const name of ['Accounting', 'Invoices', 'Payments', 'Account balances']) {
    if (name !== 'Accounting') await nav.getByRole('link', { name, exact: true }).click();
    await expect(nav.locator('[aria-current=page]')).toHaveText(name);
    await checkTitleRow(page);
  }
  for (const path of ['/customers', '/jobs', '/purchasing', '/timeclock']) {
    await page.goto(path);
    await checkTitleRow(page);
  }
});

test('pilot pages have one section switcher and one right-aligned toolbar or mobile dock', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  for (const [path, name, next, target] of routes) {
    await page.goto(path);
    const row = page.getByTestId('pilot-header');
    await expect(row.getByRole('heading', { name, exact: true })).toBeVisible();
    await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
    const picker = page.getByTestId('section-picker');
    const sections = page.locator('.pilot-sections');
    const search = row.locator('input');
    const more = row.locator('.pilot-more').getByRole('button');
    await expect(search).toBeVisible();
    for (const width of isMobile ? [320, 393] : [768, 820, 1040, 1060, 1280, 1440]) {
      await page.setViewportSize({ width, height: 852 });
      await expect.poll(async () => Number(await picker.isVisible()) + Number(await sections.isVisible())).toBe(1);
      const field = (await search.boundingBox())!;
      const bar = (await row.boundingBox())!;
      const end = (await row.locator('.pilot-more').boundingBox())!;
      await expect(more).toBeVisible();
      const trigger = (await more.boundingBox())!;
      expect(trigger.width, `${name} options button at ${width}px`).toBe(trigger.height);
      const trailing = bar.x + bar.width - end.x - end.width;
      expect(trailing, `${name} options at ${width}px`).toBeGreaterThanOrEqual(0);
      expect(trailing).toBeLessThanOrEqual(25);
      expect(await row.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      if (isMobile) {
        expect(field.y).toBeGreaterThan(700);
        const wrapper = row.locator('.pilot-dock');
        await expect(wrapper).toHaveCSS('background-image', 'none');
        await expect(wrapper).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        await expect(wrapper).toHaveCSS('backdrop-filter', 'none');
      } else {
        expect(field.y).toBeLessThan(bar.y + bar.height);
        const heading = (await row.getByRole("heading").boundingBox())!;
        expect(field.x).toBeGreaterThan(heading.x + heading.width);
        if (width >= 1280) await checkTitleRow(page);
        // Search, optional filter, primary action and options form a single trailing group.
        // Label widths vary by system font. Check each adjacent gap against the toolbar's own spacing.
        const gaps = await row.evaluate(el => {
          const controls = Array.from(el.querySelectorAll('.pilot-search, .pilot-filter, .pilot-action, .pilot-more'))
            .map(item => item.getBoundingClientRect()).sort((a, b) => a.left - b.left);
          return { expected: parseFloat(getComputedStyle(el).columnGap),
            actual: controls.slice(1).map((box, i) => box.left - controls[i].right) };
        });
        for (const gap of gaps.actual) expect(Math.abs(gap - gaps.expected)).toBeLessThanOrEqual(1);
      }
    }
    if (isMobile) {
      await picker.click();
      if (name === 'Opportunities') {
        await expect(page.getByRole('menuitem', { name: 'Engineering' })).toBeVisible();
      }
      if (name === 'Staging') {
        await expect(page.getByRole('menuitem', { name: /Staging|Project reservations|Organize/ })).toHaveCount(0);
      }
      await expect(page.getByRole('menuitem', { name: name === 'Staging' ? 'Inventory' : name, exact: true })).toHaveAttribute('aria-current', 'page');
      await page.getByRole('menuitem', { name: next, exact: true }).click();
    } else {
      await sections.getByRole('link', { name: next, exact: true }).click();
    }
    await expect.poll(() => new URL(page.url()).pathname).toBe(target);
    await expect(row).toHaveCount(0);
  }
});

test('Opportunities keeps the stage and options reachable on a narrow screen with enlarged text', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 });
  await login(page, 'admin@e2e.test');
  await page.goto('/proposals/opportunities?stage=on_hold');
  await page.evaluate(() => { document.documentElement.style.fontSize = '125%'; });
  const row = page.getByTestId('pilot-header');
  const stage = row.getByRole('button', { name: 'Stage filter: On hold' });
  await expect(stage).toBeInViewport({ ratio: 1 });
  await expect(row.getByRole('button', { name: 'Opportunity options' })).toBeInViewport({ ratio: 1 });
  expect(await row.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await stage.click();
  await expect(page.getByRole('menuitemradio', { name: /On hold/ })).toBeChecked();
  await page.getByRole('menuitemradio', { name: /Active/ }).click();
  await expect(row.getByRole('button', { name: 'Stage filter: Active' })).toBeVisible();
});

test('D-Tools sync stays in list options, away from search and primary actions', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  const requests: string[] = [];
  page.on('request', req => { if (req.url().includes('/dtools_sync')) requests.push(req.url()); });
  for (const list of ['opportunities', 'projects']) {
    await page.goto('/proposals/' + list);
    for (const width of isMobile ? [320, 393] : [820, 1440]) {
      await page.setViewportSize({ width, height: 852 });
      const options = page.getByRole('button', { name: list === 'projects' ? 'Project options' : 'Opportunity options' });
      await expect(options).toBeVisible();
      await expect(page.getByRole('button', { name: /sync with d-tools/i })).toHaveCount(0);
      await expect(page.locator('.pilot-dock input')).toBeVisible();
      await options.click();
      const item = page.getByRole('menuitem', { name: 'Sync with D-Tools' });
      await expect(item).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole('menuitem', { name: 'Search proposals' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(item).toBeHidden();
    }
  }
  expect(requests).toEqual([]);
  await page.getByRole('button', { name: 'Project options' }).click();
  await page.getByRole('menuitem', { name: 'Search proposals' }).click();
  await expect(page.getByRole('dialog', { name: 'Search proposals' })).toBeVisible();
});
