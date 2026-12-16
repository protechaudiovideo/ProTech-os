// Shared read-only connection with placeholder tokens. Test access is intercepted before it reaches Google.
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { PASSWORD } from './users';

const BEN = 'ben@protech.example';
const VITAL = 'vital@group.calendar.google.com';
const FAMILY = 'family@group.calendar.google.com';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

async function sql(text: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: E2E_DB });
  await c.connect();
  try {
    return await c.query(text, params);
  } finally {
    await c.end();
  }
}

async function seedConnection() {
  const calendars = [
    { id: BEN, summary: 'ProTech - Audio & Video', primary: true, accessRole: 'owner' },
    { id: VITAL, summary: 'Vital Jobs', primary: false, accessRole: 'writer' },
    { id: FAMILY, summary: 'Family', primary: false, accessRole: 'reader' },
  ];
  await sql(
    `insert into core.google_calendar_connection (id, google_email, sealed_tokens, scopes, calendar_ids, default_calendar_id, calendars, connected_by_id, last_sync_at, last_error, last_error_at)
     values ('default', $1, 'e2e-placeholder-not-a-token', $2, $3, $4, $5::jsonb, (select id from core.users where email = 'admin@e2e.test'), now(), $6, now())`,
    [BEN, 'https://www.googleapis.com/auth/calendar.readonly', [BEN, VITAL], BEN, JSON.stringify(calendars), 'Google Calendar answered 503'],
  );
}

test.beforeEach(async () => {
  await sql('delete from core.google_calendar_connection');
  await sql("delete from core.integration_settings where key = 'google_calendar'");
});
test.afterAll(async () => {
  await sql('delete from core.google_calendar_connection');
});

test('not connected: the card offers Connect Google Calendar and explains what it needs', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/integrations');
  const card = page.getByTestId('card-integration-google_calendar');
  await expect(card.getByTestId('text-status-google_calendar')).toHaveText('Not connected — press Connect Google Calendar below');
  await expect(card.getByTestId('text-calendar-connection')).toContainText('Not connected');
  await expect(card.getByTestId('button-calendar-connect')).toBeVisible();
  await expect(card.getByTestId('button-calendar-connect')).toHaveText('Connect Google Calendar');
  // The e2e server has no Google sign-in client, so the button waits for it and says why.
  await expect(card.getByTestId('button-calendar-connect')).toBeDisabled();
  await expect(card.getByTestId('text-calendar-missing')).toContainText('GOOGLE_CLIENT_ID');
  await expect(card.getByTestId('switch-google_calendar')).toHaveCount(0);
  await expect(card).toContainText('None are selected automatically.');
  await expect(card.getByTestId('button-calendar-disconnect')).toHaveCount(0);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('connected (seeded fake): shows the account, last read and error, the calendar picker and Disconnect', async ({ page }) => {
  await seedConnection();
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/integrations?section=google_calendar&calendar=connected');
  await expect(page).toHaveURL(/integrations\?section=google_calendar$/);
  await expect(page.locator('[data-testid^="card-integration-"]').first()).toHaveAttribute('data-testid', 'card-integration-google_calendar');
  await expect(page.getByText('Google Calendar connected').first()).toBeVisible();
  const card = page.getByTestId('card-integration-google_calendar');
  await expect(card).toContainText('Read only');
  await expect(card.getByTestId('switch-google_calendar')).toHaveCount(0);
  await expect(card.getByTestId('text-status-google_calendar')).toContainText(`Connected as ${BEN}`);
  await expect(card.getByTestId('text-calendar-connection')).toContainText(`Connected as ${BEN} by Ada Admin`);
  await expect(card.getByTestId('text-calendar-last-read')).toContainText('Last read');
  await expect(card.getByTestId('text-calendar-last-error')).toContainText('Google Calendar answered 503');
  await expect(card.getByTestId('button-calendar-connect')).toHaveCount(0);

  // The picker has no booking destination or write setting.
  await expect(card.getByTestId(`row-calendar-${BEN}`)).toContainText('ProTech - Audio & Video');
  await expect(card.getByTestId(`checkbox-calendar-${BEN}`)).toHaveAttribute('data-state', 'checked');
  await expect(card.getByTestId(`checkbox-calendar-${VITAL}`)).toHaveAttribute('data-state', 'checked');
  await expect(card.getByTestId(`checkbox-calendar-${FAMILY}`)).toHaveAttribute('data-state', 'unchecked');
  await expect(card.getByText('Make default')).toHaveCount(0);
  const check = card.getByTestId('button-calendar-check');
  await card.getByTestId(`checkbox-calendar-${BEN}`).click();
  await expect(check).toBeDisabled();
  await card.getByTestId(`checkbox-calendar-${VITAL}`).click();
  await expect(card.getByTestId('button-calendar-save')).toBeDisabled();
  await card.getByTestId(`checkbox-calendar-${VITAL}`).click();
  await card.getByTestId('button-calendar-save').click();
  await expect(page.getByText('Calendars saved').first()).toBeVisible();
  const row = (await sql("select calendar_ids from core.google_calendar_connection where id = 'default'")).rows[0];
  expect(row.calendar_ids).toEqual([VITAL]);

  await page.route('**/api/admin/integrations/google-calendar/check', route =>
    route.fulfill({ json: { ok: true, calendarsChecked: 1 } }));
  await check.click();
  await expect(card.getByTestId('text-calendar-check-result')).toContainText('Read access verified for 1 calendar.');

  // Disconnect asks first; cancelling keeps the connection.
  await card.getByTestId('button-calendar-disconnect').click();
  await expect(card.getByTestId('button-calendar-disconnect-confirm')).toBeVisible();
  await card.getByTestId('button-calendar-disconnect-cancel').click();
  await expect(card.getByTestId('button-calendar-disconnect')).toBeVisible();
  expect((await sql('select count(*)::int as n from core.google_calendar_connection')).rows[0]).toEqual({ n: 1 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
