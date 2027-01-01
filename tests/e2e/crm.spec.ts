import { revealCrmControl } from './crm-sections';
// Phase 2 workflows in the browser: customers, timeline, pipeline, follow-ups, customer link, review list.
import { expect, test } from '@playwright/test';
import { login } from './login';
import { openSection, revealSection } from './nav';

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

test('view-only staff can browse imported customers and projects but not change them', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  await page.getByTestId('card-module-crm').click();
  await expect(page).toHaveURL(/\/customers$/);
  await expect(page.getByTestId('button-new-customer')).toHaveCount(0);
  await page.getByTestId('input-customer-search').fill('Beach Ave');
  await page.getByRole('link', { name: 'Smith Residence' }).click();
  await expect(page.getByTestId('text-page-title')).toHaveText('Smith Residence');
  await expect(page.getByText('Shore house')).toBeVisible();
  await expect(page.getByText('Jane Smith')).toBeVisible();
  await expect(page.getByTestId('button-edit-customer')).toHaveCount(0);
  await page.locator('[data-testid^="project-"]').getByText('Theater', { exact: true }).click();
  // The project page is the job hub (SPN-012): plain title, and no price for field roles.
  await expect(page.getByTestId('text-page-title')).toHaveText('Smith Residence');
  await expect(page.getByTestId('job-display-name')).toHaveText('Theater');
  await expect(page.getByTestId('link-job-customer')).toHaveText('Smith Residence');
  await expect(page.getByText('$25,499.99')).toHaveCount(0);
  // Costs are for Customers "manage" only.
  await openSection(page, 'tab-crm-products');
  await expect(page.getByText('Sonos AMP')).toBeVisible();
  await expect(page.getByText('$450')).toHaveCount(0);
  await expect(page.getByTestId('tab-crm-review')).toHaveCount(0);
});

test('a new customer gets an address and a timeline note', async ({ page }, info) => {
  const name = `Lee Family ${info.project.name}`;
  await login(page, 'va@e2e.test');
  await page.goto('/customers');
  await page.getByTestId('button-new-customer').click();
  await page.getByTestId('input-customer-name').fill(name);
  await page.getByTestId('input-customer-email').fill(`lee-${info.project.name}@example.com`);
  await revealCrmControl(page, 'input-customer-address');
  const address = '9 SouthWestMeadowwoodCountryEstatesTurnpike Rd';
  await page.getByTestId('input-customer-address').fill(address);
  await page.getByTestId('button-save-customer').click();
  await expect(page.getByTestId('text-page-title')).toHaveText(name);
  const directions = page.getByRole('link', { name: address });
  await expect(directions).toBeVisible();
  await expect(directions).toHaveAttribute('href', /SouthWestMeadowwoodCountryEstatesTurnpike/);
  await expect.poll(() => directions.evaluate(el =>
    el.scrollWidth <= el.clientWidth + 1 &&
    el.getBoundingClientRect().right <= el.parentElement!.getBoundingClientRect().right + 1
  )).toBe(true);
  await revealCrmControl(page, 'tab-timeline');
  await page.getByTestId('tab-timeline').click();
  await expect(page.getByText('Customer added by Val Assistant')).toBeVisible();
  await page.getByTestId('button-compose-note').click();
  await page.getByTestId('input-note-title').fill('Asked about outdoor speakers');
  await page.getByTestId('button-add-note').click();
  await expect(page.getByTestId('list-timeline').getByText('Asked about outdoor speakers')).toBeVisible();
});

test('a lead moves through the pipeline and its follow-up is done', async ({ page }, info) => {
  const title = `Whole-home audio ${info.project.name}`;
  await login(page, 'va@e2e.test');
  await page.goto('/pipeline');
  await page.getByTestId('button-new-lead').click();
  await page.getByTestId('button-lead-new-customer').click();
  await page.getByTestId('input-lead-customer-name').fill(`Park Residence ${info.project.name}`);
  await page.getByTestId('input-lead-title').fill(title);
  await revealCrmControl(page, 'input-lead-follow-up');
  await page.getByTestId('input-lead-follow-up').fill(today());
  await page.getByTestId('button-save-lead').click();
  const card = page.locator('[data-testid^="card-lead-"]', { hasText: title });
  await expect(page.getByTestId('column-lead').locator('[data-testid^="card-lead-"]', { hasText: title })).toBeVisible();
  await expect(card.getByText('Today')).toBeVisible();
  // Plan 5.11: "Move to <next stage>" on the card, and any stage from its menu.
  await card.locator('[data-testid^="button-next-stage-"]').click();
  await expect(page.getByTestId('column-discovery_call').locator('[data-testid^="card-lead-"]', { hasText: title })).toBeVisible();
  await card.locator('[data-testid^="button-stage-menu-"]').click();
  await page.getByRole('menuitemradio', { name: 'Scheduling' }).click();
  // Rarely used stages share the "Other stages" column unless "All stages" is on.
  await expect(page.getByTestId('column-other').locator('[data-testid^="card-lead-"]', { hasText: title })).toBeVisible();
  await page.getByTestId('switch-all-stages').click();
  await expect(page.getByTestId('column-scheduling').locator('[data-testid^="card-lead-"]', { hasText: title })).toBeVisible();
  await page.getByTestId('switch-all-stages').click();

  await openSection(page, 'tab-crm-follow-ups');
  const row = page.locator('[data-testid^="row-follow-up-"]', { hasText: title });
  await expect(row).toBeVisible();
  await row.locator('[data-testid^="button-done-"]').click();
  await expect(row).toHaveCount(0);
});

test('admins manage the customer link; the customer opens it without logging in', async ({ page, browser }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/customers');
  await page.getByTestId('input-customer-search').fill('Smith Residence');
  await page.getByRole('link', { name: 'Smith Residence' }).click();
  await page.getByTestId('button-create-link').click();
  const url = await page.getByTestId('input-customer-link').inputValue();
  expect(url).toMatch(/\/c\/[A-Za-z0-9_-]{20,}$/);
  const path = new URL(url).pathname;

  const outsider = await browser.newPage();
  await outsider.goto(path);
  await expect(outsider.getByTestId('text-link-customer')).toHaveText('Smith Residence');
  await outsider.locator('summary').filter({ hasText: /^Proposals/ }).click();
  await expect(outsider.getByText('No proposals yet.')).toBeVisible();

  await page.getByTestId('button-revoke-link').click();
  await expect(page.getByTestId('text-link-status')).toHaveText('No active link.');
  await outsider.reload();
  await expect(outsider.getByTestId('text-link-invalid')).toBeVisible();
  await outsider.close();
});

test('the review list is for Customers "manage"; D-Tools is gone from Customers (D-51)', async ({ page }) => {
  await login(page, 'pm@e2e.test'); // Customers: edit
  await page.goto('/crm/review');
  await expect(page.getByTestId('text-not-found')).toBeVisible();
  await page.goto('/customers');
  await expect(page.getByTestId('tab-crm-review')).toHaveCount(0);
  await expect(await revealSection(page, 'tab-crm-projects')).toHaveText('Projects');
  await expect(page.getByTestId('tab-crm-review')).toHaveCount(0);

  await page.context().clearCookies();
  await login(page, 'admin@e2e.test');
  await page.goto('/crm/d-tools'); // the old address opens the review list
  await expect(page).toHaveURL(/\/crm\/review$/);
  await expect(page.getByTestId('text-page-title')).toHaveText('Review');
  await expect(page.getByTestId('button-dtools-sync')).toHaveCount(0);
  await expect(page.getByText('D-Tools')).toHaveCount(0);
  // A customer copied from D-Tools carries no D-Tools tag or note and is edited like any other.
  await page.goto('/customers');
  await page.getByTestId('input-customer-search').fill('Beach Ave');
  await page.getByRole('link', { name: 'Smith Residence' }).click();
  await expect(page.getByTestId('text-page-title')).toHaveText('Smith Residence');
  await expect(page.getByTestId('button-edit-customer')).toHaveText('Edit');
  await expect(page.getByText('D-Tools')).toHaveCount(0);
});

test('a duplicate record is folded into the kept customer from the review list', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Uses the one seeded review item; the phone run would find it already resolved.');
  await login(page, 'admin@e2e.test');
  await page.goto('/crm/review');
  const row = page.locator('[data-testid^="row-review-"]', { hasText: 'John Day / John Day' });
  await expect(row.getByText('C-397')).toBeVisible();
  await expect(row.getByText('1 project')).toBeVisible();
  await row.locator('[data-testid^="select-record-"]').click();
  await page.getByRole('option', { name: 'John Day (C-397)' }).click();
  await row.locator('[data-testid^="button-same-"]').click();
  await expect(page.getByTestId('text-no-reviews')).toBeVisible();

  await page.goto('/customers');
  await page.getByTestId('input-customer-search').fill('John Day');
  await expect(page.locator('[data-testid^="row-customer-"]')).toHaveCount(1);
  await page.getByRole('link', { name: 'John Day' }).click();
  await revealCrmControl(page, 'tab-timeline');
  await page.getByTestId('tab-timeline').click();
  await expect(page.getByText('Duplicate record C-185 folded into this customer (same person)')).toBeVisible();
});

test('client names open the CRM profile and the project description opens its job', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  const { items } = await (await page.request.get('/api/crm/projects?q=P-2001')).json();
  const job = items.find((p: { number: string }) => p.number === 'P-2001');
  await page.goto('/projects');
  const row = page.getByTestId(`row-project-${job.id}`);
  await expect(row).not.toContainText('P-2001');
  await row.getByRole('link', { name: 'Smith Residence' }).click();
  await expect(page).toHaveURL('/customers/' + job.customerId);
  await expect(page.getByText('Jane Smith')).toBeVisible();
  await page.goBack();
  await row.getByRole('link', { name: 'Theater' }).press('Enter');
  await expect(page).toHaveURL('/projects/' + job.id);
  // An href alone missed the compact header's section picker intercepting taps.
  await page.getByTestId('link-job-client').click();
  await expect(page).toHaveURL('/customers/' + job.customerId);
  await expect(page.getByText('Jane Smith')).toBeVisible();
});

test('imported project and package labels wrap within their rows', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  const { items } = await (await page.request.get('/api/crm/projects?q=P-2001')).json();
  const job = items.find((p: { number: string }) => p.number === 'P-2001');
  const name = 'NetworkDistributionCabinetControl4MultichannelAmplifierRC450301';
  await page.route('**/api/crm/projects?*', route => route.fulfill({ json: {
    items: [{ ...job, displayProjectName: name }], page: 1, pageSize: 50, total: 1,
  } }));
  await page.route(`**/api/jobs/${job.id}/packages`, route => route.fulfill({ json: {
    packages: [], candidates: [{ id: 'candidate', linked: false, poNumber: '12345', name,
      carrier: 'FedEx', trackingNumber: '123456789', status: 'out_for_delivery' }],
  } }));
  if (isMobile) await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/projects');
  const row = page.getByTestId(`row-project-${job.id}`);
  await expect(row.getByRole('link', { name, exact: true })).toBeVisible();
  expect(await row.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.goto(`/projects/${job.id}?tab=packages`);
  const card = page.getByTestId('card-package-candidate');
  await expect(card.getByRole('link', { name, exact: true })).toBeVisible();
  expect(await card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await expect(card).toContainText('Unconfirmed match');
});
