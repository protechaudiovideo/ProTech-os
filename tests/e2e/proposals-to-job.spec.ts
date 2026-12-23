// A ProTech OS proposal to a job (plan 5.9, D-36), desktop and phone: a proposal for an existing CRM customer,
// ProTech pricing rules applied, "Design racks", shared on the customer's private page, the client accepts by
// signing with ProTech Sign, and the job with its equipment list and payment milestones appears.
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

async function call(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(async ([m, p, b]) => {
    const r = await fetch(p as string, { method: m as string, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  }, [method, path, body] as const);
}

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test('a ProTech OS proposal: customer → pricing rules → client page → signed → job and milestones', async ({ page, browser }, info) => {
  test.setTimeout(240_000);
  const run = `${info.project.name}${info.retry ? `-r${info.retry}` : ''}-${Date.now().toString(36)}`;
  const customerName = `Rivera Home ${run}`;
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await login(page, 'admin@e2e.test');
  const made = await call(page, 'POST', '/api/crm/customers', { displayName: customerName, email: `rivera-${run}@example.test`, property: { address1: '12 Elm St', city: 'Wayne', state: 'PA', postalCode: '19087' } });
  expect(made.status).toBe(201);

  let quoteId = '';
  await test.step('start a proposal for the existing CRM customer', async () => {
    await page.goto('/proposals/quotes');
    await page.getByRole('button', { name: 'New proposal', exact: true }).click();
    await page.getByTestId('button-new-for-customer').click();
    await page.getByTestId('input-customer-search').fill(customerName);
    await page.getByRole('option', { name: new RegExp(customerName) }).click();
    await page.getByTestId('input-proposal-name').fill(`Rivera theater ${run}`);
    await page.getByTestId('button-create-customer-proposal').click();
    await expect(page).toHaveURL(/\/proposals\/quotes\/[^/?]+\?tab=quoting/);
    quoteId = new URL(page.url()).pathname.split('/').pop()!;
  });

  await test.step('add equipment, then apply the pricing rules', async () => {
    const ws = (await call(page, 'GET', '/api/proposals/workspace')).body;
    const lines = [
      { id: 'ln_udm', name: 'UniFi Dream Machine Pro', manufacturer: 'Ubiquiti', model: 'UDM-PRO', quantity: 1, priceCents: 37_900, costCents: 30_000, laborHours: 1, location: 'Rack', system: 'Network' },
      { id: 'ln_tv', name: '75 inch TV', manufacturer: 'Sony', model: 'XR75', quantity: 2, priceCents: 200_000, costCents: 150_000, laborHours: 2, location: 'Theater', system: 'Video' },
    ];
    const saved = await call(page, 'POST', '/api/proposals/workspace', { command: { type: 'quote.save', quoteId, patch: { lines } }, revision: ws.revision });
    expect(saved.status).toBe(200);
    await page.goto(`/proposals/quotes/${quoteId}?tab=protech`);
    await expect(page.getByTestId('panel-protech')).toBeVisible();
    await expect(page.getByTestId('list-rule-issues')).toContainText('UniFi');
    await page.getByTestId('button-apply-rules').click();
    await expect(page.getByTestId('list-rule-changes')).toContainText('cost + 40%');
    await expect(page.getByTestId('text-rules-ok')).toBeVisible();
    await noSidewaysScroll(page);
  });

  await test.step('"Design racks" opens the Rack Builder for the proposal’s job', async () => {
    await page.getByTestId('button-design-racks').click();
    await expect(page).toHaveURL(/\/rack-builder\/jobs\/[0-9a-f-]{36}$/);
    await page.goto(`/proposals/quotes/${quoteId}?tab=protech`);
  });

  let link = '';
  await test.step('share it: a link to copy, nothing sent', async () => {
    await page.getByTestId('button-share-client').click();
    link = await page.getByTestId('text-client-link').innerText();
    expect(link).toMatch(/\/c\/[A-Za-z0-9_-]{20,}$/);
  });

  await test.step('the client reads it on their page and accepts by signing', async () => {
    const ctx = await browser.newContext({ ...info.project.use });
    const client = await ctx.newPage();
    client.on('pageerror', (e) => errors.push(`client: ${e.message}`));
    await client.goto(link);
    await expect(client.getByTestId('text-link-customer')).toHaveText(customerName);
    await client.getByTestId('card-shared-proposals').getByRole('button').first().click();
    await expect(client.getByTestId('badge-proposal-state')).toHaveText('Ready for you to review');
    await expect(client.getByTestId('proposal-document')).toContainText('UniFi Dream Machine Pro');
    await expect(client.getByTestId('text-deposit-instructions')).toBeVisible();
    await expect(client.getByTestId('button-pay-deposit')).toHaveCount(0); // online payments are off
    await noSidewaysScroll(client);
    await client.getByTestId('button-accept-sign').click();
    await expect(client.getByTestId('text-signing-title')).toBeVisible();
    await client.locator('[data-testid^="sign-field-"]').first().click();
    await client.getByTestId('tab-type').click();
    await expect(client.getByTestId('input-typed-signature')).not.toHaveValue('');
    await client.getByTestId('button-apply-signature').click();
    await client.getByTestId('checkbox-consent').click();
    await client.getByTestId('button-finish-signing').click();
    await expect(client.getByTestId('signing-notice')).toContainText(/signed|complete/i);
    await client.goto(link);
    await client.getByTestId('card-shared-proposals').getByRole('button').first().click();
    await expect(client.getByTestId('text-accepted')).toContainText(`signed by ${customerName}`);
    await ctx.close();
  });

  await test.step('ProTech sees it accepted, with the job, equipment list and milestones', async () => {
    const unavailable = '**/api/proposals/os/projects/*/handoff';
    await page.route(unavailable, route => route.fulfill({
      status: 409, json: { code: 'billing_customer_review', error: 'Review the signed customer and linked job before continuing.' },
    }));
    await page.goto(`/proposals/quotes/${quoteId}?tab=protech`);
    await expect(page.getByText(`Signed by ${customerName}`).first()).toBeVisible();
    const panel = page.getByRole('region', { name: 'After acceptance' });
    await expect(panel).toBeVisible();
    const hold = page.getByTestId('handoff-unavailable');
    await expect(hold).toContainText('Review the signed customer');
    if (process.env.HANDOFF_PROOF) {
      await panel.evaluate(e => e.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: process.env.HANDOFF_PROOF + '/conflict-' + info.project.name + '.png', animations: 'disabled' });
    }
    await expect(panel.getByRole('button', { name: 'Create the job and equipment list' })).toHaveCount(0);
    await expect(page.getByTestId('link-open-job')).toHaveCount(0);
    await page.unroute(unavailable);
    await hold.getByRole('button', { name: 'Check again' }).click();
    await expect(page.getByTestId('text-handoff')).toContainText('2 equipment lines');

    // A later failed refresh must also hide the previously loaded job and milestones.
    await page.route(unavailable, route => route.fulfill({ status: 503, json: { error: 'Unavailable.' } }));
    await panel.getByRole('button', { name: 'Refresh list' }).click();
    await expect(hold).toBeVisible();
    await expect(page.getByTestId('table-milestones')).toHaveCount(0);
    await expect(page.getByTestId('link-open-job')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Create the job and equipment list' })).toHaveCount(0);
    await page.unroute(unavailable);
    await hold.getByRole('button', { name: 'Check again' }).click();
    await expect(page.getByTestId('text-handoff')).toContainText('2 equipment lines');
    await expect(page.getByTestId('table-milestones').locator('tr')).toHaveCount(3);
    await expect(page.getByTestId('table-milestones')).toContainText('First install day');
    await noSidewaysScroll(page);
    const job = page.getByTestId('link-open-job');
    const href = await job.getAttribute('href');
    await page.goto(href!);
    await expect(page.getByTestId('badge-job-source')).toHaveText('Created in ProTech OS');
    const jobId = href!.split('/').pop()!;
    const schedule = await call(page, 'GET', `/api/proposals/os/jobs/${jobId}/payment-schedule`);
    expect(schedule.body.schedule.paymentSchedule.map((m: { dueEvent: string }) => m.dueEvent)).toEqual(['acceptance', 'first_install_day', 'substantial_completion']);
  });

  expect(errors).toEqual([]);
});
