// Timeclock (the Replit "Timeclock Pro" app) in the browser, inside ProTech OS: clocking in with the browser's
// GPS, breaks and clock-out, the timesheet, a time-change request approved by an admin, Reports on the
// QuickBooks period, the reminder page, and role access. Runs on desktop and phone.
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';
import { openSection, revealSection } from './nav';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { getAnchoredPayrollPeriod } from '../../shared/timeclock/payroll-period';

// ProTech is in Pennsylvania: the browser runs on Eastern time like the team's phones.
test.use({ timezoneId: 'America/New_York', geolocation: { latitude: 40.0206, longitude: -75.3157 }, permissions: ['geolocation'] });
test.describe.configure({ mode: 'serial' });

/** The GPS → street lookup goes through ProTech OS to OpenStreetMap; tests answer it here (no outside calls). */
async function fakeStreetLookup(page: Page) {
  await page.route('**/api/timeclock/geocode/reverse**', (route) => route.fulfill({
    json: { address: { house_number: '12', road: 'Oak Street', town: 'Bryn Mawr', state: 'Pennsylvania', postcode: '19010' } },
  }));
}

async function api(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(`/api/timeclock${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, { method, path, body });
}

test('a technician clocks in on-site with GPS, takes a break and clocks out', async ({ page, isMobile }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await fakeStreetLookup(page);
  // Use the same project-creation permissions as the real field and office roles.
  const client = `E2E Client ${info.project.name}`;
  const project = { name: client, clientName: client, address: '4 Beach Ave, Ocean City, NJ' };
  await login(page, 'admin@e2e.test');
  const made = await api(page, 'POST', '/projects', project);
  expect(made.status).toBe(201);
  // A manual directory row alone cannot stand in for an accepted job at a known property.
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  try {
    await db.query(`with customer as (
      insert into core.customers (display_name) values ($1) returning id
    ), site as (
      insert into core.properties (customer_id, address1, city, state)
      select id, '4 Beach Ave', 'Ocean City', 'NJ' from customer returning id, customer_id
    )
    insert into core.projects (customer_id, property_id, name, dtools_stage)
      select customer_id, id, $1, 'Deposit Paid' from site`, [client]);
  } finally { await db.end(); }
  expect((await api(page, 'POST', '/projects/sync', {})).status).toBe(200);
  await page.context().clearCookies();
  await login(page, 'tech@e2e.test');
  await page.goto('/timeclock');
  await expect(page.getByTestId('page-timeclock')).toBeVisible();
  await api(page, 'POST', '/time-entries/clock-out', {}); // a clean start on each device project
  expect((await api(page, 'POST', '/projects', project)).status).toBe(403);
  expect((await api(page, 'GET', '/projects')).body).toContainEqual(expect.objectContaining({ id: made.body.id, selectable: true }));
  await page.reload();

  await expect(page.getByTestId('card-clock-in')).toBeVisible();
  // The browser's location prompt is allowed: the address appears under the location grid.
  await expect(page.getByTestId('card-clock-in').getByText('12 Oak Street, Bryn Mawr, PA 19010').first()).toBeVisible();
  await page.getByTestId("other-start").click();
  await page.getByTestId('button-location-on-site').click();
  await page.getByTestId(`button-project-${made.body.id}`).click();
  await page.getByTestId('button-clock-in').click();
  await expect(page.getByTestId('banner-clocked-in')).toBeVisible();
  await expect(page.getByTestId('banner-clocked-in')).toContainText('Clocked In');
  await expect(page.getByTestId('banner-clocked-in')).toContainText(client);

  const active = await api(page, 'GET', '/time-entries/active');
  expect(active.body).toMatchObject({ locationType: 'on-site', projectId: made.body.id, latitude: 40.0206, longitude: -75.3157, address: '12 Oak Street, Bryn Mawr, PA 19010' });

  await page.getByTestId('button-break-toggle').click();
  await expect(page.getByTestId('banner-clocked-in')).toContainText('On Break');
  await page.getByTestId('button-break-toggle').click();
  await expect(page.getByTestId('banner-clocked-in')).toContainText('Clocked In');
  await page.screenshot({ path: info.outputPath('timeclock-shift.png'), fullPage: true });
  await page.getByTestId('button-clock-out').click();
  // Both device projects can share a worker and date. A second shift keeps the first lunch answer.
  await page.getByTestId('no-lunch').check();
  await page.getByTestId('save-lunch').click();
  await expect(page.getByTestId('card-clock-in')).toBeVisible();

  // The timesheet week runs Sunday to Saturday (D-12) and lists today's entry.
  await openSection(page, 'nav-timesheets');
  await expect(page).toHaveURL(/\/timeclock\/timesheet$/);
  const timesheet = isMobile ? page.getByTestId('card-timesheet-mobile') : page.getByTestId('card-timesheet-desktop');
  await expect(timesheet.getByText('Sun').first()).toBeVisible();
  await expect(timesheet.getByText(client).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('a time-change request is approved by an admin; Reports use the QuickBooks period', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/timeclock');
  await expect(page.getByTestId('page-timeclock')).toBeVisible();
  const sent = await api(page, 'POST', '/clock-in-requests', {
    requestedClockInTime: new Date(Date.now() - 26 * 3600_000).toISOString(),
    requestedClockOutTime: new Date(Date.now() - 25 * 3600_000).toISOString(),
    locationType: 'warehouse', notes: 'Forgot to clock in',
  });
  expect(sent.status).toBe(201);
  await page.reload();
  await expect(page.getByTestId('banner-pending-request')).toBeVisible();

  await page.context().clearCookies();
  await login(page, 'admin@e2e.test');
  await page.goto('/timeclock/admin/requests');
  await expect(page.getByTestId(`card-request-${sent.body.id}`)).toBeVisible();
  await page.getByTestId(`button-approve-${sent.body.id}`).click();
  await expect(page.getByTestId(`card-request-${sent.body.id}`)).toHaveCount(0);

  // The admin is told about the request in ProTech OS notifications (D-16).
  await page.goto('/notifications');
  await expect(page.getByText('Terry Tech is requesting approval for a late clock-in').first()).toBeVisible();

  // Reports: the 14-day QuickBooks period, Sunday to Saturday (D-06), e.g. Sun 6 – Sat 19 Dec 2026.
  await page.goto('/timeclock/admin/reports');
  await page.getByTestId('report-all-workers').click();
  await expect(page.getByTestId('reports-page')).toBeVisible();
  const period = getAnchoredPayrollPeriod(new Date());
  const fmt = (d: Date) => d.toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' });
  const label = await page.getByTestId('button-date-picker').innerText();
  expect(label).toBe(`${fmt(period.start)} — ${fmt(period.end)}`);
  expect(label).toMatch(/^Sun, .* — Sat, /);
});

test('roles: the virtual assistant clocks their own time only; project managers get Reports but not payroll (D-34)', async ({ page }) => {
  await login(page, 'va@e2e.test'); // Timeclock edit → technician
  await page.goto('/timeclock');
  await expect(page.getByTestId('card-clock-in').or(page.getByTestId('card-clock-out'))).toBeVisible();
  await expect(await revealSection(page, 'nav-calendar')).toBeVisible();
  await expect(page.getByTestId('nav-reports')).toHaveCount(0);
  await page.goto('/timeclock/admin/paychecks');
  await expect(page).toHaveURL(/\/timeclock\/?$/);
  expect((await api(page, 'GET', '/admin/users')).status).toBe(403);

  // Project Managers (Timeclock edit, D-34): the app's project_manager role, Reports and everyone's time, no payroll.
  await page.context().clearCookies();
  await login(page, 'pm@e2e.test');
  await page.goto('/timeclock');
  await expect(await revealSection(page, 'nav-reports')).toBeVisible();
  expect((await api(page, 'GET', '/admin/time-entries')).status).toBe(200);
  for (const path of ['/admin/paychecks', '/admin/pay-runs', '/admin/pay-settings']) {
    expect((await api(page, 'GET', path)).status).toBe(403);
  }
  await page.goto('/timeclock/admin/reports');
  await page.getByTestId('report-all-workers').click();
  await expect(page.getByTestId('reports-page')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Review payroll in Paychecks' })).toHaveCount(0);
  await page.goto('/timeclock/admin/paychecks');
  await expect(page).toHaveURL(/\/timeclock\/?$/);

  await page.context().clearCookies();
  await login(page, 'admin@e2e.test'); // Timeclock manage → admin
  await page.goto('/timeclock/admin/users');
  await expect(page.getByText('Terry Tech').filter({ visible: true }).first()).toBeVisible();
  await page.goto('/timeclock/calendar');
  await expect(page).toHaveURL(/\/timeclock\/calendar$/);
});

test('a reminder opens the Timeclock reminder page; Snooze needs the button (D-16, A-TCK-18)', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/timeclock');
  const me = await api(page, 'GET', '/auth/me');
  // A forged link does nothing until a button is pressed, and then is refused.
  await page.goto(`/timeclock/reminder?kind=clock-in&userId=${me.body.id}&snooze=${'1'.repeat(13)}.forged&dayOff=${'1'.repeat(13)}.forged`);
  await expect(page.getByTestId('card-reminder-action')).toBeVisible();
  await page.getByTestId('button-reminder-snooze-clock-in').click();
  await expect(page.getByTestId('text-reminder-result')).toContainText('Invalid or expired link');
});

test('settings offer calendar digest filters and load admin MCP activity on demand', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  let auditReads = 0;
  await page.route('**/api/timeclock/admin/mcp/audits?limit=50', route => {
    auditReads++;
    return route.fulfill({ json: [{ id: 'first', action: 'timeclock_get_schedule', createdAt: new Date().toISOString() }] });
  });
  await page.goto('/timeclock/settings');
  await page.getByTestId('manage-timeclock-alerts').click();
  await expect(page.getByTestId('toggle-row-notifyClockEvents')).toBeVisible();
  await page.goto('/timeclock/settings');
  await expect(page.getByTestId('text-calendar-status')).toHaveText('Google Calendar is not connected. An admin connects it in Admin → Integrations.');
  await expect(page.getByTestId('link-calendar-admin')).toHaveAttribute('href', '/admin/integrations?section=google_calendar');
  await expect(page.getByTestId('button-connect-calendar')).toHaveCount(0);
  await expect(page.getByTestId('input-excluded-email')).toHaveCount(0);
  await expect(page.getByText(/Grokbot MCP Access|Bearer token|Admin → Bot tokens/)).toHaveCount(0);
  const activity = page.getByRole('button', { name: 'Recent MCP activity' });
  await expect(activity).toHaveAttribute('aria-expanded', 'false');
  expect(auditReads).toBe(0);
  await activity.click();
  await expect(page.getByTestId('mcp-audit-first')).toContainText('timeclock_get_schedule');
  expect(auditReads).toBe(1);
  await activity.click();
  await expect(page.getByTestId('mcp-activity')).toBeHidden();

  await page.route('**/api/timeclock/calendar/status', route => route.fulfill({ json: { connected: true } }));
  await page.reload();
  await expect(page.getByText(/stay on the calendar but skip the 7 AM weekday digest/)).toBeVisible();
  await page.getByTestId('input-excluded-email').fill('Guest@example.com');
  await page.getByTestId('button-add-excluded-email').click();
  const remove = page.getByRole('button', { name: 'Remove guest@example.com' });
  await expect(remove).toBeVisible();
  await remove.click();
  await expect(remove).toHaveCount(0);

  await page.context().clearCookies();
  await login(page, 'tech@e2e.test');
  await page.goto('/timeclock/settings');
  await expect(page.getByTestId('section-calendar-connected')).toBeVisible();
  await expect(activity).toHaveCount(0);
  await expect(page.getByTestId('input-excluded-email')).toHaveCount(0);
  expect(auditReads).toBe(1);
});

test('paychecks: admins review payroll from Reports and cannot use legacy writes or send money', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/timeclock/admin/reports');
  await page.getByTestId('report-all-workers').click();
  await page.getByRole('link', { name: 'Review payroll in Paychecks' }).click();
  await expect(page).toHaveURL(/\/timeclock\/admin\/paychecks$/);
  await expect(page.getByTestId('filter-pay-worker')).toContainText('Terry Tech');
  await page.getByTestId('tab-ledger').click();
  await expect(page.getByTestId('link-pay-settings')).toHaveAttribute('href', '/timeclock/settings?section=payroll');
  for (const [method, path] of [
    ['POST', '/admin/paychecks'], ['PATCH', '/admin/paychecks/none'], ['DELETE', '/admin/paychecks/none'],
    ['POST', '/admin/paychecks/none/recalculate'], ['POST', '/admin/overtime-review/approve'],
  ]) {
    expect((await api(page, method, path, {})).status, method + ' ' + path).toBe(409);
  }
  const send = await api(page, 'POST', '/admin/paychecks/none/send-wise');
  expect(send.status).toBe(501);
});

test('installable and cached like the app: manifest, home-screen icon, immutable built files (TCK-007, TCK-192)', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/timeclock');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/apple-touch-icon.png');
  const manifest = await (await page.request.get('/manifest.webmanifest')).json();
  expect(manifest.display).toBe('standalone');
  const script = await page.locator('script[type="module"][src^="/assets/"]').first().getAttribute('src');
  const asset = await page.request.get(script!);
  expect(asset.headers()['cache-control']).toBe('public, max-age=31536000, immutable');
  const html = await page.request.get('/timeclock');
  expect(html.headers()['cache-control']).toBe('no-cache');
});
