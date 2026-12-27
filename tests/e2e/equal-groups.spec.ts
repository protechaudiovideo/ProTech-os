import { expect, test, type Locator } from '@playwright/test';
import { login } from './login';

async function expectPeers(group: Locator) {
  const peers = group.locator(':scope > button:visible');
  await expect(peers.first()).toBeVisible();
  await group.evaluate(() => document.fonts.ready.then(() => {}));
  const cells = await peers.evaluateAll(buttons => buttons.map(button => {
    const box = button.getBoundingClientRect();
    const contents = button.lastElementChild!;
    return {
      name: (button as HTMLElement).innerText,
      width: box.width, height: box.height, top: box.top,
      overflow: Math.max(button.scrollWidth - button.clientWidth, contents.scrollWidth - contents.clientWidth),
    };
  }));
  expect(cells.length).toBeGreaterThan(1);
  for (const cell of cells) {
    const report = JSON.stringify(cells);
    expect(Math.abs(cell.width - cells[0].width), report).toBeLessThanOrEqual(1);
    expect(Math.abs(cell.height - cells[0].height), report).toBeLessThanOrEqual(1);
    expect(Math.abs(cell.top - cells[0].top), report).toBeLessThanOrEqual(1);
    expect(cell.overflow, report).toBeLessThanOrEqual(1);
  }
  await expect(group).toBeVisible();
  expect(await group.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  return cells.map(cell => cell.width);
}

// All can be last (CRM / Photos) or first (Accounting). Count the original
// choices before lifting All so a four-choice filter never rejoins its peers.
async function expectFilterPeers(group: Locator, total: number, isMobile: boolean) {
  await expect(group.locator('button')).toHaveCount(total);
  const summary = group.locator('[data-choice-summary]');
  await expect(summary).toHaveCount(isMobile ? 1 : 0);
  if (isMobile) {
    const all = summary.locator('button');
    await expect(all).toHaveAccessibleName('All');
    await expect(all).toBeVisible();
    const button = (await all.boundingBox())!;
    const row = (await group.locator(':scope > button').first().boundingBox())!;
    expect(button.y + button.height).toBeLessThan(row.y);
    await expect(group.locator('[data-glass-highlight]')).toBeHidden();
  }
  expect(await expectPeers(group)).toHaveLength(isMobile ? total - 1 : total);
}

test('changing a filter or board stage keeps its peers aligned and keyboard reachable', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/design');
  const filters = page.getByTestId('design-segmented');
  const widths = await expectPeers(filters);
  const delivered = page.getByTestId('design-seg-delivered');
  await delivered.focus();
  await page.keyboard.press('Space');
  await expect(delivered).toHaveAttribute('aria-pressed', 'true');
  expect(await expectPeers(filters)).toEqual(widths);

  const stages = page.getByRole('tablist', { name: 'Stage' });
  const tabs = stages.getByRole('tab');
  expect(await expectPeers(stages)).toHaveLength(4);
  const strip = page.locator('.tab-strip').filter({ has: stages });
  await expect.poll(() => strip.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await expect(strip).not.toHaveAttribute('data-fade-right');
  await expect(strip).not.toHaveAttribute('data-fade-left');
  await tabs.first().focus();
  await page.keyboard.press('End');
  await expect(tabs.last()).toBeFocused();
  await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await expect(tabs.first()).toBeFocused();
});

test('filter peers stay equal with All above on phones and inline on desktop', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  await page.setViewportSize({ width: isMobile ? 320 : 1440, height: 852 });
  await page.goto('/jobs');
  const jobs = page.getByTestId('tab-active');
  const views = page.getByRole('tablist').filter({ has: jobs });
  const widths = await expectPeers(views);
  await jobs.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('tab-complete')).toHaveAttribute('aria-selected', 'true');
  expect(await expectPeers(views)).toEqual(widths);

  await page.goto('/projects');
  await expectFilterPeers(page.getByRole('group', { name: 'Status', exact: true }), 4, isMobile);
  await page.goto('/photos');
  const scopes = page.getByRole('group', { name: 'Which projects' });
  await expectFilterPeers(scopes, 5, isMobile);
  await expect(scopes.getByRole('button', { name: 'Consultations' })).toBeVisible();
  await page.goto('/accounting');
  await expectFilterPeers(page.getByRole('tablist', { name: 'Show' }), 5, isMobile);
});
