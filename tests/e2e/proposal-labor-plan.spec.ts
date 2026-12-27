import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

const workspace = '/api/proposals/workspace';
async function command(page: Page, command: object) {
  const { revision } = await (await page.request.get(workspace)).json();
  const response = await page.request.post(workspace, {
    headers: { Origin: new URL(page.url()).origin }, data: { command, revision },
  });
  await expect(response).toBeOK();
  return (await response.json()).selectedId as string;
}

test('labor plan separates quoted crew time from scheduling, including after save and lock', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  const clientId = await command(page, { type: 'client.save', client: { name: 'Crew plan test ' + Date.now() } });
  const opportunityId = await command(page, { type: 'opportunity.create', clientId, name: 'Wi-Fi and wiring' });
  const quoteId = await command(page, { type: 'quote.create', opportunityId });
  const lines = [
    { id: 'ln_ap', name: 'Wi-Fi access point', quantity: 6, laborHours: 0.5, priceCents: 25_000 },
    { id: 'ln_wire', name: 'Cat6 cable box', quantity: 4, laborBasis: 'total', laborHours: 6, priceCents: 25_000 },
    { id: 'ln_task', name: 'Programming', kind: 'labor', quantity: 1.5, priceCents: 23_000 },
    { id: 'ln_defer', name: 'Future device', quantity: 3, laborHours: 4, optional: true, selected: false },
  ];
  await command(page, { type: 'quote.save', quoteId, patch: { lines, laborRateCents: 29_500, scope: 'Install the wireless network.' } });
  const url = '/proposals/quotes/' + quoteId + '?tab=overview';
  await page.goto(url);
  const trigger = page.getByRole('button', { name: 'Labor plan' });
  const dialog = page.getByRole('dialog', { name: 'Labor plan' });
  const apply = dialog.getByRole('button', { name: 'Apply to draft' });
  const save = page.getByRole('button', { name: 'Save', exact: true });
  const access = dialog.getByLabel('Difficult access');
  const buffer = dialog.getByLabel('Unbilled buffer');
  await expect(trigger).toContainText('10.5 hr');
  await trigger.press('Enter');
  await expect(dialog).toBeVisible();
  if (isMobile) await expect(dialog.getByRole('heading', { name: 'Labor plan' })).toBeFocused();
  await expect(dialog.getByText('Equipment installation').locator('..')).toContainText('3 hr');
  await expect(dialog.getByText('Wiring', { exact: true }).locator('..')).toContainText('6 hr');
  await expect(dialog.getByText('Other quoted tasks').locator('..')).toContainText('1.5 hr');
  await expect(dialog).toContainText('$295/hr');
  await buffer.fill('2.25');
  await expect(dialog).toContainText('12.75 hr');
  await expect(dialog).toContainText('$3,000.00');
  if (isMobile) {
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 320, height: 324 });
    await expect(buffer).toBeFocused();
    await expect(buffer).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(size);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(save).toBeDisabled();

  if (isMobile) {
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 320, height: 568 });
    await trigger.click();
    await access.fill('154.11');
    await apply.click();
    await expect(trigger).toContainText('164.61 hr');
    const pricing = page.getByRole('heading', { name: 'Pricing', exact: true });
    // The Pricing heading and help control are a single flex item. System font widths vary
    // across platforms, so allow a second row at 320px only when the full label cannot fit.
    const help = page.getByRole('button', { name: 'How pricing works' });
    const header = page.locator('.qo-pricing > .row-between');
    await expect.poll(async () => {
      const [button, title, info, row] = await Promise.all([
        trigger.boundingBox(), pricing.boundingBox(), help.boundingBox(),
        header.evaluate(el => ({ right: el.getBoundingClientRect().right, gap: parseFloat(getComputedStyle(el).columnGap) })),
      ]);
      if (!button || !title || !info || button.x + button.width > row.right + 1) return false;
      const next = info.x + info.width + row.gap;
      if (next + button.width <= row.right) {
        return button.x >= next - 1 && Math.abs(button.y + button.height / 2 - title.y - title.height / 2) <= 1;
      }
      return Math.abs(button.x - title.x) <= 1 && button.y >= info.y + info.height;
    }).toBe(true);
    await expect.poll(() => header.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.setViewportSize(size);
    await expect.poll(async () => {
      const [button, title] = await Promise.all([trigger.boundingBox(), pricing.boundingBox()]);
      return Math.abs(button!.y + button!.height / 2 - title!.y - title!.height / 2);
    }).toBeLessThanOrEqual(1);
  }
  await trigger.click();
  await expect(buffer).toHaveValue('');
  for (const bad of ['-1', '160.1', '1.125', '1e2']) {
    await access.fill(bad);
    await expect(access).toHaveAttribute('aria-invalid', 'true');
    await expect(apply).toBeDisabled();
  }
  await access.fill('1');
  await dialog.getByLabel('Diagnostics & integration').fill('.25');
  await dialog.getByLabel('Technical return visit').fill('.5');
  await dialog.getByLabel('Extra client training').fill('0.75');
  await buffer.fill('2.25');
  await expect(dialog).toContainText('+$737.50');
  await expect(dialog).toContainText('Quoted labor · 13 hr');
  await expect(dialog).toContainText('$3,737.50');
  await expect(dialog).toContainText('59.9%');
  await expect(dialog).toContainText('15.25 hr');
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await apply.click();
  await expect(trigger).toContainText('13 hr');
  await expect(page.getByLabel('Proposal totals')).toContainText('$3,737.50');
  const saved = page.waitForResponse(r => r.url().endsWith(workspace) && r.request().method() === 'POST');
  await save.click();
  expect((await saved).ok()).toBe(true);
  await page.reload();
  await expect(trigger).toContainText('13 hr');
  await trigger.click();
  await expect(access).toHaveValue('1');
  await expect(buffer).toHaveValue('2.25');
  await expect(apply).toBeDisabled();
  await buffer.clear();
  await expect(dialog).toContainText('$3,737.50');
  await expect(dialog.getByText('Time to schedule').locator('..')).toContainText('13 hr');
  await access.clear();
  await expect(dialog).toContainText('-$295.00');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(save).toBeDisabled();

  // Verify the customer-facing document on the staff preview, without publishing or sending it.
  const publication = page.waitForResponse(r => r.url().includes('/proposals?quoteId=' + quoteId));
  await page.getByRole('button', { name: 'Client preview' }).click();
  const { current } = await (await publication).json();
  expect(JSON.stringify(current.document)).not.toMatch(/"crewPlan"|"returnVisit"|"reserve"/);
  await expect(page.getByTestId('card-investment')).toContainText('$3,737.50');
  await expect(page.locator('body')).not.toContainText(/Unbilled buffer|Difficult access|Extra client training/);

  // The supply count can change without adding cable routes or replacing the saved crew plan.
  const moreStock = lines.map(line => line.id === 'ln_wire' ? { ...line, quantity: 6 } : line);
  await command(page, { type: 'quote.save', quoteId, patch: { lines: moreStock } });
  await command(page, { type: 'opportunity.stage', opportunityId, stage: 'lost' });
  await page.goto(url);
  await expect(trigger).toContainText('13 hr');
  await trigger.click();
  await expect(dialog.getByText('Wiring', { exact: true }).locator('..')).toContainText('6 hr');
  await expect(dialog).toContainText('$3,737.50');
  await expect(dialog).toContainText('15.25 hr');
  await expect(buffer).toHaveValue('2.25');
  await expect(access).toBeDisabled();
  await expect(buffer).toBeDisabled();
  await expect(apply).toHaveCount(0);
});
