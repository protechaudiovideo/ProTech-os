import { expect, test, type Browser, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

// Each device gets its own contract. The shared Theater fixture may already have a rolling draft.
async function fieldJob() {
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  try {
    const { rows } = await db.query<{ id: string; customer_id: string }>(`
      with client as (
        insert into core.customers (display_name, email)
        values ('Patio audio', 'patio@example.test') returning id
      )
      insert into core.projects (customer_id, name, dtools_stage, price_cents)
      select id, 'Patio speakers', 'Install', 2549999 from client returning id, customer_id
    `);
    return rows[0];
  } finally {
    await db.end();
  }
}

async function copyLink(page: Page, seq: number) {
  await page.getByTestId(`button-send-client-change-order-${seq}`).click();
  await page.getByTestId('button-copy-portal-link').click();
  const link = await page.getByTestId('text-portal-link').innerText();
  await page.keyboard.press('Escape');
  return new URL(new URL(link).pathname, page.url()).href;
}

async function classify(page: Page) {
  await page.locator('#field-requested-by').fill('Taylor Reed');
  await page.getByRole('dialog').getByRole('radio', { name: 'No', exact: true }).click();
}

async function approve(browser: Browser, page: Page, seq: number) {
  const owner = await browser.newPage({ viewport: page.viewportSize() });
  try {
    await login(owner, 'admin@e2e.test');
    await owner.goto(page.url());
    const button = owner.getByTestId(`button-approve-change-order-${seq}`);
    await button.click();
    await expect(button).toBeHidden();
  } finally {
    await owner.close();
  }
  await page.reload();
}

async function fits(page: Page) {
  const excess = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(excess).toBeLessThanOrEqual(1);
}

test('technicians can record a change but cannot quote a field price', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  await page.goto(`/projects/${(await fieldJob()).id}?tab=change-orders`);
  await expect(page.getByTestId('button-add-change')).toBeVisible();
  await expect(page.getByTestId('button-field-change')).toHaveCount(0);
});

test('an office draft records three technicians and bills two', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await page.goto(`/projects/${(await fieldJob()).id}?tab=change-orders`);
  await page.getByTestId('button-add-change').click();
  await page.getByTestId('select-co-kind').selectOption('labor');
  await page.getByTestId('input-co-description').fill('Install the patio speakers');
  await page.getByTestId('input-co-hours').fill('2');
  await expect(page.getByTestId('button-save-change')).toBeDisabled();
  await page.getByTestId('input-co-techs').fill('3');
  await page.getByTestId('button-save-change').click();
  await expect(page.getByTestId('total-change-order-1')).toHaveText('$500.00');
  await page.reload();
  await expect(page.getByTestId('card-change-order-1')).toContainText('3 techs · 2 billed');
  await fits(page);
});

test('a PM quotes a catalog item and rounded labor, then the client signs the fixed price', async ({ page, browser, isMobile }) => {
  test.setTimeout(90_000);
  await login(page, 'pm@e2e.test');
  await page.goto(`/projects/${(await fieldJob()).id}?tab=change-orders`);
  await page.getByTestId('button-field-change').click();
  const dialog = page.getByRole('dialog');
  await classify(page);
  await dialog.locator('#field-description').fill('Install amplifier for the patio speakers');
  await dialog.locator('#field-catalog').fill('Sonos Amp');
  await dialog.getByRole('button', { name: /Sonos Amp/ }).click();
  await expect(dialog.getByText(/\$699\.00 each/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Next' }).click();
  await expect(dialog.getByRole('link', { name: /crew availability/i })).toHaveAttribute('href', '/my-day');
  await dialog.locator('#field-minutes').fill('105');
  await expect(dialog.getByRole('button', { name: 'Review price' })).toBeDisabled();
  await dialog.locator('#field-schedule').fill('During today’s visit');
  const count = dialog.locator('#field-techs');
  const review = dialog.getByRole('button', { name: 'Review price' });
  await expect(count).toHaveValue('');
  await expect(review).toBeDisabled();
  await expect(dialog.getByText(/^Labor ·/)).toHaveCount(0);
  await dialog.locator('#field-minutes').fill('0');
  await expect(count).toBeDisabled();
  await expect(review).toBeEnabled();
  await dialog.getByRole('checkbox', { name: /Separate trip/ }).click();
  await dialog.locator('#field-schedule').fill('Friday');
  await expect(review).toBeDisabled();
  await dialog.getByRole('checkbox', { name: /Separate trip/ }).click();
  await dialog.locator('#field-schedule').fill('During today’s visit');
  await dialog.locator('#field-minutes').fill('105');
  await count.fill('21');
  await expect(review).toBeDisabled();
  await count.fill('1');
  await expect(dialog).toContainText('$949.00');
  for (const technicians of ['2', '3']) {
    await count.fill(technicians);
    await expect(dialog).toContainText('$1,199.00');
  }
  await dialog.getByRole('button', { name: 'Review price' }).click();
  await expect(dialog).toContainText('$1,199.00');
  await fits(page);
  await dialog.getByRole('button', { name: 'Create change order' }).click();
  await expect(page.getByTestId('total-change-order-1')).toContainText('$1,199.00');
  await expect(page.getByTestId('button-extend-change-order-1')).toHaveCount(0);

  // Copy only. A separate, unauthenticated browser signs without sending mail or paying.
  const link = await copyLink(page, 1);
  const client = await browser.newPage({ viewport: page.viewportSize(), isMobile, hasTouch: isMobile });
  try {
    if (isMobile) await client.setViewportSize({ width: 320, height: 700 });
    await client.goto(link);
    await expect(client.getByTestId('text-co-total')).toContainText('$1,199.00');
    const scope = client.getByTestId('card-co-lines');
    await expect(scope).toContainText('Install amplifier for the patio speakers');
    await expect(scope).toContainText('During today’s visit');
    await expect(scope).toContainText('Sonos Amp');
    await expect(client.getByTestId('card-co-contract')).toHaveCount(0);
    await expect(scope).not.toContainText(/\$699|\$250|\$125|105 min|2 hours/i);
    await fits(client);
    await client.getByTestId('input-signer-name').fill('Taylor Reed');
    await client.getByTestId('button-add-signature').click();
    await client.getByTestId('tab-type').click();
    await client.getByTestId('button-apply-signature').click();
    await client.getByTestId('checkbox-consent').click();
    const accept = client.getByTestId('button-sign-accept');
    await expect(accept).toBeVisible();
    expect(await accept.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await accept.click();
    await expect(client.getByTestId('card-co-accepted')).toBeVisible({ timeout: 30_000 });
  } finally {
    await client.close();
  }
  await page.reload();
  await expect(page.getByTestId('client-status-change-order-1')).toContainText('Accepted by Taylor Reed');
  await page.getByTestId('button-extend-change-order-1').click();
  await expect(dialog).toContainText('Pause work');
  await classify(page);
  await dialog.locator('#field-description').fill('Replace damaged speaker wire');
  await dialog.getByRole('button', { name: 'Next' }).click();
  await dialog.getByRole('checkbox', { name: /Separate trip/ }).click();
  await dialog.locator('#field-techs').fill('1');
  await dialog.locator('#field-schedule').fill('Return Friday');
  await dialog.locator('#field-discount').fill('25');
  await expect(dialog.getByRole('button', { name: 'Review price' })).toBeDisabled();
  await dialog.locator('#field-reason').fill('Office courtesy discount');
  await dialog.getByRole('button', { name: 'Review price' }).click();
  await expect(dialog).not.toContainText('Office courtesy discount');
  await expect(dialog.getByTestId('field-fixed-price')).toHaveText('$100.00');
  await dialog.getByRole('button', { name: 'Ask Ben to review' }).click();
  await expect(page.getByTestId('status-change-order-2')).toHaveText('Ready for Ben');
  await expect(page.getByTestId('button-send-client-change-order-2')).toHaveCount(0);
  await approve(browser, page, 2);
  await expect(page.getByTestId('total-change-order-2')).toContainText('$100.00');
  const extraLink = await copyLink(page, 2);
  const reviewer = await browser.newPage({ viewport: page.viewportSize(), isMobile, hasTouch: isMobile });
  try {
    await reviewer.goto(extraLink);
    await expect(reviewer.getByTestId('text-co-total')).toContainText('$100.00');
    await expect(reviewer.locator('body')).not.toContainText('Office courtesy discount');
    await reviewer.getByTestId('button-decline-co').click();
    await reviewer.getByTestId('input-decline-reason').fill('Leave the original wiring');
    await reviewer.getByTestId('button-confirm-decline').click();
    await expect(reviewer.getByTestId('card-co-declined')).toBeVisible();
  } finally {
    await reviewer.close();
  }
  await page.reload();
  await expect(page.getByTestId('client-row-change-order-2')).toContainText('Leave this work on hold');
  await expect(page.getByTestId('button-send-client-change-order-2')).toHaveCount(0);
  await expect(page.getByTestId('button-extend-change-order-2')).toHaveCount(0);
  await page.getByRole('button', { name: 'Revise field change' }).click();
  await expect(dialog.locator('#field-description')).toHaveValue('Replace damaged speaker wire');
  await dialog.locator('#field-description').fill('Repair the damaged section near the speaker');
  await dialog.getByRole('button', { name: 'Next' }).click();
  await expect(dialog.locator('#field-techs')).toHaveValue('');
  await expect(dialog.getByRole('button', { name: 'Review price' })).toBeDisabled();
  await dialog.locator('#field-techs').fill('2');
  await dialog.getByRole('button', { name: 'Review price' }).click();
  await dialog.getByRole('button', { name: 'Ask Ben to review' }).click();
  await expect(page.getByTestId('status-change-order-3')).toHaveText('Ready for Ben');
  await expect(page.getByTestId('card-change-order-2')).toContainText('A newer revision is on this job');
  await expect(page.getByTestId('button-send-client-change-order-3')).toHaveCount(0);
  await expect(page.getByTestId('client-status-change-order-1')).toContainText('Accepted by Taylor Reed');
  await expect(page.getByTestId('total-change-order-1')).toContainText('$1,199.00');
});

test('a courtesy needs a decision, stays private and cannot be sent or billed', async ({ page, browser }) => {
  await login(page, 'pm@e2e.test');
  const job = await fieldJob();
  await page.goto(`/projects/${job.id}?tab=change-orders`);
  await page.getByTestId('button-field-change').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: /Courtesy/ }).click();
  await classify(page);
  await dialog.locator('#field-description').fill('Rebooted the router');
  await dialog.getByRole('button', { name: 'Next' }).click();
  await dialog.locator('#field-techs').fill('1');
  await dialog.locator('#field-reason').fill('We offered this small favor.');
  await dialog.getByRole('button', { name: 'Review price' }).click();
  await dialog.getByRole('button', { name: 'Ask Ben to review' }).click();
  await expect(page.getByTestId('status-change-order-1')).toHaveText('Ready for Ben');
  await approve(browser, page, 1);
  await expect(page.getByTestId('status-change-order-1')).toHaveText('No charge recorded');
  await expect(page.getByTestId('button-send-client-change-order-1')).toHaveCount(0);
  const notes = await page.request.get(`/api/crm/customers/${job.customer_id}/timeline?kind=note`);
  expect((await notes.json()).items).toEqual([expect.objectContaining({ body: 'Rebooted the router', projectId: job.id })]);
});

test('converting a disputed office issue keeps one active quote and preserves the owner decision', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  const job = await fieldJob();
  const response = await page.request.post(`/api/lifecycle/jobs/${job.id}/change-orders/items`, {
    headers: { Origin: new URL(page.url()).origin },
    data: { kind:'scope',description:'Extra cable on the patio',review:{ requestedBy:'Taylor Reed',ourMistake:false,exception:'dispute' } },
  });
  expect(response.status()).toBe(201);
  await page.goto(`/projects/${job.id}?tab=change-orders`);
  await page.getByRole('button', { name:'Quote on site' }).click();
  await expect(page.locator('#field-exception')).toHaveValue('dispute');
  await page.locator('#field-exception').selectOption('standard');
  await page.locator('#field-description').fill('Install additional cable on the patio');
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button',{ name:'Next' }).click();
  await dialog.locator('#field-techs').fill('1');
  await dialog.locator('#field-schedule').fill('During this visit');
  await dialog.getByRole('button',{ name:'Review price' }).click();
  await dialog.getByRole('button',{ name:'Ask Ben to review' }).click();
  await expect(page.getByTestId('status-change-order-2')).toHaveText('Ready for Ben');
  await expect(page.getByTestId(/^card-change-order-/)).toHaveCount(1);
  await expect(page.getByTestId('card-change-order-2')).toContainText('Disputed scope');
  await expect(page.getByTestId('button-send-client-change-order-2')).toHaveCount(0);
});
