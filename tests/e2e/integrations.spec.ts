// Admin → Integrations in the browser (docs/features/integrations.md INTG-001..INTG-005): every connection shows
// "Off — add <KEY> in settings" until its keys are set; Slack (a placeholder token on the e2e server) can be
// switched on, its channel saved and a test message held (OUTBOUND_ENABLED is off, nothing reaches Slack); the
// calendar rule check works without Google; non-admins cannot open the page.
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test.beforeEach(async () => {
  const c = new pg.Client({ connectionString: E2E_DB });
  await c.connect();
  try {
    await c.query('delete from core.integration_settings');
    await c.query("delete from proposals.consultation_secrets where key in ('justcall_webhook_secret','fireflies_api_key','fireflies_webhook_secret')");
    await c.query("delete from core.integration_events where integration = 'slack'");
  } finally {
    await c.end();
  }
});

test('admin sees each connection, switches Slack on and holds a test message', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/integrations');
  await expect(page.getByTestId('text-page-title')).toHaveText('Integrations');
  const directory = page.getByTestId('integration-directory');
  await expect(directory).toBeVisible();
  await expect(page.getByTestId('switch-slack')).toBeHidden();
  await expect(directory.getByTestId('service-justcall')).toContainText('Setup needed');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await page.getByTestId('service-justcall').click();
  await expect(page.getByTestId('text-status-justcall')).toHaveText('Off — add JUSTCALL_WEBHOOK_SECRET in settings to turn on');
  await page.getByText('All integrations', { exact: true }).click();
  await page.getByTestId('service-fireflies').click();
  await expect(page.getByTestId('text-status-fireflies')).toContainText('FIREFLIES_WEBHOOK_SECRET and FIREFLIES_API_KEY');
  await page.goBack();
  await page.getByTestId('service-slack').click();
  const slack = page.getByTestId('card-integration-slack');
  await expect(slack.getByTestId('text-status-slack')).toHaveText('Off — switch it on to start');
  await expect(slack.getByTestId('text-last-event-slack')).toContainText('Nothing yet');

  await page.getByTestId('switch-slack').click();
  await expect(slack.getByTestId('badge-status')).toHaveText('Connected');
  await expect(slack.getByTestId('text-held-slack')).toBeVisible();
  await page.getByTestId('input-slack-order_shipped').fill('#orders');
  await page.getByText('All integrations', { exact: true }).click();
  await page.getByTestId('service-slack').click();
  await expect(page.getByTestId('input-slack-order_shipped')).toHaveValue('#orders');
  await page.getByTestId('button-save-slack').click();
  await expect(page.getByText('Channels saved').first()).toBeVisible();
  await page.getByTestId('button-test-slack').click();
  await expect(page.getByText('Held: sending (OUTBOUND_ENABLED) is off, so nothing was sent.').first()).toBeVisible();
  await expect(slack.getByTestId('text-last-event-slack')).toContainText('Order shipped → #orders (delivery held)');

  // The page fits a phone: no sideways scrolling.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('the calendar rule check works without Google', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/integrations');
  await page.getByTestId('service-google_calendar').click();
  await expect(page.getByTestId('text-status-google_calendar')).toHaveText('Not connected — press Connect Google Calendar below');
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

test('admin can save signing credentials without revealing them on reload', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/integrations');
  await page.getByTestId('service-justcall').click();
  await page.getByRole('button', { name: 'Create JustCall address' }).click();
  await expect(page.getByTestId('justcall-address')).toContainText('/api/webhooks/justcall/');
  await page.getByRole('button', { name: 'Hide address' }).click();
  await page.getByText('All integrations', { exact: true }).click();
  await page.getByTestId('service-fireflies').click();
  const card = page.getByTestId('card-integration-fireflies');
  for (const label of ['Fireflies API key', 'Signing secret']) {
    await card.getByLabel(label, { exact: true }).fill('isolated-credential-for-tests-only');
    const saved = page.waitForResponse(r => r.url().includes('/fireflies/keys/') && r.request().method() === 'PUT');
    await card.getByRole('button', { name: 'Save ' + label }).click();
    expect((await saved).ok()).toBeTruthy();
    await expect(card.getByText(label + ' · Configured')).toBeVisible();
  }
  await page.reload();
  await expect(card.getByText('Signing secret · Configured')).toBeVisible();
  await expect(page.getByTestId('justcall-address')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Create JustCall address' })).toHaveCount(0);
  expect(await page.content()).not.toContain('isolated-credential-for-tests-only');
});
