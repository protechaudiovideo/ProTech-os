import { revealCrmControl } from './crm-sections';
// The customer page as the hub (plan 5.11, docs/features/crm.md CRM-HUB-xxx): tabs for jobs, proposals, documents,
// messages, service and the timeline; quick actions; each tab and action only with its module's access, and
// prices or invoice amounts only for the people who may see them.
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

async function smith(page: Page) {
  const res = await page.request.get('/api/crm/customers?q=Smith%20Residence');
  expect(res.ok()).toBe(true);
  return ((await res.json()).items as Array<{ id: string; displayName: string }>).find((c) => c.displayName === 'Smith Residence')!.id;
}

async function theater(page: Page) {
  const res = await page.request.get('/api/crm/projects?q=Theater&status=all');
  return ((await res.json()).items as Array<{ id: string; name: string }>).find((p) => p.name === 'Theater')!.id;
}

test('an admin sees every hub tab and the quick actions (CRM-HUB-001..008)', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  const customerId = await smith(page);
  const jobId = await theater(page);
  const title = `Kitchen speaker crackles ${info.project.name}`;
  const created = await page.request.post('/api/service/tickets', { data: { customerId, title, channel: 'phone' } });
  expect(created.status()).toBe(201);

  await page.goto(`/customers/${customerId}`);
  await expect(page.getByTestId('text-page-title')).toHaveText('Smith Residence');
  for (const t of ['overview', 'jobs', 'proposals', 'documents', 'messages', 'service', 'timeline']) {
    await revealCrmControl(page, `tab-${t}`);
    await expect(page.getByTestId(`tab-${t}`)).toBeVisible();
  }
  for (const a of ['start-intake', 'new-proposal', 'new-rack', 'new-ticket']) {
    await revealCrmControl(page, `button-customer-${a}`);
    await expect(page.getByTestId(`button-customer-${a}`)).toBeVisible();
  }

  // Jobs: the stage from the job lifecycle, the counts and (admins) price and invoices; the name opens the job hub.
  await page.getByTestId('tab-jobs').click();
  await expect(page).toHaveURL(/\?tab=jobs$/);
  const card = page.getByTestId(`hub-job-${jobId}`);
  await expect(card.getByTestId(`badge-stage-${jobId}`)).toContainText('of 14');
  await expect(card.getByTestId(`count-equipment-${jobId}`)).toBeVisible();
  await expect(card.getByTestId(`text-job-price-${jobId}`)).toHaveText('$25,499.99');
  await expect(card.getByTestId(`text-job-invoices-${jobId}`)).toBeVisible();

  await revealCrmControl(page, 'tab-proposals');
  await page.getByTestId('tab-proposals').click();
  await expect(page.getByTestId('text-no-proposals').or(page.locator('[data-testid^="hub-opportunity-"]').first())).toBeVisible();
  await revealCrmControl(page, 'tab-documents');
  await page.getByTestId('tab-documents').click();
  await expect(page.getByText('Sign documents')).toBeVisible();
  await expect(page.getByText('Site intakes')).toBeVisible();
  await revealCrmControl(page, 'tab-messages');
  await page.getByTestId('tab-messages').click();
  await expect(page.getByTestId('text-message-phones')).toContainText('(610) 555-0101');
  await revealCrmControl(page, 'tab-service');
  await page.getByTestId('tab-service').click();
  await expect(page.getByText(title)).toBeVisible();
  await expect(page.getByTestId('hub-service-plan')).toBeVisible();
  await revealCrmControl(page, 'tab-timeline');
  await page.getByTestId('tab-timeline').click();
  await expect(page).toHaveURL(/\?tab=timeline$/);

  // ?tab= opens a tab directly.
  await page.goto(`/customers/${customerId}?tab=service`);
  await expect(page.getByText(title)).toBeVisible();

  // Phone-first: no sideways scroll.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  // New service ticket opens the Service form with the customer picked.
  await revealCrmControl(page, 'button-customer-new-ticket');
  await page.getByTestId('button-customer-new-ticket').click();
  await expect(page).toHaveURL(/\/service\?new=1&customerId=/);
  await expect(page.getByTestId('text-picked-customer')).toHaveText('Smith Residence');
  await page.keyboard.press('Escape');

  // New rack: with one job it goes straight to that job's racks; with more (other tests add jobs for this customer)
  // it asks which job first.
  await page.goto(`/customers/${customerId}`);
  await revealCrmControl(page, 'button-customer-new-rack');
  const newRack = page.getByTestId('button-customer-new-rack');
  const oneJob = (await newRack.evaluate((el) => el.tagName)) === 'A';
  await newRack.click();
  if (!oneJob) await page.getByTestId(`menu-new-rack-${jobId}`).click();
  await expect(page).toHaveURL(new RegExp(`/rack-builder/jobs/${jobId}$`));
});

test('a technician gets only the tabs and actions of their modules, with no prices (CRM-HUB-009)', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  const customerId = await smith(page);
  const jobId = await theater(page);
  await page.goto(`/customers/${customerId}`);
  await expect(page.getByTestId('text-page-title')).toHaveText('Smith Residence');
  for (const t of ['overview', 'jobs', 'documents', 'service', 'timeline']) {
    await revealCrmControl(page, `tab-${t}`);
    await expect(page.getByTestId(`tab-${t}`)).toBeVisible();
  }
  // No Proposals and no Auto SMS for technicians (D-39 role list).
  await expect(page.getByTestId('tab-proposals')).toHaveCount(0);
  await expect(page.getByTestId('tab-messages')).toHaveCount(0);
  await expect(page.getByTestId('button-customer-new-proposal')).toHaveCount(0);
  await expect(page.getByTestId('button-customer-new-rack')).toHaveCount(0); // Rack Builder "view"
  await revealCrmControl(page, 'button-customer-new-ticket');
  await expect(page.getByTestId('button-customer-new-ticket')).toBeVisible(); // Service "edit"
  await expect(page.getByText('$25,499.99')).toHaveCount(0);

  await page.getByTestId('tab-jobs').click();
  await expect(page.getByTestId(`badge-stage-${jobId}`)).toBeVisible();
  await expect(page.getByTestId(`text-job-price-${jobId}`)).toHaveCount(0);
  await expect(page.getByTestId(`text-job-invoices-${jobId}`)).toHaveCount(0);
  expect((await page.request.get(`/api/crm/customers/${customerId}/messages`)).status()).toBe(403);
});

test('a project manager sees job prices but never invoice amounts (D-39)', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  const customerId = await smith(page);
  const jobId = await theater(page);
  await page.goto(`/customers/${customerId}?tab=jobs`);
  await expect(page.getByTestId(`text-job-price-${jobId}`)).toHaveText('$25,499.99');
  await expect(page.getByTestId(`text-job-invoices-${jobId}`)).toHaveCount(0);
  await revealCrmControl(page, 'tab-proposals');
  await expect(page.getByTestId('tab-proposals')).toBeVisible();
  await revealCrmControl(page, 'tab-messages');
  await expect(page.getByTestId('tab-messages')).toBeVisible();
});

test('a manager opens a newly created service ticket from the client without waiting for contract data', async ({ page }, info) => {
  await login(page, 'pm@e2e.test');
  const customerId = await smith(page);
  const title = `Room audio follow-up ${info.project.name}`;
  const response = await page.request.post('/api/service/tickets', { data: { customerId, title } });
  expect(response.status()).toBe(201);
  const ticket = await response.json();
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/service/contracts?customerId=*', async route => {
    await ready;
    await route.fulfill({ json: { contracts: [] } });
  });
  await page.route('**/api/service/tickets?status=all&customerId=*', route =>
    route.fulfill({ status: 429, json: { error: 'Please retry this request.' } }), { times: 1 });
  try {
    await page.goto(`/customers/${customerId}?tab=service`);
    await expect(page.getByText('Couldn’t load service tickets.')).toBeVisible();
    await expect(page.getByTestId('text-no-tickets')).toHaveCount(0);
    await page.getByRole('button', { name: 'Try again' }).click();
    const link = page.getByTestId(`hub-ticket-${ticket.number}`);
    await expect(link).toContainText(title);
    await expect(link).toHaveAttribute('href', `/service/tickets/${ticket.id}`);
    await link.click();
    await expect(page.getByTestId('text-page-title')).toHaveText(title);
    await expect(page.getByTestId('text-ticket-status')).toHaveText('New');
  } finally {
    release();
  }
});
