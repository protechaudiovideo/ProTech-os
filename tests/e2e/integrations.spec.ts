// Admin → Integrations in the browser (docs/features/integrations.md INTG-001..INTG-005): every connection shows
// "Off — add <KEY> in settings" until its keys are set; Slack (a placeholder token on the e2e server) can be
// switched on, its channel saved and a test message held (OUTBOUND_ENABLED is off, nothing reaches Slack); the
// calendar rule check works without Google; non-admins cannot open the page.
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { PASSWORD } from './users';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

test.beforeEach(async () => {
  const c = new pg.Client({ connectionString: E2E_DB });
  await c.connect();
  try {
    await c.query('delete from core.integration_settings');
    await c.query("delete from core.integration_events where integration = 'slack'");
  } finally {
    await c.end();
  }
});

test('admin sees each connection, switches Slack on and holds a test message', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/integrations');
  await expect(page.getByTestId('text-page-title')).toHaveText('Integrations');
  await expect(page.getByTestId('text-status-justcall')).toHaveText('Off — add JUSTCALL_WEBHOOK_SECRET in settings to turn on');
  await expect(page.getByTestId('text-status-fireflies')).toContainText('FIREFLIES_WEBHOOK_SECRET and FIREFLIES_API_KEY');
  await expect(page.getByTestId('text-status-google_calendar')).toHaveText('Not connected — press Connect Google Calendar below');
  const slack = page.getByTestId('card-integration-slack');
  await expect(slack.getByTestId('text-status-slack')).toHaveText('Off — switch it on to start');
  await expect(slack.getByTestId('text-last-event-slack')).toContainText('Nothing yet');

  await page.getByTestId('switch-slack').click();
  await expect(slack.getByTestId('badge-status')).toHaveText('Connected');
  await expect(slack.getByTestId('text-held-slack')).toBeVisible();
  await page.getByTestId('input-slack-order_shipped').fill('#orders');
  await page.getByTestId('button-save-slack').click();
  await expect(page.getByText('Channels saved').first()).toBeVisible();
  await page.getByTestId('button-test-slack').click();
  await expect(page.getByText('Held: sending (OUTBOUND_ENABLED) is off, so nothing was sent.').first()).toBeVisible();
  await expect(slack.getByTestId('text-last-event-slack')).toContainText('Order shipped → #orders (held');

  // The page fits a phone: no sideways scrolling.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('the calendar rule check works without Google', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/integrations');
  const card = page.getByTestId('card-integration-google_calendar');
  await card.getByText('Check an event against the rules').click();
  await card.getByLabel('Title').fill('Install - Ari Shahdadi');
  await card.getByLabel('Description (type, name, phone)').fill('Project\nAri Shahdadi\n(610) 555-0142');
  await card.getByLabel('Address').fill('43 Blue Stone Dr');
  await page.getByTestId('input-cal-start').fill('2026-12-18T08:00');
  await page.getByTestId('input-cal-end').fill('2026-12-18T18:00');
  await page.getByTestId('button-cal-check').click();
  const result = page.getByTestId('text-cal-result');
  await expect(result).toContainText('No conflicts in ProTech OS.');
  await expect(result).toContainText('Projects are booked Monday to Thursday');
  await expect(result).toContainText('full address with street, city, state and ZIP');
  await expect(result).toContainText('Google Calendar is not connected');
});

test('non-admins cannot open Integrations', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await page.goto('/admin/integrations');
  await expect(page.getByTestId('text-not-found')).toBeVisible();
  expect((await page.request.get('/api/admin/integrations')).status()).toBe(403);
});
