// Client portal (docs/features/client-portal.md), desktop and phone: Send to client (held while sending is off),
// the client's proposal page with options that change the total, accept and sign inline with ProTech Sign, the
// deposit (invoicing is not built in this branch, so the page falls back to the deposit instructions), the job's
// portal page, and a change order accepted and signed, or declined with a reason. Nothing is emailed or paid.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { addDays, formatDateOnly } from '../../shared/proposals/dates';
import { login } from './login';

async function call(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(async ([m, p, b]) => {
    const r = await fetch(p as string, { method: m as string, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  }, [method, path, body] as const);
}

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

/** A client's own browser: no ProTech OS login, same device type as the test project. */
async function clientPage(browser: Browser, page: Page) {
  const ctx = await browser.newContext({ viewport: page.viewportSize() ?? undefined, isMobile: (page.viewportSize()?.width ?? 1000) < 600, hasTouch: (page.viewportSize()?.width ?? 1000) < 600 });
  return ctx.newPage();
}

async function signHere(client: Page, name: string, what: RegExp) {
  await client.getByTestId('input-signer-name').fill(name);
  await client.getByTestId('button-add-signature').click();
  await client.getByTestId('tab-type').click();
  await client.getByTestId('button-apply-signature').click();
  await expect(client.getByTestId('button-change-signature')).toBeVisible();
  await client.getByTestId('checkbox-consent').click();
  const button = client.getByTestId('button-sign-accept');
  await expect(button).toHaveText(what);
  await button.click();
}

const line = (o: Record<string, unknown>) => ({ quantity: 1, costCents: 0, laborHours: 0, ...o });

async function newProposal(page: Page, run: string) {
  const customerName = `Kim Home ${run}`;
  const made = await call(page, 'POST', '/api/crm/customers', { displayName: customerName, email: `kim-${run}@example.test`, property: { address1: '5 Pine Rd', city: 'Media', state: 'PA', postalCode: '19063' } });
  expect(made.status).toBe(201);
  const customerId = made.body.id ?? made.body.customer?.id;
  const p = await call(page, 'POST', '/api/proposals/os/proposals', { customerId, name: `Kim family room ${run}`, crew: 'with_alman', paymentTermsKey: 'standard' });
  expect(p.status).toBe(201);
  const quoteId = p.body.quoteId as string;
  const ws = (await call(page, 'GET', '/api/proposals/workspace')).body;
  const lines = [
    line({ id: 'ln_tv', name: '77 inch OLED TV', manufacturer: 'LG', model: 'OLED77', priceCents: 300_000, costCents: 220_000, laborHours: 2, location: 'Family room', system: 'Video', description: 'Wall mounted above the fireplace.' }),
    line({ id: 'ln_arc', name: 'Sonos Arc soundbar', manufacturer: 'Sonos', model: 'ARC', priceCents: 99_900, laborHours: 1, location: 'Family room', system: 'Audio', optional: true, selected: false, description: 'Dolby Atmos sound for movies.' }),
    line({ id: 'ln_urc', name: 'URC remote', priceCents: 50_000, location: 'Family room', system: 'Control', optional: true, selected: true, optionGroup: 'Remote' }),
    line({ id: 'ln_c4', name: 'Control4 remote', priceCents: 80_000, location: 'Family room', system: 'Control', optional: true, selected: false, optionGroup: 'Remote' }),
  ];
  expect((await call(page, 'POST', '/api/proposals/workspace', { command: { type: 'quote.save', quoteId, patch: { lines } }, revision: ws.revision })).status).toBe(200);
  expect((await call(page, 'POST', `/api/proposals/os/quotes/${quoteId}/apply-rules`, {})).status).toBe(200);
  return { quoteId, customerName };
}

test('the original client link follows a re-shared expiry-only change and counts one open', async ({ page, browser }, info) => {
  await login(page, 'admin@e2e.test');
  const { quoteId } = await newProposal(page, `date-${info.project.name}-${Date.now().toString(36)}`);
  const copy = async () => {
    const { status, body } = await call(page, 'POST', `/api/client-portal/proposals/${quoteId}/link`, {});
    expect(status).toBe(200);
    expect(body.sends).toEqual([]);
    return new URL(body.url).pathname;
  };
  const original = await copy();
  const current = await call(page, 'GET', '/api/public' + original);
  const expiresOn = addDays(current.body.document.proposal.expiresOn, 10);
  for (const command of [{ type: 'quote.transition', quoteId, to: 'open' }, { type: 'quote.save', quoteId, patch: { expiresOn } }]) {
    const { revision } = (await call(page, 'GET', '/api/proposals/workspace')).body;
    expect((await call(page, 'POST', '/api/proposals/workspace', { command, revision })).status).toBe(200);
  }
  const updated = await copy();
  expect(updated).not.toBe(original);
  const client = await clientPage(browser, page);
  try {
    const views: string[] = [];
    client.on('request', req => {
      const { pathname } = new URL(req.url());
      if (pathname.endsWith('/view')) views.push(pathname);
    });
    await client.goto(new URL(original, page.url()).href);
    const validity = client.locator(`time[datetime="${expiresOn}"]`).first();
    await expect(validity).toBeVisible();
    await expect(validity).toHaveText(formatDateOnly(expiresOn));
    await expect(validity.locator('..')).toContainText('Valid through');
    await expect(client.getByTestId('button-open-latest')).toHaveCount(0);
    await expect(client.getByTestId('card-accept')).toBeVisible();
    expect(new URL(client.url()).pathname).toEqual(original);
    await expect.poll(() => views).toEqual(['/api/public' + updated + '/view']);
    await noSidewaysScroll(client);
  } finally {
    await client.context().close();
  }
});

test('download is opt-in and a bookmarked offer requires fresh consent after sharing changes', async ({ page, browser }, info) => {
  await login(page, 'admin@e2e.test');
  const { quoteId } = await newProposal(page, `copy-${info.project.name}-${Date.now().toString(36)}`);
  const publish = async () => {
    const result = await call(page, 'POST', `/api/client-portal/proposals/${quoteId}/link`, {});
    expect(result.body.sends).toEqual([]);
    return new URL(result.body.url).pathname;
  };
  const revise = async (allowPdfDownload: boolean) => {
    for (const command of [{ type: 'quote.transition', quoteId, to: 'open' }, {
      type: 'quote.save', quoteId,
      patch: { scope: allowPdfDownload ? 'Include the room controller.' : 'Install the display.', presentation: { allowPdfDownload } },
    }]) {
      const { revision } = (await call(page, 'GET', '/api/proposals/workspace')).body;
      expect((await call(page, 'POST', '/api/proposals/workspace', { command, revision })).status).toBe(200);
    }
    return publish();
  };
  const original = await publish();
  const client = await clientPage(browser, page);
  try {
    await client.goto(new URL(original, page.url()).href);
    await expect(client.getByTestId('button-review-sign')).toBeVisible();
    const download = client.getByRole('button', { name: 'Download PDF' });
    await expect(download).toHaveCount(0);
    const shared = await revise(true);
    await client.reload();
    await expect(client.getByText('Include the room controller.')).toBeVisible();
    await expect(client.getByText(/newer version|open the latest/i)).toHaveCount(0);
    await expect(download).toBeEnabled();
    const option = client.getByTestId('option-o1');
    await option.click();
    await expect(client.getByTestId('text-total-updated')).toBeVisible();
    const file = client.waitForEvent('download');
    const request = client.waitForRequest(r => r.url().endsWith('/pdf'));
    await download.click();
    const posted = await request;
    expect(new URL(posted.url()).pathname).toEqual('/api/public' + shared + '/pdf');
    expect(posted.postDataJSON().choices.options).toContain('o1');
    const pdf = await file;
    expect(pdf.suggestedFilename()).toMatch(/^Proposal-.*\.pdf$/);
    expect(await pdf.failure()).toBeNull();
    expect(new URL(client.url()).pathname).toBe(original);
    await client.getByTestId('button-review-sign').click();
    await client.getByTestId('input-signer-name').fill('Review only');
    await client.getByTestId('checkbox-consent').click();
    await revise(false);
    // Re-focus a still-open browser tab. Do not reuse a name, consent or a prior selection.
    await client.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {value:'hidden', configurable:true});
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    });
    await client.evaluate(() => {
      delete (document as { visibilityState?: string }).visibilityState;
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    });
    await expect(client.getByText('Install the display.')).toBeVisible();
    await expect(download).toHaveCount(0);
    await expect(client.getByTestId('input-signer-name')).not.toHaveValue('Review only');
    await expect(client.getByTestId('checkbox-consent')).not.toBeChecked();
    await expect(option).toHaveAttribute('aria-checked', 'false');
    await expect(client.getByTestId('button-sign-accept')).toBeDisabled();
    await noSidewaysScroll(client);
  } finally {
    await client.context().close();
  }
});

test('a designer keeps a private draft and preview while release stays with the owner', async ({ page }, info) => {
  await login(page, 'pm@e2e.test');
  const { quoteId } = await newProposal(page, `draft-${info.project.name}-${Date.now().toString(36)}`);
  await page.goto(`/proposals/quotes/${quoteId}?tab=protech`);
  await expect(page.getByTestId('owner-review-required')).toBeVisible();
  await expect(page.getByTestId('button-open-send-client')).toHaveCount(0);
  await expect(page.getByTestId('button-share-client')).toHaveCount(0);
  await page.goto(`/proposals/quotes/${quoteId}?tab=review`);
  await expect(page.getByRole('button', { name: 'Save a copy' })).toBeEnabled();
  await expect(page.getByRole('button', { name: /Mark as presented/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Present', exact: true }).first()).toBeEnabled();
  await noSidewaysScroll(page);
});

test('a recipient needs a confirmed outcome and deliberate approval before another send', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  const run = 'receipt-' + info.project.name + '-' + Date.now().toString(36);
  const { quoteId } = await newProposal(page, run);
  const path = '/api/client-portal/proposals/' + quoteId;
  const recipient = 'kim-' + run + '@example.test';
  const attemptId = 'ba1f6e2f-d120-458e-b061-418a6e3c3556';
  const requests: unknown[] = [];
  let checks = 0;
  // Provider histories are synthetic. The UI can verify a receipt but never
  // call a provider or submit a real send from this fixture.
  await page.route('**' + path, async route => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, reviews: [{
      id: attemptId, channel: 'email', recipient, status: checks < 2 ? 'uncertain' : 'sent',
      blocked: checks < 2, canCheck: checks < 2, createdAt: '2026-12-20T16:15:00Z',
    }] } });
  });
  await page.route('**' + path + '/check-delivery', async route => {
    expect(route.request().postDataJSON()).toEqual({ attemptId });
    checks++;
    await route.fulfill(checks === 1 ? { status: 409, json: { error: 'Still waiting for receipt' } } : { json: { status: 'sent' } });
  });
  await page.route('**' + path + '/send', async route => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: { sends: [] } });
  });
  await page.goto('/proposals/quotes/' + quoteId + '?tab=protech');
  await page.getByTestId('button-open-send-client').click();
  const send = page.getByTestId('button-send-client');
  await expect(send).toBeDisabled();
  await page.getByTestId('check-delivery').click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(send).toBeDisabled();
  await page.getByTestId('check-delivery').click();
  await expect(page.getByTestId('review-resend')).toBeVisible();
  await expect(send).toBeDisabled();
  expect(requests).toHaveLength(0);
  await page.getByTestId('review-resend').click();
  await noSidewaysScroll(page);
  await send.click();
  await expect(send).toBeHidden();
  expect(requests).toEqual([expect.objectContaining({ emails: [recipient], reviewed: [attemptId] })]);
});

test('a proposal: Send to client (held) → the client ticks options, accepts and signs → deposit → their portal', async ({ page, browser }, info) => {
  test.setTimeout(240_000);
  const run = `${info.project.name}-${Date.now().toString(36)}`;
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await login(page, 'admin@e2e.test');
  const { quoteId } = await newProposal(page, run);

  let link = '';
  await test.step('Send to client from the Pricing & client tab: held while sending is off', async () => {
    await page.goto(`/proposals/quotes/${quoteId}?tab=protech`);
    await expect(page.getByTestId('card-send-client')).toBeVisible();
    await page.getByTestId('button-open-send-client').click();
    await expect(page.getByTestId('text-held-warning')).toContainText('Client email is switched off');
    await expect(page.getByTestId('input-send-message')).toHaveValue(/\{firstName\}/);
    await page.getByTestId('button-send-client').click();
    await expect(page.getByTestId('client-send-status')).toContainText('No confirmed send');
    await expect(page.getByTestId('badge-held').first()).toBeVisible();
    link = await page.getByTestId('text-send-link').innerText();
    expect(link).toMatch(/\/portal\/[A-Za-z0-9_-]{43}\/proposals\/pub_/);
    await noSidewaysScroll(page);
  });

  const client = await clientPage(browser, page);
  const clientErrors: string[] = [];
  client.on('pageerror', (e) => clientErrors.push(e.message));
  await test.step('the client reads it and ticks options: the total follows', async () => {
    await client.goto(new URL(link).pathname);
    await expect(client.getByTestId('text-proposal-title')).toContainText('Kim family room');
    await expect(client.getByTestId('badge-proposal-state')).toHaveText('Ready for you');
    await expect(client.getByTestId('card-included')).toContainText('77 inch OLED TV');
    await expect(client.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    const before = await client.getByTestId('text-total').innerText();
    await client.getByRole('checkbox', { name: /Sonos Arc soundbar/ }).click();
    await client.getByRole('radio', { name: /Control4 remote/ }).click();
    await expect(client.getByTestId('text-total-updated')).toBeVisible();
    const after = await client.getByTestId('text-total').innerText();
    expect(Number(after.replace(/[^0-9.]/g, ''))).toBeGreaterThan(Number(before.replace(/[^0-9.]/g, '')) + 999 + 300);
    await expect(client.getByTestId('bar-accept')).toBeVisible();
    await noSidewaysScroll(client);
  });

  await test.step('accept and sign inline (typed signature, consent) → accepted, with the deposit', async () => {
    await client.getByTestId('button-review-sign').click();
    await signHere(client, 'Kim Lee', /Accept and sign the proposal/);
    await expect(client.getByTestId('card-accepted')).toBeVisible({ timeout: 30_000 });
    await expect(client.getByTestId('text-accepted')).toContainText('signed by Kim Lee');
    await expect(client.getByTestId('card-included')).toContainText('Sonos Arc soundbar');
    // Paying the deposit opens its invoice's pay page (payments.md): card or bank transfer, no login.
    await client.getByTestId('button-pay-deposit').click();
    await expect(client).toHaveURL(/\/pay\/[A-Za-z0-9_-]{40,60}/);
    await expect(client.getByTestId('text-invoice-number')).toHaveText(/^INV-\d+$/);
    await expect(client.getByTestId('button-pay-ach')).toBeVisible();
    await noSidewaysScroll(client);
    await client.goBack();
  });

  await test.step('the job’s portal page lists the accepted proposal and the signed document', async () => {
    await client.getByTestId('button-portal-back').click();
    await expect(client.getByTestId('card-portal-proposals')).toContainText('Accepted');
    await expect(client.getByTestId('card-portal-signed')).toContainText('Kim family room');
    // The deposit invoice issued at signing is listed with its Pay button.
    await expect(client.getByTestId('card-portal-invoices')).toContainText(/Deposit\s*INV-\d+/);
    await expect(client.getByTestId('card-portal-invoices').getByRole('button', { name: /^Pay / })).toBeVisible();
    await noSidewaysScroll(client);
  });

  await test.step('back in ProTech OS: opened, viewed and accepted', async () => {
    await page.reload();
    await expect(page.getByTestId('badge-opened')).toBeVisible();
    await expect(page.getByTestId('badge-accepted')).toContainText('Kim Lee');
  });
  expect(errors).toEqual([]);
  expect(clientErrors).toEqual([]);
  await client.context().close();
});

test('a change order: Ben copies the link, the client sees the new contract total, signs it; another is declined with a reason', async ({ page, browser }, info) => {
  test.setTimeout(240_000);
  const run = `${info.project.name}-co-${Date.now().toString(36)}`;
  await login(page, 'admin@e2e.test');
  const { quoteId } = await newProposal(page, run);
  const job = await call(page, 'POST', `/api/proposals/os/quotes/${quoteId}/job`, {});
  const jobId = job.body.coreProjectId as string;
  expect((await call(page, 'POST', `/api/lifecycle/jobs/${jobId}/change-orders/items`, { review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, kind: 'equipment', description: 'Second subwoofer', quantity: 1, unitPriceCents: 150_000 })).status).toBe(201);
  expect((await call(page, 'POST', `/api/lifecycle/jobs/${jobId}/change-orders/items`, { review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, kind: 'labor', description: 'Run wire to the sub', technicians: 2, hours: 1 })).status).toBe(201);

  let link = '';
  await test.step('“Approve and send to client” on the job (copy the link; nothing is emailed)', async () => {
    await page.goto(`/projects/${jobId}?tab=change-orders`);
    await page.getByTestId('button-send-client-change-order-1').click();
    await page.getByTestId('button-copy-portal-link').click();
    link = await page.getByTestId('text-portal-link').innerText();
    expect(link).toMatch(/\/portal\/[A-Za-z0-9_-]{43}\/change-orders\/[0-9a-f-]{36}$/);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('status-change-order-1')).toHaveText('Link ready');
    await noSidewaysScroll(page);
  });

  const client = await clientPage(browser, page);
  await test.step('the client sees what changes and the price difference, and signs', async () => {
    await client.goto(new URL(link).pathname);
    await expect(client.getByTestId('text-co-title')).toContainText('Change order 1');
    await expect(client.getByTestId('card-co-lines')).toContainText('Second subwoofer');
    await expect(client.getByTestId('text-co-total')).toContainText('$1,650.00');
    await expect(client.getByTestId('card-co-contract')).toContainText('This change order');
    await noSidewaysScroll(client);
    await signHere(client, 'Kim Lee', /Accept and sign the change order/);
    await expect(client.getByTestId('card-co-accepted')).toBeVisible({ timeout: 30_000 });
    await expect(client.getByTestId('button-pay-co')).toBeVisible();
    await client.getByTestId('button-pay-co').click();
    await expect(client).toHaveURL(/\/pay\/[A-Za-z0-9_-]{40,60}/);
    await expect(client.getByTestId('text-invoice-number')).toHaveText(/^INV-\d+$/);
    await client.goBack();
  });

  await test.step('change order 2 is declined with a reason; Ben sees it on the job', async () => {
    expect((await call(page, 'POST', `/api/lifecycle/jobs/${jobId}/change-orders/items`, { review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, kind: 'equipment', description: 'Outdoor speakers', quantity: 2, unitPriceCents: 40_000 })).status).toBe(201);
    await page.reload();
    await page.getByTestId('button-send-client-change-order-2').click();
    await page.getByTestId('button-copy-portal-link').click();
    const link2 = await page.getByTestId('text-portal-link').innerText();
    await page.keyboard.press('Escape');
    await client.goto(new URL(link2).pathname);
    await client.getByTestId('button-decline-co').click();
    await client.getByTestId('input-decline-reason').fill('Maybe next spring.');
    await client.getByTestId('button-confirm-decline').click();
    await expect(client.getByTestId('card-co-declined')).toContainText('Maybe next spring.');
    await client.getByTestId('button-portal-back').click();
    await expect(client.getByTestId('card-portal-change-orders')).toContainText('Declined');
    await expect(client.getByTestId('card-portal-change-orders')).toContainText('Accepted');
    await noSidewaysScroll(client);
    await page.reload();
    await expect(page.getByTestId('client-status-change-order-2')).toContainText('Declined');
    await expect(page.getByTestId('client-status-change-order-2')).toContainText('Maybe next spring.');
    await expect(page.getByTestId('client-status-change-order-1')).toContainText('Accepted by Kim Lee');
  });
  await client.context().close();
});

test('a proposal link stays inside the project frame while loading and when inactive', async ({ page }) => {
  const path = `/portal/${'B'.repeat(43)}/proposals/pub_unavailable`;
  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/public${path}`, async route => {
    await paused;
    await route.fulfill({ status: 404, json: { error: 'Inactive link' } });
  });
  const checkFrame = async () => {
    await expect(page.getByTestId('link-portal-home')).toBeVisible();
    await expect(page.locator('main')).toHaveCount(1);
    const bounds = await page.locator('main > :first-child').boundingBox();
    const header = await page.locator('[data-portal-header]').boundingBox();
    expect(bounds!.x).toBeGreaterThan(0);
    expect(bounds!.y).toBeGreaterThan(header!.y + header!.height);
    expect(bounds!.width + bounds!.x * 2).toBeCloseTo(page.viewportSize()!.width, 0);
    await noSidewaysScroll(page);
  };
  try {
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('main').getByRole('status')).toContainText('Loading');
    await checkFrame();
  } finally {
    release();
  }
  await expect(page.getByTestId('text-portal-invalid')).toContainText('not active');
  await checkFrame();
  await expect(page.getByTestId('bar-accept')).toHaveCount(0);
});

test('an unknown or replaced portal link says so; the settings card shows email held', async ({ page, browser }) => {
  const client = await clientPage(browser, page);
  await client.goto(`/portal/${'A'.repeat(43)}`);
  await expect(client.getByTestId('text-portal-invalid')).toContainText('not active');
  await noSidewaysScroll(client);
  await client.context().close();
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/integrations?section=client-portal');
  await expect(page.getByTestId('card-client-portal')).toBeVisible();
  await expect(page.getByTestId('badge-client-email-held')).toBeVisible();
  await expect(page.getByTestId('switch-client-email')).toHaveAttribute('aria-checked', 'false');
  await noSidewaysScroll(page);
});

// Run with SERVICE_ENROLLMENT_ENABLED=true APP_URL=https://os.example.test.
// Playwright's server strips real Stripe keys and uses the in-process gateway.
test('an annual service selection signs with the project, saves only the payer-authorized method and opens a private agreement', async ({ page, browser }, info) => {
  test.skip(process.env.SERVICE_ENROLLMENT_ENABLED !== 'true' || !process.env.APP_URL?.startsWith('https://'), 'Requires the service enrollment switch and HTTPS application URL.');
  test.setTimeout(120_000);
  await login(page, 'admin@e2e.test');
  const run = info.project.name + '-' + Date.now().toString(36);
  const { quoteId } = await newProposal(page, run);
  await page.goto('/proposals/quotes/' + quoteId + '?tab=terms');
  const terms = page.getByText('Approved cancellation terms and service commitments').first();
  await terms.focus();
  await terms.press('Enter');
  await terms.locator('..').locator('details summary').first().click();
  await expect(page.getByLabel('Approved cancellation policy').first()).toHaveValue('');
  const { body: { url } } = await call(page, 'POST', '/api/client-portal/proposals/' + quoteId + '/link', {});
  const client = await clientPage(browser, page);
  try {
    await client.goto(new URL(url).pathname);
    await client.getByRole('radio', { name: /Priority/ }).click();
    await expect(client.getByTestId('text-total-updated')).toBeVisible();
    await expect(client.getByTestId('card-accept')).toContainText('$1,825.20');
    await signHere(client, 'Kim Lee', /Accept and sign the proposal/);
    await expect(client.getByTestId('card-accepted')).toBeVisible({ timeout: 20_000 });
    await client.getByTestId('button-pay-deposit').click();
    const consent = client.getByRole('checkbox', { name: /I authorize ProTech/ });
    await expect(consent).not.toBeChecked();
    await consent.check();
    await client.getByLabel('Payer’s full name').fill('Alex Lee');
    await client.getByLabel('Payer’s email').fill('alex@example.test');
    await client.getByTestId('button-pay-card').click();
    await expect(client.getByTestId('fake-stripe')).toBeVisible();
    await client.getByTestId('button-submit-payment').click();
    await expect(client.getByTestId('text-receipt-title')).toContainText('Payment received');
    await expect(client.getByText(/This receipt covers the deposit only/)).toBeVisible();
    await noSidewaysScroll(client);
    const agreements = await call(page, 'GET', '/api/service/contracts?q=' + run);
    expect(agreements.body.contracts).toMatchObject([{ authorization: 'valid', cadence: 'annual', amount_cents: 182520 }]);
    const portal = await call(page, 'POST', '/api/service/contracts/' + agreements.body.contracts[0].id + '/link', { email: 'kim-' + run + '@example.test' });
    expect(portal.status).toBe(200);
    await client.goto(new URL(portal.body.url).pathname);
    await expect(client.getByRole('heading', { name: 'Priority' })).toBeVisible();
    await client.getByLabel(/Message ·/).fill('Our family room audio is cutting out.');
    await client.getByRole('button', { name: 'Submit request' }).click();
    await expect(client.getByText(/Request received as ticket/)).toBeVisible();
    await noSidewaysScroll(client);
  } finally {
    await client.context().close();
  }
});
