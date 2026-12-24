import { expect, test, type Page } from '@playwright/test';
import { login } from './login';
import { shoreHouseClient } from './crm-sections';
import { easternDate } from '../../shared/today';

async function noSideScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
}

async function openCall(page: Page, id: string) {
  await page.goto('/');
  const card = page.getByTestId('card-today-calls-to-make');
  const row = card.getByTestId('today-item-calls-to-make-' + id);
  await expect(card).toBeVisible();
  const next = card.getByRole('button', { name: 'Next', exact: true });
  while (!(await row.count()) && await next.isEnabled({ timeout: 1000 }).catch(() => false)) {
    const previous = await card.locator('li[data-testid]').first().getAttribute('data-testid');
    await next.click();
    await expect(card.locator('li[data-testid]').first()).not.toHaveAttribute('data-testid', previous!);
    await expect(card.locator('li[data-testid]').first()).toBeVisible();
  }
  await expect(row).toBeVisible();
  return row;
}

async function addLead(page: Page, data: object) {
  const res = await page.request.post('/api/crm/leads', { headers: { Origin: new URL(page.url()).origin }, data });
  expect(res.status()).toBe(201);
  return await res.json() as { id: string; customerId: string };
}

test('Today shows missed inquiries, persists a missed call and books one opportunity without adding a client', async ({ page, isMobile }, info) => {
  await page.setViewportSize({ width: isMobile ? 393 : 1440, height: 852 });
  await login(page, 'admin@e2e.test');
  const displayName = `Callback fixture ${info.project.name}`;
  const lead = await addLead(page, {
    title: 'Outdoor audio', newCustomer: { displayName, phone: isMobile ? '215-555-0182' : '215-555-0181' },
    source: 'Referral', notes: 'Ask about the garden and patio.', ownerUserId: null,
  });
  const row = await openCall(page, lead.id);
  await expect(row).toContainText('Check last contact');
  await expect(row).toContainText('Unassigned');
  await expect(row.getByRole('link', { name: /^Call / })).toHaveAttribute('href', isMobile ? 'justcall://+12155550182' : 'justcall://+12155550181');
  for (const control of await row.locator('button, a').all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await noSideScroll(page);
  await row.getByRole('button', { name: /Open request/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Ask about the garden and patio.');
  await dialog.getByRole('button', { name: 'Record outcome' }).click();
  await dialog.getByRole('button', { name: 'No answer' }).click();
  await expect(dialog.getByLabel('Return date')).toHaveValue(easternDate());
  await dialog.getByLabel('Note (optional)').fill('Left a voicemail');
  await dialog.getByRole('button', { name: 'Save outcome' }).click();
  await expect(dialog).toBeHidden();
  await openCall(page, lead.id);
  await expect(row).toContainText('No answer');
  await expect(row).toContainText('Left a voicemail');
  await row.getByRole('button', { name: /Record outcome/ }).click();
  await dialog.getByRole('button', { name: 'Booked' }).click();
  await dialog.getByLabel('Consultation date').fill(easternDate(new Date(Date.now() + 7 * 864e5)));
  await dialog.getByRole('button', { name: 'Save outcome' }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toHaveCount(0);
  await page.getByRole('link', { name: 'Open opportunity' }).click();
  await expect(page).toHaveURL(/\/proposals\/opportunities\?focus=/);
  await expect(page.getByRole('dialog')).toContainText('Outdoor audio');
  await page.goto('/customers');
  await page.getByTestId('input-customer-search').fill(displayName);
  await expect(page.getByRole('button', { name: 'Include inquiries' })).toBeVisible();
  await page.getByRole('button', { name: 'All contacts' }).click();
  await expect(page.getByTestId('row-customer-' + lead.customerId)).toContainText('Inquiry');
  await noSideScroll(page);
});

test('a long request fits the call and return-date dialogs and can be deferred', async ({ page, isMobile }, info) => {
  await page.setViewportSize({ width: isMobile ? 320 : 820, height: 780 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const lead = await addLead(page, {
    title: 'Entry request ' + 'A'.repeat(100), newCustomer: { displayName: 'Fixture ' + info.project.name + 'B'.repeat(70) },
    notes: 'Notes ' + 'C'.repeat(700), followUp: { dueOn: '2024-01-01' },
  });
  const row = await openCall(page, lead.id);
  await expect(row).toContainText('Overdue');
  await expect(row).toContainText('No phone');
  await noSideScroll(page);
  const dialog = page.getByRole('dialog');
  await row.getByRole('button', { name: /Open request/ }).click();
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await row.getByRole('button', { name: /Record outcome/ }).click();
  await dialog.getByRole('button', { name: 'Call later' }).click();
  const later = easternDate(new Date(Date.now() + 7 * 864e5));
  await dialog.getByLabel('Return date').fill(later);
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  if (isMobile) expect(await dialog.getByLabel('Return date').evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  await dialog.getByRole('button', { name: 'Save outcome' }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toHaveCount(0);
  const scheduled = await page.request.get('/api/crm/calls?scope=scheduled&leadId=' + lead.id);
  expect((await scheduled.json()).items).toMatchObject([{ id: lead.id, call: { dueOn: later } }]);
});

test('Pipeline keeps rejection with the owner and asks staff to confirm a client decline', async ({ page, isMobile }, info) => {
  await login(page, 'pm@e2e.test');
  const inquiry = await addLead(page, {
    title: 'Sales request', newCustomer: { displayName: 'Inquiry ' + info.project.name },
  });
  const quote = await addLead(page, {
    title: 'Proposal review', stage: 'proposal', newCustomer: { displayName: 'Review ' + info.project.name },
  });
  await page.goto('/pipeline');
  await page.getByTestId('card-lead-' + inquiry.id).getByRole('button', { name: /^Sales request/ }).click();
  await page.getByTestId('select-lead-status').click();
  await expect(page.getByRole('option', { name: 'Won', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: /Lost|Client declined/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  if (isMobile) await page.getByTestId('button-stage-pick-proposal').click();
  const row = page.getByTestId('card-lead-' + quote.id);
  await row.getByRole('button', { name: /^Proposal review/ }).click();
  await page.getByTestId('select-lead-status').click();
  await page.getByRole('option', { name: 'Client declined' }).click();
  await page.getByTestId('button-save-lead-changes').click();
  await expect(page.getByText('Confirm the client declined and record how they told you.')).toBeVisible();
  await page.getByLabel('How did the client decline?').fill('They declined in person.');
  await page.getByRole('checkbox', { name: 'The client confirmed they declined.' }).click();
  await page.getByTestId('button-save-lead-changes').click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(row).toHaveCount(0);
});

test('choosing a project site at booking keeps the billing address out of this opportunity', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  const { id } = await shoreHouseClient(page);
  const lead = await addLead(page, { title: 'Porch audio ' + info.project.name, customerId: id });
  const row = await openCall(page, lead.id);
  const dialog = page.getByRole('dialog');
  // The shared client can already have a separate proposal or booking. Review
  // that work and explicitly start a new project before picking the shore site.
  if (await row.getByText('Check booking', { exact: true }).isVisible()) {
    await row.getByRole('button', { name: /Open request/ }).click();
    await expect(dialog.getByRole('button', { name: 'Record outcome' })).toBeDisabled();
    await dialog.getByRole('checkbox', { name: 'I checked the booking details.' }).click();
    await dialog.getByRole('button', { name: 'Record outcome' }).click();
  } else {
    await row.getByRole('button', { name: /Record outcome/ }).click();
  }
  await dialog.getByRole('button', { name: 'Booked' }).click();
  const work = dialog.getByRole('combobox', { name: 'Opportunity' });
  if (await work.isVisible()) {
    await expect(dialog.getByRole('button', { name: 'Save outcome' })).toBeDisabled();
    await work.click();
    await page.getByRole('option', { name: 'Separate project' }).click();
  }
  const site = dialog.getByRole('combobox', { name: 'Project site' });
  await expect(site).toHaveText('Site to confirm');
  await site.click();
  await page.getByRole('option', { name: /4 Beach Ave/ }).click();
  await dialog.getByLabel('Consultation date').fill(easternDate(new Date(Date.now() + 7 * 864e5)));
  await dialog.getByRole('button', { name: 'Save outcome' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('link', { name: 'Open opportunity' }).click();
  await expect(dialog.getByRole('link', { name: 'View client' })).toHaveAttribute('href', '/customers/' + id);
  await dialog.getByRole('button', { name: 'Consultation', exact: true }).click();
  await expect(dialog).toContainText('4 Beach Ave');
  await expect(dialog).not.toContainText('12 Oak Street');
  await expect(dialog.getByLabel('Target decision date')).toHaveCount(0);
  const { opportunities } = await (await page.request.get('/api/proposals/workspace')).json();
  const focus = new URL(page.url()).searchParams.get('focus');
  expect(opportunities.find((o: { id: string }) => o.id === focus)?.targetDate).toBe('');
  await noSideScroll(page);
});

test('reviewing possible existing work comes before a call and allows linking one existing opportunity', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  const name = 'Callback review ' + info.project.name;
  const email = 'callback-review-' + info.project.name + '@example.test';
  const phone = info.project.name === 'desktop' ? '2155550191' : '2155550192';
  const lead = await addLead(page, { title: 'Cabin audio', newCustomer: { displayName: name, email, phone } });
  const workspace = async () => (await page.request.get('/api/proposals/workspace')).json();
  const command = async (command: object) => {
    const res = await page.request.post('/api/proposals/workspace', {
      headers: { Origin: new URL(page.url()).origin }, data: { command, revision: (await workspace()).revision },
    });
    expect(res.status()).toBe(200);
    return (await res.json()).selectedId;
  };
  const clientId = await command({ type: 'client.save', client: { name, email } });
  const opportunityId = await command({ type: 'opportunity.create', clientId, name: 'Cabin sound' });
  const row = await openCall(page, lead.id);
  await expect(row).toContainText('Check booking');
  await expect(row.locator('a[href^="justcall:"]')).toHaveCount(0);
  await row.getByRole('button', { name: /Open request/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('a[href^="justcall:"]')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Record outcome' })).toBeDisabled();
  await dialog.getByRole('checkbox', { name: 'I checked the booking details.' }).click();
  await expect(dialog.locator('a[href^="justcall:"]')).toHaveAttribute('href', 'justcall://+1' + phone);
  await dialog.getByRole('button', { name: 'Record outcome' }).click();
  await dialog.getByRole('button', { name: 'Booked' }).click();
  await expect(dialog.getByRole('button', { name: 'Save outcome' })).toBeDisabled();
  await dialog.getByRole('combobox', { name: 'Opportunity' }).click();
  await page.getByRole('option', { name: 'Cabin sound' }).click();
  await dialog.getByRole('button', { name: 'Save outcome' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('link', { name: 'Open opportunity' })).toHaveAttribute('href', '/proposals/opportunities?focus=' + opportunityId);
  expect((await workspace()).opportunities.filter((o: { clientId: string }) => o.clientId === clientId)).toHaveLength(1);
});

test('owner can compare a saved estimate with the call decision on a narrow screen', async ({ page, isMobile }, info) => {
  await page.setViewportSize({ width: isMobile ? 320 : 1024, height: 800 });
  await login(page, 'admin@e2e.test');
  const lead = await addLead(page, {
    title: 'TV mounting and whole-home audio', estimatedValueCents: 2_460_000,
    newCustomer: { displayName: 'Estimate fixture ' + info.project.name },
  });
  const row = await openCall(page, lead.id);
  await expect(row).toContainText('Estimate meets target');
  await expect(row).not.toContainText('TV mounting only');
  await row.getByRole('button', { name: /Open request/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('$24,600');
  await expect(dialog).toContainText('$12,000–$13,000');
  await dialog.getByRole('button', { name: 'Record outcome' }).click();
  await dialog.getByRole('button', { name: 'Pass', exact: true }).click();
  await dialog.getByRole('button', { name: 'Pass on lead' }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toHaveCount(0);
  await page.getByRole('button', { name: 'Owner review' }).click();
  await dialog.getByText('Compare call decisions').click();
  const comparison = dialog.getByRole('row', { name: /Estimate meets target/ });
  await expect(comparison.getByRole('cell').last()).toHaveText(/^[1-9]\d*$/);
  await expect(dialog).not.toContainText('$24,600');
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await noSideScroll(page);
});
