// Parking tickets in the browser (docs/features/parking-tickets.md, PKT-xxx): a technician starts from Today, takes a
// photo of a ticket (a generated JPEG through the camera input), sees what was read (a fixed fake reader stands in
// for Claude: PARKING_TICKETS_FAKE_READER), corrects the plate it was unsure of, and the ticket waits for Ben; Ben
// approves it in the inbox in one tap; the list shows it ready to pay. Runs on desktop and phone (same database,
// one after the other; each run's photo has its own colour, so its own ticket number).
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { PASSWORD } from './users';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

async function logout(page: Page) {
  await page.request.post('/api/auth/logout', { headers: { Origin: new URL(page.url()).origin } });
  await page.context().clearCookies();
}

async function noSideScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

/** A phone-camera-sized photo of "a ticket": a pale card with a dark band, a different colour per run. */
const ticketJpeg = (seed: number) => sharp({ create: { width: 2400, height: 3200, channels: 3, background: { r: 240, g: 236 - seed, b: 220 } } })
  .composite([{ input: { create: { width: 1800, height: 300, channels: 3, background: { r: 30, g: 30, b: 30 } } }, top: 400, left: 300 }])
  .jpeg({ quality: 88 }).toBuffer();

test('a technician photographs a ticket, corrects what Claude was unsure of, and Ben approves it in the inbox', async ({ page }, info) => {
  test.setTimeout(120_000);
  const seed = (info.project.name === 'phone' ? 40 : 10) + (Date.now() % 7);

  // Ben keeps a short vehicle list.
  await login(page, 'admin@e2e.test');
  const origin = new URL(page.url()).origin;
  expect((await page.request.put('/api/parking-tickets/settings', { headers: { Origin: origin }, data: { vehicles: ['Van 1', 'Van 2'] } })).ok()).toBe(true);
  await logout(page);

  // Terry starts from Today.
  await login(page, 'tech@e2e.test');
  await page.goto('/');
  const card = page.getByTestId('card-today-parking-tickets');
  await expect(card).toBeVisible();
  await card.getByTestId('button-today-action-parking-tickets').click();
  await expect(page).toHaveURL(/\/parking-tickets\/new$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Parking ticket');

  const camera = page.getByTestId('input-ticket-camera');
  await expect(camera).toHaveAttribute('capture', 'environment');
  await camera.setInputFiles({ name: 'IMG_2001.jpg', mimeType: 'image/jpeg', buffer: await ticketJpeg(seed) });
  await expect(page.getByTestId('ticket-previews').locator('img')).toHaveCount(1);
  await page.getByTestId('select-ticket-vehicle').selectOption('Van 2');
  if (info.project.name === 'phone') await noSideScroll(page);
  await page.getByTestId('button-save-ticket').click();

  // The ticket page: read by the (fake) reader; the plate is flagged.
  await expect(page).toHaveURL(/\/parking-tickets\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const id = page.url().split('/').pop()!;
  await expect(page.getByTestId('input-ticket-citationNumber')).toHaveValue(/^E2E[0-9A-F]{8}$/, { timeout: 30_000 });
  const number = await page.getByTestId('input-ticket-citationNumber').inputValue();
  await expect(page.getByTestId('input-ticket-fineCents')).toHaveValue('51.00');
  await expect(page.getByTestId('input-ticket-agency')).toHaveValue('Philadelphia Parking Authority');
  await expect(page.getByTestId('flag-plate')).toHaveText('Check this');
  await expect(page.getByTestId('review-reasons')).toContainText('Check: Plate');
  await expect(page.getByTestId(`status-ticket-${id}`)).toHaveText('Needs review');

  // The plate on the ticket ends in 7, not 1: Terry corrects it, and the ticket goes to Ben.
  await page.getByTestId('input-ticket-plate').fill('zkt4477');
  await expect(page.getByTestId('input-ticket-plate')).toHaveValue('ZKT4477');
  await page.getByTestId('button-save-fields').click();
  await expect(page.getByTestId(`status-ticket-${id}`)).toHaveText('Waiting for Ben');
  await expect(page.getByTestId('flag-plate')).toHaveText('Typed in');
  await expect(page.getByTestId('ticket-history')).toContainText('Changed Plate to ZKT4477');
  if (info.project.name === 'phone') await noSideScroll(page);

  // Terry's list shows only his own tickets.
  await page.goto('/parking-tickets');
  await expect(page.getByTestId(`row-ticket-${id}`)).toContainText('Waiting for Ben');
  await expect(page.getByTestId('parking-totals')).toHaveCount(0);
  await logout(page);

  // Ben approves in the inbox in one tap.
  await login(page, 'admin@e2e.test');
  await page.goto('/inbox');
  const item = page.locator('[data-testid^="inbox-item-"]', { hasText: `Pay ticket #${number} $51.00 (plate ZKT4477 PA, due 2026-12-24)?` });
  await expect(item).toBeVisible();
  await expect(item.locator('[data-testid^="button-dispute-"]')).toBeVisible();
  await item.locator('[data-testid^="button-approve-"]').click();
  await expect(item).toHaveCount(0);

  // The list shows where each ticket stands; Ben sees the totals.
  await page.goto('/parking-tickets');
  await page.locator('summary').filter({ hasText: /^Reports$/ }).click();
  await expect(page.getByTestId('parking-totals')).toBeVisible();
  const status = page.getByLabel('Ticket status', { exact: true });
  if (await status.isVisible()) await status.selectOption('ready_to_pay');
  else await page.getByTestId('filter-parking-ready_to_pay').click();
  const row = page.getByTestId(`row-ticket-${id}`);
  await expect(row).toContainText('Ready to pay');
  await expect(row).toContainText('$51.00');
  await expect(row).toContainText('Terry Tech');
  await row.click();
  await expect(page.getByTestId('card-ticket-stands')).toContainText('Approved: $51.00 by Ada Admin');
  if (info.project.name === 'phone') await noSideScroll(page);
});
