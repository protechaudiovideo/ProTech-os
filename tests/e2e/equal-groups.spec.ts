import { revealCrmControl } from './crm-sections';
import { expect, test, type Locator } from '@playwright/test';
import { login } from './login';

async function expectPeers(group: Locator, layout: 'joined' | 'separate') {
  const peers = group.locator(':scope > button:visible');
  await expect(peers.first()).toBeVisible();
  await group.evaluate(() => document.fonts.ready.then(() => {}));
  const cells = await peers.evaluateAll(buttons => buttons.map(button => {
    const box = button.getBoundingClientRect();
    // Boards render the number beside or below a separate label. Measure the
    // visible content as one unit and exclude the animated background.
    const contents = Array.from(button.querySelectorAll(':scope > span:not([aria-hidden]), :scope > svg'));
    const bounds = contents.map(el => el.getBoundingClientRect());
    const style = getComputedStyle(button);
    return {
      name: (button as HTMLElement).innerText,
      width: box.width, height: box.height, top: box.top,
      left: Math.min(...bounds.map(r => r.left)) - box.left,
      right: box.right - Math.max(...bounds.map(r => r.right)),
      padding: parseFloat(style.paddingLeft),
      overflow: Math.max(...[button, ...contents].map(el => el.scrollWidth - el.clientWidth)),
    };
  }));
  expect(cells.length).toBeGreaterThan(1);
  const report = JSON.stringify(cells);
  if (layout === 'joined') {
    // Each fixture includes a short and a long label.
    const widths = cells.map(cell => cell.width);
    expect(Math.max(...widths) - Math.min(...widths), report).toBeGreaterThan(1);
    expect([12, 16], report).toContain(cells[0].padding);
  }
  for (const cell of cells) {
    if (layout === 'joined') {
      expect(Math.abs(cell.left - cells[0].padding), report).toBeLessThanOrEqual(1);
      expect(Math.abs(cell.right - cells[0].padding), report).toBeLessThanOrEqual(1);
    } else {
      expect(Math.abs(cell.width - cells[0].width), report).toBeLessThanOrEqual(1);
    }
    expect(Math.abs(cell.height - cells[0].height), report).toBeLessThanOrEqual(1);
    expect(Math.abs(cell.top - cells[0].top), report).toBeLessThanOrEqual(1);
    expect(cell.overflow, report).toBeLessThanOrEqual(1);
  }
  await expect(group).toBeVisible();
  expect(await group.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  return cells.map(cell => cell.width);
}

// All can be last (CRM) or first (Accounting). Count the original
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
  expect(await expectPeers(group, isMobile ? 'separate' : 'joined')).toHaveLength(isMobile ? total - 1 : total);
}

test('changing a filter or board stage keeps its peers aligned and keyboard reachable', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/design');
  const filters = page.getByTestId('design-segmented');
  const widths = await expectPeers(filters, 'joined');
  const delivered = page.getByTestId('design-seg-delivered');
  await delivered.focus();
  await page.keyboard.press('Space');
  await expect(delivered).toHaveAttribute('aria-pressed', 'true');
  expect(await expectPeers(filters, 'joined')).toEqual(widths);

  const stages = page.getByRole('tablist', { name: 'Stage' });
  const tabs = stages.getByRole('tab');
  expect(await expectPeers(stages, isMobile ? 'separate' : 'joined')).toHaveLength(4);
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

test('joined tabs fit their labels and separate phone filters remain equal under All', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  await page.setViewportSize({ width: isMobile ? 320 : 1440, height: 852 });
  await page.goto('/jobs');
  const jobs = page.getByTestId('tab-active');
  const views = page.getByRole('tablist').filter({ has: jobs });
  const widths = await expectPeers(views, 'joined');
  await jobs.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('tab-complete')).toHaveAttribute('aria-selected', 'true');
  expect(await expectPeers(views, 'joined')).toEqual(widths);

  await page.goto('/projects');
  await expectFilterPeers(page.getByRole('group', { name: 'Status', exact: true }), 4, isMobile);
  await page.goto('/photos');
  const scopes = page.getByRole('group', { name: 'Which projects' });
  await expect(scopes.locator('[data-choice-summary]')).toHaveCount(0);
  if (isMobile) {
    const strip = scopes.locator('[data-choice-scroll]');
    await expect(strip).toHaveAttribute('data-fade-right', /.*/);
    await expect(strip.getByRole('button')).toHaveCount(5);
    const all = strip.getByRole('button', { name: 'All', exact: true });
    await expect(all).not.toBeInViewport({ ratio: 0.5 });
    await strip.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    await expect(all).toBeInViewport({ ratio: 0.99 });
    await expect(strip.getByRole('button', { name: 'Worked with' })).toHaveAttribute('aria-pressed', 'true');
    await all.click();
    await expect(all).toHaveAttribute('aria-pressed', 'true');
  } else {
    await expectFilterPeers(scopes, 5, false);
  }
  await expect(scopes.getByRole('button', { name: 'Consultations' })).toBeVisible();
  await page.goto('/accounting');
  await expectFilterPeers(page.getByRole('tablist', { name: 'Show' }), 5, isMobile);
});

test('job section pills fit their labels while the overflow panel opens independently', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const response = await page.request.get('/api/crm/projects?q=Theater&status=all');
  const job = (await response.json()).items.find((item: { name: string }) => item.name === 'Theater');
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/projects/' + job.id);
  const more = page.getByTestId('crm-more-sections');
  const row = page.getByRole('navigation', { name: 'Job sections' }).locator('.pt-choices');
  // A rotating chevron temporarily has a wider bounding box. Measure the
  // resting icon both when More opens and after selecting a section.
  const settleChevron = () => more.locator('svg').evaluate(async icon => {
    await Promise.all(icon.getAnimations().map(animation => animation.finished));
  });
  const initial = await expectPeers(row, 'joined');
  await revealCrmControl(page, 'tab-job-documents');
  const documents = page.getByTestId('tab-job-documents');
  await expect(documents).toBeVisible();
  await settleChevron();
  expect(await expectPeers(row, 'joined')).toEqual(initial);
  await documents.press('Escape');
  await expect(more).toBeFocused();
  await revealCrmControl(page, 'tab-job-documents');
  await documents.click();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(more).toContainText('Documents');
  await settleChevron();
  await expectPeers(row, 'joined');
  await page.setViewportSize({ width: 820, height: 900 });
  await expect(more).toHaveCount(0);
  await expect(documents).toBeInViewport();
  await expect.poll(() => row.locator(':scope > button').evaluateAll(nodes =>
    nodes.every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test('the shared text inset follows available space in filters, tabs and the consultation form', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  for (const [path, label] of [
    ['/service/contracts', 'Contract view'],
    ['/proposals/catalog', 'Catalog sections'],
    ['/proposals/consultations', 'How to add it'],
  ]) {
    await page.goto(path);
    if (label === 'How to add it') await page.getByTestId('button-new-consultation').filter({ visible: true }).first().click();
    const track = page.locator('.pt-segments[aria-label="' + label + '"]');
    for (const width of [320, 393, 1440]) {
      await page.setViewportSize({ width, height: 852 });
      await expect(track).toBeVisible();
      const options = track.locator(':scope > button');
      await expect(options).toHaveCount(3);
      const inset = width === 320 ? '12px' : '16px';
      await expect.poll(() => options.evaluateAll(items => items.map(el => {
        const style = getComputedStyle(el);
        return [style.paddingLeft, style.paddingRight];
      }))).toEqual(Array(3).fill([inset, inset]));
      await expect.poll(() => track.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
  }
});
