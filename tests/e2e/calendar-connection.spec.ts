// Admin → Integrations → Google Calendar in the browser (D-44; docs/features/integrations.md INTG-045..INTG-049):
// not connected → "Connect Google Calendar"; with a seeded fake connection → "Connected as …", the last read and last
// error, the calendar picker with its default, and Disconnect (asked to confirm; cancelled here, so Google is never
// called). The seeded tokens are a placeholder, never read: the card shows only what ProTech OS stored.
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
    [BEN, 'https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/calendar.events', [BEN, VITAL], BEN, JSON.stringify(calendars), 'Google Calendar answered 503'],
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
  await card.getByText('If Google says the app isn’t verified').click();
  await expect(card.getByTestId('details-calendar-help')).toContainText('Internal');
  await expect(card.getByTestId('button-calendar-disconnect')).toHaveCount(0);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('connected (seeded fake): shows the account, last read and error, the calendar picker and Disconnect', async ({ page }) => {
  await seedConnection();
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/integrations?calendar=connected');
  await expect(page.getByText('Google Calendar connected').first()).toBeVisible();
  const card = page.getByTestId('card-integration-google_calendar');
  await expect(card.getByTestId('badge-status')).toHaveText('Connected');
  await expect(card.getByTestId('text-status-google_calendar')).toContainText(`Connected as ${BEN}`);
  await expect(card.getByTestId('text-calendar-connection')).toContainText(`Connected as ${BEN} by Ada Admin`);
  await expect(card.getByTestId('text-calendar-last-read')).toContainText('Last read');
  await expect(card.getByTestId('text-calendar-last-error')).toContainText('Google Calendar answered 503');
  await expect(card.getByTestId('button-calendar-connect')).toHaveCount(0);

  // The picker: what is ticked, and the default.
  await expect(card.getByTestId(`row-calendar-${BEN}`)).toContainText('ProTech - Audio & Video');
  await expect(card.getByTestId(`checkbox-calendar-${BEN}`)).toHaveAttribute('data-state', 'checked');
  await expect(card.getByTestId(`checkbox-calendar-${VITAL}`)).toHaveAttribute('data-state', 'checked');
  await expect(card.getByTestId(`checkbox-calendar-${FAMILY}`)).toHaveAttribute('data-state', 'unchecked');
  await expect(card.getByTestId(`badge-calendar-default-${BEN}`)).toHaveText('Default');

  // Tick Family, make Vital the default, save (stored in ProTech OS; Google is not called).
  await card.getByTestId(`checkbox-calendar-${FAMILY}`).click();
  await card.getByTestId(`button-calendar-default-${VITAL}`).click();
  await card.getByTestId('button-calendar-save').click();
  await expect(page.getByText('Calendars saved').first()).toBeVisible();
  const row = (await sql("select calendar_ids, default_calendar_id from core.google_calendar_connection where id = 'default'")).rows[0];
  expect(row).toEqual({ calendar_ids: [BEN, VITAL, FAMILY], default_calendar_id: VITAL });
  await expect(card.getByTestId(`badge-calendar-default-${VITAL}`)).toHaveText('Default');

  // Disconnect asks first; cancelling keeps the connection.
  await card.getByTestId('button-calendar-disconnect').click();
  await expect(card.getByTestId('button-calendar-disconnect-confirm')).toBeVisible();
  await card.getByTestId('button-calendar-disconnect-cancel').click();
  await expect(card.getByTestId('button-calendar-disconnect')).toBeVisible();
  expect((await sql('select count(*)::int as n from core.google_calendar_connection')).rows[0]).toEqual({ n: 1 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
