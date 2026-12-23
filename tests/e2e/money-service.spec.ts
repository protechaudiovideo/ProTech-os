import { revealCrmControl } from './crm-sections';
// Money and the service desk in the browser (docs/features/money-service.md, MNY-xxx / SVC-xxx): the job's Invoices
// tab with the pre-send check (it catches "Hi {Name},"), the Invoices overview with QuickBooks off, who sees money,
// a ticket opened and worked by a technician, and the closeout (service register, service plan) by a project
// manager. Runs on desktop and phone against the same database, so each step also works on the second run.
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';

async function theaterJobId(page: Page) {
  const res = await page.request.get('/api/crm/projects?q=Theater&status=all');
  expect(res.ok()).toBe(true);
  return ((await res.json()).items as Array<{ id: string; name: string }>).find((p) => p.name === 'Theater')!.id;
}

async function noSideScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test('an admin sets up the job’s invoices; the pre-send check catches a missing first name; the overview shows QuickBooks off', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  // Purchasing tests the separate manual deposit workflow on the shared job.
  // Never attach an authoritative unpaid schedule to that other test's project.
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const name = 'Schedule fixture ' + test.info().project.name;
  let jobId: string;
  try {
    const { rows } = await db.query<{ id: string }>(`
      with customer as (insert into core.customers(display_name, email)
        values ('Schedule household', 'schedule@example.test') returning id)
      insert into core.projects (customer_id, name, dtools_id, dtools_stage, price_cents)
      select id, $1, gen_random_uuid()::text, 'Install', 2549999 from customer returning id
    `, [name]);
    jobId = rows[0]!.id;
  } finally {
    await db.end();
  }
  await page.goto(`/projects/${jobId}?tab=invoices`);
  await expect(page.getByTestId('tab-invoices')).toBeVisible();
  const setup = page.getByTestId('card-invoice-setup');
  await expect(setup).toBeVisible();
  await page.getByTestId('select-invoice-terms').selectOption('standard');
  await page.getByTestId('button-save-schedule').click();
  await expect(page.getByTestId('text-invoice-terms')).toHaveText('Standard (50/40/10)');
  await expect(page.getByTestId('text-milestone-amount-1')).toHaveText('$12,750.00');
  await expect(page.getByTestId('text-milestone-amount-2')).toHaveText('$10,200.00');
  // The client has no first name: the greeting would read "Hi {Name}," and sending for approval is blocked.
  await expect(page.getByTestId('list-checks-1')).toContainText('Hi {Name},');
  await expect(page.getByTestId('button-request-approval-1')).toBeDisabled();
  await noSideScroll(page);

  await page.goto('/invoices');
  await expect(page.getByTestId('text-page-title')).toHaveText('Invoices');
  await expect(page.getByTestId('table-invoice-jobs')).toContainText(name);
  await expect(page.getByTestId('text-qbo-state')).toContainText('Off — add QBO_CLIENT_ID');
  await expect(page.getByTestId('text-stripe')).toContainText('Test mode'); // the e2e server runs a fake Stripe (PAYMENTS_FAKE_STRIPE)
  await noSideScroll(page);
});

test('technicians and project managers never see invoices; the server refuses them too', async ({ page, isMobile }) => {
  await login(page, 'tech@e2e.test');
  const jobId = await theaterJobId(page);
  await page.goto(`/projects/${jobId}`);
  await revealCrmControl(page, 'tab-job-closeout');
  await expect(page.getByTestId('tab-job-closeout')).toBeVisible();
  await expect(page.getByTestId('tab-job-invoices')).toHaveCount(0);
  await expect(page.getByTestId('tab-job-labor')).toHaveCount(0);
  expect((await page.request.get(`/api/money/jobs/${jobId}/invoices`)).status()).toBe(403);
  await page.request.post('/api/auth/logout', { headers: { Origin: new URL(page.url()).origin } });
  await page.context().clearCookies();

  await login(page, 'pm@e2e.test');
  await page.goto(`/projects/${jobId}`);
  await revealCrmControl(page, 'tab-job-labor');
  await expect(page.getByTestId('tab-job-labor')).toBeVisible();
  await expect(page.getByTestId('tab-job-invoices')).toHaveCount(0);
  expect((await page.request.get('/api/money/overview')).status()).toBe(403);
  if (!isMobile) await expect(page.getByTestId('nav-invoices')).toHaveCount(0);
  await revealCrmControl(page, 'tab-job-labor');
  await page.getByTestId('tab-job-labor').click();
  await expect(page.getByTestId('text-labor-actual')).toHaveText('0 h');
});

test('a technician opens a service ticket for a client and logs a free remote fix', async ({ page }, info) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/service');
  await expect(page.getByTestId('text-page-title')).toHaveText('Service Tickets');
  await page.getByTestId('button-new-ticket').click();
  // Other tests add customers whose names start with Smith too; pick the seeded one by its full name.
  await page.getByTestId('input-customer-search').fill('Smith Residence');
  await page.locator('[data-testid^="option-customer-"]', { hasText: 'Smith Residence' }).first().click();
  await expect(page.getByTestId('text-picked-customer')).toHaveText('Smith Residence');
  const title = `Doorbell offline (${info.project.name})`;
  await page.getByTestId('input-ticket-title').fill(title);
  await page.getByTestId('button-save-ticket').click();
  await expect(page.getByTestId('text-page-title')).toHaveText(title);
  await expect(page.getByTestId('text-ticket-status')).toHaveText('New');
  await expect(page.getByTestId('text-ticket-plan')).toBeVisible();
  // Technicians never see billing amounts.
  await expect(page.getByTestId('text-billing-amount')).toHaveCount(0);
  await page.getByTestId('input-log-minutes').fill('20');
  await page.getByTestId('button-log-work').click();
  await expect(page.getByTestId('text-minutes-free')).toHaveText('0.33 h');
  await noSideScroll(page);
  await page.goto('/service');
  await expect(page.getByText(title).filter({ visible: true }).first()).toBeVisible();
});

test('a project manager closes out the job: service register, then a service plan; the plans page lists it', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  const jobId = await theaterJobId(page);
  await page.goto(`/projects/${jobId}?tab=closeout`);
  await expect(page.getByTestId('tab-closeout')).toBeVisible();
  await expect(page.getByTestId('closeout-step-installed')).toHaveAttribute('data-done', 'false');
  await page.getByTestId('button-closeout-register').click();
  await expect(page.getByTestId('link-closeout-site')).toBeVisible();
  if (await page.getByTestId('button-closeout-plan').isVisible()) {
    await page.getByTestId('button-closeout-plan').click();
    await page.getByTestId('select-plan-tier').selectOption('priority');
    await page.getByTestId('button-save-plan').click();
  }
  await expect(page.getByTestId('text-closeout-plan')).toContainText('Priority plan');
  await expect(page.getByTestId('closeout-step-plan')).toHaveAttribute('data-done', 'true');
  await expect(page.getByTestId('stage-service')).toHaveAttribute('data-done', 'true');
  await noSideScroll(page);

  await page.getByTestId('link-closeout-site').click();
  await expect(page.getByTestId('text-page-title')).toHaveText('Smith Residence');
  await expect(page.getByTestId('text-unifi-state')).toContainText('UNIFI_SITE_MANAGER_API_KEY');
  await expect(page.getByTestId('text-site-plan')).toContainText('Priority');
  await noSideScroll(page);

  await page.goto('/service/plans');
  await expect(page.getByTestId('list-plan-tiers')).toContainText('$169.00/month');
  await expect(page.locator('[data-testid^="card-plan-"]').first()).toContainText('Smith Residence');
  await expect(page.locator('[data-testid^="card-plan-"]').first()).toContainText('$1,825.20');
  await noSideScroll(page);
});
