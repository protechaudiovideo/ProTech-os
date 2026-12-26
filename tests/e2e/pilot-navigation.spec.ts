import { test, expect } from '@playwright/test';
import { login } from './login';

const routes = [
  ['/inventory/staging', 'Staging', 'Low stock', '/inventory/low-stock'],
  ['/proposals/opportunities', 'Opportunities', 'Projects', '/proposals/projects'],
  ['/invoices', 'Invoices', 'Payments', '/payments'],
] as const;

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
    for (const width of isMobile ? [320, 393] : [768, 820, 1040, 1060, 1440]) {
      await page.setViewportSize({ width, height: 852 });
      await expect.poll(async () => Number(await picker.isVisible()) + Number(await sections.isVisible())).toBe(1);
      const field = (await search.boundingBox())!;
      const bar = (await row.boundingBox())!;
      const end = (await row.locator('.pilot-more').boundingBox())!;
      await expect(more).toBeVisible();
      const trigger = (await more.boundingBox())!;
      expect(trigger.width, `${name} options button at ${width}px`).toBe(trigger.height);
      expect(bar.x + bar.width - end.x - end.width).toBeLessThanOrEqual(25);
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
        if (width === 1440) expect(field.x).toBeGreaterThan(width - 600);
      }
    }
    if (isMobile) {
      await picker.click();
      if (name === 'Opportunities') {
        await expect(page.getByRole('menuitem', { name: 'Engineering' })).toBeVisible();
      }
      await expect(page.getByRole('menuitem', { name, exact: true })).toHaveAttribute('aria-current', 'page');
      await page.getByRole('menuitem', { name: next, exact: true }).click();
    } else {
      await sections.getByRole('link', { name: next, exact: true }).click();
    }
    await expect.poll(() => new URL(page.url()).pathname).toBe(target);
    await expect(row).toHaveCount(0);
  }
});

test('D-Tools dock actions match across proposal lists and stay solid over rows', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  for (const width of isMobile ? [320, 393] : [820, 1440]) {
    await page.setViewportSize({ width, height: 852 });
    const sizes = [];
    for (const list of ['opportunities', 'projects']) {
      await page.goto('/proposals/' + list);
      const sync = page.getByRole('button', { name: 'Sync with D-Tools' });
      await expect(sync).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const metrics = await sync.evaluate(el => {
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.fillStyle = getComputedStyle(el).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        const { width, height } = el.getBoundingClientRect();
        return { w: Math.round(width), h: Math.round(height), alpha: ctx.getImageData(0, 0, 1, 1).data[3] };
      });
      if (isMobile) expect(metrics.alpha).toBe(255);
      if (width === 320 || width === 820) expect(metrics.w).toBe(metrics.h);
      else await expect(sync.getByText('Sync', { exact: false }).first()).toBeVisible();
      sizes.push([metrics.w, metrics.h]);
    }
    expect(sizes[0]).toEqual(sizes[1]);
  }
});
