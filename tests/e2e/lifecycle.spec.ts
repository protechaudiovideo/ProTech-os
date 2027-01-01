import { revealCrmControl } from './crm-sections';
// The job lifecycle in the browser (docs/features/lifecycle.md, LIF-xxx): the stage bar and "what's blocking" on
// the job hub, kickoff and readiness, a change order from field capture to Ben's approval, the daily report,
// logins, Job settings and the phone "My day" view. Runs on desktop and phone (same database, one after the
// other), so every step is written to work on the second run too.
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';
import { siteTest, confirmedMap, confirmedAddress } from './schedule-sites';

async function logout(page: Page) {
  await page.request.post('/api/auth/logout', { headers: { Origin: new URL(page.url()).origin } });
  await page.context().clearCookies();
}

async function theaterJobId(page: Page) {
  const res = await page.request.get('/api/crm/projects?q=Theater&status=all');
  expect(res.ok()).toBe(true);
  return ((await res.json()).items as Array<{ id: string; name: string }>).find((p) => p.name === 'Theater')!.id;
}

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

async function noSideScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test('a project manager sees the stage bar, what is blocking, the kickoff checklist and readiness', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  const jobId = await theaterJobId(page);
  await page.goto(`/projects/${jobId}`);
  await expect(page.getByTestId('text-page-title')).toHaveText('Smith Residence');
  await expect(page.getByTestId('job-display-name')).toHaveText('Theater');
  await expect(page.getByTestId('card-stage-bar')).toBeVisible();
  await expect(page.getByTestId('stage-lead')).toHaveAttribute('data-done', 'true');
  await expect(page.getByTestId('list-blocking')).toBeVisible();
  await revealCrmControl(page, 'link-design-racks');
  await expect(page.getByTestId('link-design-racks')).toHaveAttribute('href', `/rack-builder/jobs/${jobId}`);

  // All stages, with their details.
  await page.getByTestId('button-stage-details').click();
  await expect(page.getByTestId('list-stage-details')).toContainText('Deposit cleared');

  // Kickoff checklist on the Readiness tab.
  await revealCrmControl(page, 'tab-job-readiness');
  await page.getByTestId('tab-job-readiness').click();
  await expect(page.getByTestId('card-kickoff')).toBeVisible();
  const meeting = page.getByTestId('check-kickoff-kickoff_meeting');
  if ((await meeting.getAttribute('data-state')) !== 'checked') await meeting.click();
  await expect(meeting).toHaveAttribute('data-state', 'checked');
  await expect(page.getByTestId('card-kickoff')).toContainText('Pat Manager');
  await expect(page.getByTestId('card-readiness')).toBeVisible();
  await expect(page.getByTestId('card-sundries')).toBeVisible();
  await expect(page.getByTestId('link-kickoff-racks')).toHaveAttribute('href', `/rack-builder/jobs/${jobId}`);
  await noSideScroll(page);

  // Start site intake opens a new intake for the job's customer.
  await revealCrmControl(page, 'button-start-intake');
  await page.getByTestId('button-start-intake').click();
  await expect(page).toHaveURL(/\/intake\?id=/);
});

test('change order: a technician captures a change, the project manager prices and sends it, Ben approves', async ({ page }, info) => {
  const what = `Patio TV mount ${info.project.name}`;
  await login(page, 'tech@e2e.test');
  const jobId = await theaterJobId(page);
  await page.goto(`/projects/${jobId}?tab=change-orders`);
  await page.getByTestId('button-add-change').click();
  await expect(page.getByTestId('input-co-price')).toHaveCount(0); // technicians never price
  await page.getByTestId('input-co-description').fill(what);
  await page.getByTestId('input-co-note').fill('Client asked on site');
  await page.getByTestId('button-save-change').click();
  const card = page.locator('[data-testid^="card-change-order-"]', { hasText: what });
  await expect(card).toBeVisible();
  await expect(card.getByText('$')).toHaveCount(0);
  await logout(page);

  await login(page, 'pm@e2e.test');
  await page.goto(`/projects/${jobId}?tab=change-orders`);
  const pmCard = page.locator('[data-testid^="card-change-order-"]', { hasText: what });
  const line = pmCard.locator('[data-testid^="co-line-"]', { hasText: what });
  await line.locator('[data-testid^="input-price-"]').fill('450');
  await line.locator('[data-testid^="button-save-price-"]').click();
  await expect(line).toContainText('$450.00');
  // Other field changes on the same draft (from the My day test) get a price too, so it can be sent.
  for (const other of await pmCard.locator('[data-testid^="co-line-"]', { hasNotText: what }).all()) {
    if (!(await other.getByText('To price').count())) continue;
    await other.locator('[data-testid^="input-price-"]').fill('100');
    await other.locator('[data-testid^="button-save-price-"]').click();
    await expect(other).toContainText('$100.00');
  }
  const pending = pmCard.getByRole('button', { name: 'Record requester' });
  for (let count = await pending.count(); count > 0; count--) {
    await pending.first().click();
    const details = page.getByRole('dialog');
    await details.locator('#office-requested-by').fill('Taylor Reed');
    await details.getByRole('radio', { name: 'No', exact: true }).click();
    await details.getByRole('button', { name: 'Save details' }).click();
    await expect(pending).toHaveCount(count - 1);
  }
  await pmCard.locator('[data-testid^="button-send-change-order-"]').click();
  await expect(pmCard.locator('[data-testid^="status-change-order-"]')).toHaveText('Ready for Ben');
  await logout(page);

  await login(page, 'admin@e2e.test');
  await page.goto(`/projects/${jobId}?tab=change-orders`);
  const benCard = page.locator('[data-testid^="card-change-order-"]', { hasText: what });
  await benCard.locator('[data-testid^="button-approve-change-order-"]').click();
  await expect(benCard.locator('[data-testid^="status-change-order-"]')).toHaveText('Approved, ready to send');
  await expect(benCard.locator('[data-testid^="link-pdf-change-order-"]')).toBeVisible();
  await noSideScroll(page);
});

test('a technician files the daily report and reads a login a project manager saved', async ({ page }, info) => {
  const label = `Wi-Fi ${info.project.name}`;
  await login(page, 'pm@e2e.test');
  const jobId = await theaterJobId(page);
  const dayUrl = '/api/lifecycle/jobs/' + jobId + '/daily-reports/';
  const day = await (await page.request.get(dayUrl + 'day')).json();
  if (!day.filed) {
    const tech = day.people.find((p: { name: string }) => p.name === 'Terry Tech');
    const assigned = await page.request.put(dayUrl + 'lead', { data: {
      date: day.date, revision: day.revision, leadId: tech.id, attendeeIds: [tech.id],
    } });
    expect(assigned.ok()).toBeTruthy();
  }
  await page.goto(`/projects/${jobId}?tab=logins`);
  await page.getByTestId('button-add-login').click();
  await page.getByTestId('input-login-label').fill(label);
  await page.getByTestId('input-login-username').fill('SmithHome');
  await page.getByTestId('input-login-password').fill(`pw-${info.project.name}-77`);
  await page.getByTestId('button-save-login').click();
  await expect(page.getByTestId('list-logins')).toContainText(label);
  await logout(page);

  await login(page, 'tech@e2e.test');
  await page.goto(`/projects/${jobId}?tab=logins`);
  const row = page.locator('[data-testid^="login-"]', { hasText: label });
  await expect(row).not.toContainText(`pw-${info.project.name}-77`);
  await row.locator('[data-testid^="button-reveal-"]').click();
  await expect(row).toContainText(`pw-${info.project.name}-77`);
  await expect(page.getByTestId('button-add-login')).toHaveCount(0);

  await revealCrmControl(page, 'tab-job-reports');
  await page.getByTestId('tab-job-reports').click();
  await page.getByTestId('button-new-report').click();
  await page.getByTestId('input-report-done').fill(`Racked the theater (${info.project.name})`);
  await page.getByTestId('report-toOrder-none').click();
  await page.getByTestId('report-changeOrders-none').click();
  await page.getByTestId('button-add-scope').click();
  await page.locator('[data-testid^="input-scope-"]').last().fill(`Second keypad by the door ${info.project.name}`);
  await page.getByTestId('button-submit-report').click();
  await expect(page.locator('[data-testid^="card-report-"]').first()).toContainText(`Racked the theater (${info.project.name})`);
  await noSideScroll(page);
});

siteTest('My Day on a phone: today’s job, directions, checklist, equipment and logins, no prices', async ({ page, sites }, info) => {
  if (info.project.name === 'phone') await page.setViewportSize({ width: 390, height: 844 });
  await login(page, 'pm@e2e.test');
  const jobId = sites.confirmed;
  const people = (await (await page.request.get('/api/lifecycle/people')).json()) as Array<{ id: string; name: string }>;
  const terry = people.find((u) => u.name === 'Terry Tech')!;
  const pat = people.find((u) => u.name === 'Pat Manager')!;
  for (const id of [jobId, sites.pending]) {
    const saved = await page.request.put(`/api/lifecycle/jobs/${id}/schedule`, { data: { installStart: today(), crewUserIds: [terry.id, pat.id] } });
    expect(saved.ok()).toBe(true);
  }
  await page.goto('/my-day');
  const pending = page.getByTestId(`my-day-job-${sites.pending}`);
  await expect(pending.getByTestId('link-site-review')).toHaveAttribute('href', `/projects/${sites.pending}?tab=documents`);
  await expect(pending.getByTestId('link-directions')).toHaveCount(0);
  await logout(page);

  await login(page, 'tech@e2e.test');
  if (info.project.name === 'phone') await page.getByTestId('button-sidebar-toggle').click();
  await page.getByTestId('nav-my-day').click();
  await expect(page).toHaveURL(/\/my-day$/);
  await expect(page.getByTestId('text-page-title')).toHaveText('My Day');
  const job = page.getByTestId(`my-day-job-${jobId}`);
  await expect(job.getByTestId('text-day-job-name')).toHaveText('Theater installation');
  await expect(job.getByTestId('link-directions')).toHaveText(confirmedAddress);
  await expect(job.getByTestId('link-directions')).toHaveAttribute('href', confirmedMap);
  await expect(job.getByTestId('link-directions')).toHaveAttribute('title', 'Directions in Google Maps');
  await expect(pending.getByTestId('link-site-review')).toHaveAttribute('href', `/projects/${sites.pending}?tab=readiness`);
  await expect(pending.getByTestId('link-directions')).toHaveCount(0);
  await expect(pending).not.toContainText(/Birch Lane|Oak Road|Former Place/);
  await expect(job.getByTestId('link-clock')).toHaveAttribute('href', '/timeclock');
  await expect(job.getByTestId('card-sundries')).toBeVisible();
  await expect(job.getByText('Logins and Wi-Fi')).toBeVisible();
  await expect(job.getByText(/\$\d/)).toHaveCount(0);
  await noSideScroll(page);

  // A field change from the phone.
  await job.getByTestId('button-day-change').click();
  await page.getByTestId('input-co-description').fill(`Extra speaker in the bar ${info.project.name}`);
  await page.getByTestId('button-save-change').click();
  await expect(page.getByText(/Added to change order|Already on the change order/).first()).toBeVisible();
});

test('Job settings: every client message is off by default; project managers see them read-only', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await page.goto('/job-settings');
  await expect(page.getByTestId('text-page-title')).toHaveText('Job settings');
  for (const k of ['accounts_wifi_email', 'confirm_24h', 'morning_eta', 'review_request', 'checkin_2mo']) {
    await expect(page.getByTestId(`switch-comm-${k}`)).toHaveAttribute('data-state', 'unchecked');
    await expect(page.getByTestId(`switch-comm-${k}`)).toBeDisabled();
  }
  await expect(page.getByTestId('button-save-comms')).toHaveCount(0);
  await expect(page.getByTestId('input-sundries-template')).toBeVisible();
  await noSideScroll(page);
});
