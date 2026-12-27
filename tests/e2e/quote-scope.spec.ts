import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

async function workspace(page: Page, command?: object) {
  return page.evaluate(async command => {
    const route = '/api/proposals/workspace';
    const current = await (await fetch(route)).json();
    if (!command) return current;
    const response = await fetch(route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command, revision: current.revision }),
    });
    if (!response.ok) throw Error('Fixture command failed ' + response.status);
    return response.json();
  }, command);
}

test('scope and terms read naturally until edited and keep milestone identity', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  if (info.project.name === 'desktop') await page.setViewportSize({ width: 1024, height: 768 });
  const name = 'Scope ' + Date.now();
  const clientId = (await workspace(page, { type: 'client.save', client: { name } })).selectedId;
  const opportunityId = (await workspace(page, { type: 'opportunity.create', clientId, name: name + ' AV' })).selectedId;
  const quoteId = (await workspace(page, { type: 'quote.create', opportunityId })).selectedId;
  const quote = async () => (await workspace(page)).quotes.find((q: { id: string }) => q.id === quoteId);
  const engineering = '• Rack · 11U known, including ventilation. At least 14U required with 20% empty.';
  await workspace(page, {
    type: 'quote.save', quoteId, patch: {
      companyIntro: 'About our installation team.', summary: 'Client project summary.', serviceTerms: 'Existing service clause.',
      terms: 'Due by milestone.', assumptions: engineering + '\nExisting wiring is accessible.', exclusions: 'Electrical work by others.',
    },
  });
  const original = await quote();
  await page.goto(`/proposals/quotes/${quoteId}?tab=terms`);
  const panel = page.getByRole('region', { name: 'Scope & terms', exact: true });
  await expect(panel.getByText('About our installation team.', { exact: true })).toBeVisible();
  await expect(panel.getByRole('textbox')).toHaveCount(1);
  await expect(panel.getByLabel('Scope of work')).toBeEditable();
  await expect(panel.getByLabel('Assumptions')).toBeHidden();
  await panel.getByText('Additional project details', { exact: false }).click();
  await expect(panel.getByLabel('Assumptions')).toHaveValue('Existing wiring is accessible.');
  await panel.getByLabel('Assumptions').fill('Existing cables must pass testing.');
  await expect(panel.getByLabel('Milestone ID')).toHaveCount(0);
  const schedule = panel.getByRole('region', { name: 'Payment schedule' });
  await schedule.getByRole('button', { name: 'Payment terms', exact: true }).click();
  await expect(schedule.getByText('Due by milestone.')).toBeVisible();
  await panel.getByRole('button', { name: 'Edit About ProTech' }).click();
  const intro = panel.getByRole('textbox', { name: 'About ProTech' });
  await intro.clear();
  await panel.getByRole('button', { name: 'Restore standard text' }).click();
  await expect(intro).toHaveValue(/ProTech Audio/);
  await intro.fill('Company introduction updated.');
  await panel.getByRole('button', { name: 'Done editing About ProTech' }).click();
  await panel.getByRole('button', { name: 'Terms of service', exact: true }).click();
  await expect(panel.getByText('Existing service clause.')).toBeVisible();
  await schedule.getByRole('button', { name: 'Edit payment schedule' }).click();
  await expect(schedule.getByLabel('Milestone ID')).toHaveCount(0);
  await schedule.getByLabel('When it is due').first().fill('On signature');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await schedule.getByRole('button', { name: 'Done editing payment schedule' }).click();
  const save = page.getByRole('button', { name: 'Save', exact: true }).first();
  await save.click();
  await expect(page.getByText('All changes saved').first()).toBeAttached();
  const updated = await quote();
  expect(updated).toMatchObject({
    summary: original.summary, companyIntro: 'Company introduction updated.', paymentTermsKey: '', assumptions: engineering + '\nExisting cables must pass testing.',
    serviceTerms: original.serviceTerms, exclusions: original.exclusions, terms: original.terms,
  });
  expect(updated.paymentSchedule).toEqual([{ ...original.paymentSchedule[0], due: 'On signature' }, ...original.paymentSchedule.slice(1)]);
  await schedule.getByRole('button', { name: 'Edit payment schedule' }).click();
  await schedule.getByLabel('Use a payment option').selectOption('rules-newConstruction');
  await expect(schedule.getByLabel('When it is due')).toHaveCount(4);
  await save.click();
  await expect.poll(async () => (await quote()).paymentTermsKey).toBe('newConstruction');
});

test('presentation presets and independent price controls save on the selected draft', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const name = 'Presentation ' + Date.now();
  const clientId = (await workspace(page, { type: 'client.save', client: { name } })).selectedId;
  const opportunityId = (await workspace(page, { type: 'opportunity.create', clientId, name })).selectedId;
  const quoteId = (await workspace(page, { type: 'quote.create', opportunityId })).selectedId;
  const saved = async () => (await workspace(page)).quotes.find((q: { id: string }) => q.id === quoteId).presentation;
  const save = async () => {
    await page.getByRole('button', { name: 'Save', exact: true }).first().click();
    await expect(page.getByText('All changes saved').first()).toBeAttached();
  };
  await page.goto(`/proposals/quotes/${quoteId}?tab=terms`);
  const panel = page.getByRole('region', { name: 'Scope & terms', exact: true });
  const open = () => panel.getByText('Presentation', { exact: true }).click();
  const preset = panel.getByLabel('Preset', { exact: true });
  const prices = panel.getByLabel('Item prices', { exact: true });
  const options = panel.getByLabel('Option prices');
  const customize = panel.getByText('Customize details', { exact: false });
  await open();
  await expect(preset).toHaveValue('ProTech');
  const download = panel.getByLabel('Client PDF download');
  await expect(download).not.toBeChecked();
  await download.check();
  await expect(preset).toHaveValue('ProTech');
  await preset.selectOption('Totals only');
  await expect(download).toBeChecked();
  await expect(prices).toHaveValue('hidden');
  await expect(options).not.toBeChecked();
  await prices.selectOption('unit');
  await save();
  await expect.poll(saved).toMatchObject({
    showItemPrices: true, showUnitPrices: true, showExtendedPrices: false,
    showOptionalPrices: false, showGroupTotals: false,
  });
  await preset.click();
  const menu = page.locator('[data-choice-panel]');
  await menu.getByRole('option', { name: 'Full pricing' }).click();
  await expect(prices).toHaveValue('both');
  await expect(download).toBeChecked();
  await expect(options).toBeChecked();
  await save();
  await expect.poll(saved).toMatchObject({
    showItemPrices: true, showUnitPrices: true, showExtendedPrices: true, showOptionalPrices: true,
  });
  await preset.selectOption('ProTech');
  await expect(prices).toHaveValue('hidden');
  await expect(options).toBeChecked();
  await customize.click();
  await expect(panel.getByLabel('Room totals')).toBeChecked();
  await expect(panel.getByLabel('System totals')).toBeChecked();
  await panel.getByLabel('Group by', { exact: true }).selectOption('phase');
  await expect(panel.getByLabel('System totals')).toHaveCount(0);
  await panel.getByLabel('Model numbers').uncheck();
  await panel.getByLabel('Discount %').check();
  await expect(preset).toHaveValue('');
  await save();
  await expect.poll(saved).toMatchObject({
    groupBy: 'phase', groupBySystem: false, showOptionalPrices: true, showItemPrices: false,
    showModelNumbers: false, showLaborHours: false, showGroupTotals: true, discountAsPercent: true,
  });
  await page.reload();
  await open();
  await expect(prices).toHaveValue('hidden');
  await expect(options).toBeChecked();
  await expect(download).toBeChecked();
  await download.uncheck();
  await save();
  await expect.poll(saved).toMatchObject({ allowPdfDownload: false, groupBy: 'phase', showItemPrices: false });
  await customize.click();
  await expect(panel.getByLabel('Phase totals')).toBeChecked();
  await expect(panel.getByLabel('Model numbers')).not.toBeChecked();
  await expect(panel.getByLabel('Discount %')).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});
