import { expect, test, type Locator, type Page } from '@playwright/test';
import { login } from './login';

const stages = (page: Page) => page.getByRole('tablist', { name: 'Stage', exact: true });

async function expectPageFits(page: Page) {
  await expect.poll(() => page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )).toBeLessThanOrEqual(1);
}

// Use the keyboard after initial focus so Playwright cannot scroll the target
// into view on behalf of the stage strip.
async function exerciseStrip(page: Page, columns: Locator) {
  const list = stages(page);
  const tabs = list.getByRole('tab');
  await expect(list).toBeVisible();
  const count = await tabs.count();
  expect(count).toBeGreaterThan(1);
  const selected = list.getByRole('tab', { selected: true });
  await selected.focus();
  for (const [key, index] of [
    ['Home', 0], ['ArrowRight', 1], ['ArrowLeft', 0],
    ['ArrowLeft', count - 1], ['ArrowRight', 0], ['End', count - 1],
  ] as const) {
    await page.keyboard.press(key);
    const tab = tabs.nth(index);
    await expect(tab).toBeFocused();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(selected).toHaveCount(1);
    expect(await tabs.evaluateAll(nodes => nodes.map(node => (node as HTMLElement).tabIndex)))
      .toEqual(Array.from({ length: count }, (_, i) => i === index ? 0 : -1));
    await expect(tab).toBeInViewport({ ratio: 0.98 });
    if (count > 4 && page.viewportSize()!.width < 768) {
      await expect.poll(() => list.evaluate(el => {
        const strip = el.closest('.tab-strip')!.getBoundingClientRect();
        const left = Math.max(strip.left, 0);
        const right = Math.min(strip.right, innerWidth);
        return [...el.querySelectorAll('[role=tab]')].filter(node => {
          const box = node.getBoundingClientRect();
          return box.left >= left - 1 && box.right <= right + 1;
        }).length;
      })).toBe(4);
    }
    const section = columns.nth(index);
    await expect(section).toBeVisible();
    await expect(section).toHaveRole('tabpanel');
    await expect(columns.filter({ visible: true })).toHaveCount(1);
    await expect(section).toHaveAttribute('id', /.+/);
    await expect(tab).toHaveAttribute('aria-controls', (await section.getAttribute('id'))!);
  }
  await expectPageFits(page);
}

async function expectWideBoard(page: Page, columns: Locator) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(stages(page)).toBeHidden();
  await expect(columns.first()).toHaveRole('region');
  await expect(columns.filter({ visible: true })).toHaveCount(await columns.count());
  await expectPageFits(page);
}

test('Pipeline stage keys select a single column and reveal the last optional stage', async ({ page, isMobile }, info) => {
  await login(page, 'admin@e2e.test');
  const tag = `${info.project.name}-${Date.now().toString(36)}`;
  const lead = await page.request.post('/api/crm/leads', {
    headers: { Origin: new URL(page.url()).origin },
    data: { newCustomer: { displayName: `Keyboard fixture ${tag}` }, title: `Audio lead ${tag}`, stage: 'lead' },
  });
  await expect(lead).toBeOK();
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/pipeline');
  const columns = page.getByTestId('board-pipeline').locator(':scope > section');
  await expect(page.getByTestId('column-lead').getByText(`Audio lead ${tag}`, { exact: true })).toBeVisible();
  // Compact phone labels must retain the complete spoken stage names.
  const tabs = stages(page).getByRole('tab');
  await expect(tabs).toHaveCount(7);
  await expect(tabs.nth(1)).toHaveAccessibleName(/^Discovery call\s*\d+$/);
  await expect(tabs.nth(2)).toHaveAccessibleName(/^On-site consultation\s*\d+$/);
  await expect(tabs.last()).toHaveAccessibleName(/^Other stages\s*\d+$/);
  await exerciseStrip(page, columns);
  const foldedCount = await columns.count();
  await page.setViewportSize({ width: 320, height: 852 });
  await page.getByTestId('switch-all-stages').click();
  await expect.poll(() => columns.count()).toBeGreaterThan(foldedCount);
  await exerciseStrip(page, columns);
  if (!isMobile) await expectWideBoard(page, columns);
});

test('Opportunities stage keys work on the five-stage board and all eight scrolling stages', async ({ page, isMobile }, info) => {
  await login(page, 'admin@e2e.test');
  const workspace = '/api/proposals/workspace';
  const headers = { Origin: new URL(page.url()).origin };
  let { revision } = await (await page.request.get(workspace)).json();
  async function save(command: object) {
    const response = await page.request.post(workspace, { headers, data: { command, revision } });
    await expect(response).toBeOK();
    const saved = await response.json();
    revision = saved.revision;
    return saved.selectedId;
  }
  const name = `Audio opportunity ${info.project.name}-${Date.now().toString(36)}`;
  const clientId = await save({ type: 'client.save', client: { name: `Keyboard fixture ${name}` } });
  await save({ type: 'opportunity.create', clientId, name });
  await page.setViewportSize({ width: isMobile ? 393 : 820, height: 852 });
  await page.goto('/proposals/opportunities');
  const columns = page.locator('.board-col');
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  await expect(stages(page).getByRole('tab')).toHaveCount(5);
  await exerciseStrip(page, columns);
  await page.setViewportSize({ width: 320, height: 852 });
  await page.getByRole('button', { name: 'Stage filter: Active' }).click();
  await page.getByRole('menuitemradio', { name: /^All/ }).click();
  await expect(stages(page).getByRole('tab')).toHaveCount(8);
  await exerciseStrip(page, columns);
  if (!isMobile) await expectWideBoard(page, columns);
});

test('board preview switches only its example and leaves the package filter alone', async ({ page, isMobile }) => {
  await login(page, 'tech@e2e.test');
  await page.setViewportSize({ width: isMobile ? 320 : 1440, height: 852 });
  await page.goto('/design#ds-segmented');
  const preview = page.getByTestId('design-section-segmented');
  const tabs = stages(page).getByRole('tab');
  await tabs.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(preview.getByRole('tabpanel')).toHaveText('Kitchen audio');
  await page.keyboard.press('End');
  await expect(preview.getByRole('tabpanel')).toHaveText('No opportunities');
  await expect(page.getByTestId('design-seg-active')).toHaveAttribute('aria-pressed', 'true');
  await expectPageFits(page);
});
