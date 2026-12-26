import { expect, test, type Locator } from '@playwright/test';
import { login } from './login';

async function rowMetrics(row: Locator) {
  const mark = row.locator('[data-menu-mark]');
  await expect(mark).toBeVisible();
  await expect(mark).toHaveAttribute('aria-hidden', 'true');
  const metrics = await row.evaluate(el => {
    const box = el.getBoundingClientRect();
    const check = el.querySelector('[data-menu-mark]')!.getBoundingClientRect();
    const style = getComputedStyle(el);
    const count = el.querySelector('.tabular-nums')?.getBoundingClientRect();
    return {
      height: el.clientHeight, font: style.fontSize, line: style.lineHeight,
      corner: style.borderRadius, inset: Math.round(box.right - check.right),
      centered: Math.abs((check.top + check.bottom - box.top - box.bottom) / 2) < 1,
      clear: !count || count.right < check.left,
    };
  });
  expect(metrics.centered).toBe(true);
  expect(metrics.clear).toBe(true);
  expect(metrics.inset).toBeGreaterThan(0);
  expect(metrics.inset).toBeLessThan(16);
  return metrics;
}

test('Opportunities shares one trailing mark across navigation, filtering and stage selection', async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const commands: unknown[] = [];
  const opportunity = { id: 'menu-opp', name: 'Media room', stage: 'estimating', clientId: 'sample' };
  const sample = { clients: [{ id: 'sample', name: 'Taylor Reed' }], projects: [], quotes: [], opportunities: [opportunity] };
  const workspace = { ...(await (await page.request.get('/api/proposals/workspace')).json()), ...sample };
  await page.route('**/api/proposals/workspace', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: workspace });
    const { command } = route.request().postDataJSON();
    commands.push(command);
    opportunity.stage = command.stage;
    return route.fulfill({ json: { workspace } });
  });
  await page.goto('/proposals/opportunities');
  const stage = page.getByRole('combobox', { name: 'Stage for Media room' });
  await expect(stage).toBeVisible();

  let section;
  if (isMobile) {
    await page.getByTestId('section-picker').click();
    const current = page.getByRole('menuitem', { name: 'Opportunities', exact: true });
    await expect(current).toHaveAttribute('aria-current', 'page');
    section = await rowMetrics(current);
    await page.keyboard.press('Escape');
    await expect(current).toBeHidden();
  }
  const filter = page.getByRole('button', { name: 'Stage filter: Active' });
  await filter.click();
  const selected = page.getByRole('menuitemradio', { checked: true });
  const filterMetrics = await rowMetrics(selected);
  if (section) expect(filterMetrics).toEqual(section);
  await page.keyboard.press('Escape');
  await expect(selected).toBeHidden();

  await stage.click();
  const list = page.getByRole('listbox');
  const quoting = list.getByRole('option', { name: 'Quoting' });
  expect(await rowMetrics(quoting)).toEqual(filterMetrics);
  await expect(list.getByRole('option', { name: 'Won' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await expect(stage).toBeFocused();
  expect(commands).toEqual([]);
  await stage.press('Enter');
  await list.getByRole('option', { name: 'Discovery' }).click();
  await expect(stage).toHaveValue('discovery');
  expect(commands).toEqual([{ type: 'opportunity.stage', opportunityId: opportunity.id, stage: 'discovery' }]);
});

test('a form choice keeps its browser value, focus and reset behavior with the shared list', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/design#ds-kit');
  const picker = page.getByRole('combobox', { name: 'Leave type' });
  await expect(picker).toHaveValue('pto');
  // Associate this demo field with a local form and exercise the browser's real FormData and reset.
  await picker.evaluate(node => {
    const form = document.createElement('form');
    form.id = 'choice-test';
    document.body.appendChild(form);
    node.setAttribute('form', form.id);
    node.setAttribute('name', 'leave');
  });
  const value = () => picker.evaluate((el: HTMLSelectElement) => new FormData(el.form!).getAll('leave'));
  await picker.click();
  const list = page.getByRole('listbox', { name: 'Leave type' });
  await expect(list).toBeVisible();
  await list.getByRole('option', { name: 'Sick' }).click();
  await expect(list).toBeHidden();
  await expect(picker).toBeFocused();
  expect(await value()).toEqual(['sick']);
  await picker.press('Enter');
  await expect(list).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(picker).toBeFocused();
  expect(await value()).toEqual(['sick']);
  await picker.evaluate((el: HTMLSelectElement) => el.form!.reset());
  expect(await value()).toEqual(['pto']);
  await picker.press('ArrowDown');
  await expect(list.getByRole('option', { name: 'PTO' })).toHaveAttribute('data-state', 'checked');
  await page.keyboard.press('Escape');
});
