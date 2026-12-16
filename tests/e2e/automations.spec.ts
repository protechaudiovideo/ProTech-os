// Admin → Automations in the browser (docs/features/automations.md, AUT-001..AUT-005): every rule with its switch,
// timing from the business rules and recent activity; an admin switches a rule and sees it in the activity; a project
// manager reads the page without switches. Runs on desktop and phone against the same database, so each step works
// from whatever state the other run left (it reads the switch first and always puts it back on).
import { expect, test, type Page } from '@playwright/test';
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

test('an admin switches a rule and sees it in the activity; a project manager only reads', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/automations');
  await expect(page.getByTestId('text-page-title')).toHaveText('Automations');
  const list = page.getByTestId('list-automations');
  await expect(list).toBeVisible();
  for (const key of ['proposal_accepted', 'order_approved_grokbot', 'courier_check', 'recheck', 'missing_tomorrow', 'labor_hours']) {
    await expect(page.getByTestId(`card-automation-${key}`)).toBeVisible();
  }
  // The GrokBot push leaves ProTech OS and starts off; timing comes from the business rules.
  const grok = page.getByTestId('card-automation-order_approved_grokbot');
  await expect(grok).toContainText('Leaves ProTech OS');
  await expect(grok).toContainText('purchasing_order_claim');
  await expect(page.getByTestId('text-timing-recheck')).toHaveText(/\d+ days? before the first install day/);
  await expect(page.getByTestId('card-automation-courier_check')).toContainText('Business rules → Order timing');
  await noSideScroll(page);

  // Switch "Labor hours warning": make sure it is on, turn it off, then on again; each change shows in its activity.
  const card = page.getByTestId('card-automation-labor_hours');
  const sw = page.getByTestId('switch-automation-labor_hours');
  if ((await sw.getAttribute('aria-checked')) !== 'true') {
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', 'true');
  }
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByTestId('text-switch-labor_hours')).toHaveText('Off');
  await expect(card.getByTestId('activity-item-labor_hours').first()).toContainText('Turned off by Ada Admin.');
  await expect(card.getByTestId('activity-item-labor_hours').first()).toContainText('Switch changed');
  await page.reload();
  await expect(page.getByTestId('switch-automation-labor_hours')).toHaveAttribute('aria-checked', 'false');
  await page.getByTestId('switch-automation-labor_hours').click();
  await expect(page.getByTestId('switch-automation-labor_hours')).toHaveAttribute('aria-checked', 'true');
  await expect(card.getByTestId('activity-item-labor_hours').first()).toContainText('Turned on by Ada Admin.');
  await expect(card).toContainText('switched by Ada Admin');
  await logout(page);

  // Mike reads the same page from his sidebar; the switches are disabled and the server refuses a change.
  await login(page, 'pm@e2e.test');
  await page.goto('/admin/automations');
  await expect(page.getByTestId('text-page-title')).toHaveText('Automations');
  await expect(page.getByTestId('text-read-only')).toBeVisible();
  await expect(page.getByTestId('switch-automation-labor_hours')).toBeDisabled();
  await expect(page.getByTestId('input-days-courier_check')).toHaveCount(0);
  const refused = await page.request.put('/api/automations/labor_hours', { headers: { Origin: new URL(page.url()).origin }, data: { enabled: false } });
  expect(refused.status()).toBe(403);
  await noSideScroll(page);
  await logout(page);

  // A technician cannot open it.
  await login(page, 'tech@e2e.test');
  expect((await page.request.get('/api/automations')).status()).toBe(403);
});
