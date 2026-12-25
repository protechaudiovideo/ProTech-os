// Consultations (wave 4B; docs/features/consultations.md), desktop and phone: the Consultations tab lists recordings,
// a drafted one shows the transcript by speaker, open questions and the draft, and opens the proposal with the
// "Drafted from a consultation" banner; a draft waiting for its customer becomes a proposal when the customer is
// picked (no Claude call: the draft is already saved); a pasted transcript without a Claude key says plainly what is
// missing; the Plaud card makes its webhook address once. The e2e server has no Claude or Deepgram key.
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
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

async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: E2E_DB });
  await c.connect();
  try {
    return (await c.query(text, params)).rows as T[];
  } finally {
    await c.end();
  }
}

const SEGMENTS = [
  { speaker: 'Speaker 1', start: 0, end: 4, text: 'What would you like in the family room?' },
  { speaker: 'Speaker 2', start: 4, end: 11, text: 'A Sonos soundbar under the TV, and better Wi-Fi upstairs.' },
];
const plan = (title: string) => ({
  title, summary: 'Soundbar in the family room and Wi-Fi upstairs.', scope: 'Room: Family room. Soundbar under the TV.', assumptions: ['The TV stays'],
  rooms: ['Family room', 'Upstairs hall'],
  lines: [
    { key: 'L1', source: 'catalog', productId: '00000000-0000-4000-8000-000000000001', name: 'Sonos Arc Ultra Soundbar', manufacturer: 'Sonos', model: 'Arc Ultra', sku: 'ARCULTUS1', category: 'Audio', quantity: 1, room: 'Family room', system: 'Audio', note: 'Under the TV', priceCents: 99900, costCents: 70000, msrpCents: 99900, laborHoursPerUnit: 1.5, taxable: true, imageUrl: '' },
    { key: 'L2', source: 'catalog', productId: '00000000-0000-4000-8000-000000000002', name: 'UniFi U7 Pro Access Point', manufacturer: 'Ubiquiti', model: 'U7-Pro', sku: 'U7-Pro', category: 'Networking', quantity: 2, room: 'Upstairs hall', system: 'Network', note: '', priceCents: 21000, costCents: 15000, msrpCents: 18900, laborHoursPerUnit: 1, taxable: true, imageUrl: '' },
  ],
  labor: [{ key: 'W3', description: 'Sonos and network programming', hours: 2, room: '', note: '' }],
  openQuestions: ['Confirm two access points upstairs.'], finished: true, runId: '11111111-1111-4111-8111-111111111111', materializedQuoteId: null, stoppedReason: null,
});

// The drafts these tests make post "Draft proposal ready" to the shared inbox, which the Today page and the
// Mission Control TV also show. Other files count those, so the items made here are removed afterwards.
test.afterAll(async () => {
  await sql(`delete from core.inbox_items where dedupe_key like 'consultation:%'`);
});

test('consultations: list, transcript and draft, the proposal banner, picking the customer, a pasted transcript', async ({ page }, info) => {
  test.setTimeout(240_000);
  const run = `${info.project.name}-${Date.now().toString(36)}`;
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await login(page, 'pm@e2e.test');

  // A drafted consultation whose proposal exists (made the way the drafter makes it: a proposal for the customer).
  const customerName = `Lopez Home ${run}`;
  const made = await call(page, 'POST', '/api/crm/customers', { displayName: customerName });
  expect(made.status).toBe(201);
  const customerId = made.body.id as string;
  const proposal = await call(page, 'POST', '/api/proposals/os/proposals', { customerId, name: `Lopez family room ${run}` });
  expect(proposal.status).toBe(201);
  const [ready] = await sql<{ id: string }>(
    `insert into proposals.consultations (source, external_id, title, recorded_at, duration_seconds, segments, transcript, status, customer_id, customer_source, draft, quote_id, opportunity_id, open_questions)
     values ('zapier', $1, $2, now() - interval '1 hour', 1860, $3, null, 'draft_ready', $4, 'matched', $5, $6, $7, $8) returning id`,
    [`plaud:${run}-a`, `Lopez consultation ${run}`, JSON.stringify(SEGMENTS), customerId, JSON.stringify({ ...plan(`Lopez family room ${run}`), materializedQuoteId: proposal.body.quoteId }), proposal.body.quoteId, proposal.body.opportunityId, JSON.stringify(['Confirm two access points upstairs.'])],
  );
  // A draft waiting for its customer.
  const [waiting] = await sql<{ id: string }>(
    `insert into proposals.consultations (source, title, segments, status, status_reason, draft, open_questions)
     values ('upload', $1, $2, 'needs_person', 'Draft ready. Pick the customer to make it a proposal.', $3, $4) returning id`,
    [`Walkthrough ${run}`, JSON.stringify(SEGMENTS), JSON.stringify(plan(`Walkthrough ${run}`)), JSON.stringify(['Confirm two access points upstairs.'])],
  );

  await test.step('the Consultations tab lists them', async () => {
    await page.goto('/proposals/consultations');
    await expect(page.getByTestId('page-consultations')).toBeVisible();
    await expect(page.getByTestId('consultation-automation')).toContainText('Last recording');
    const row = page.getByTestId(`row-consultation-${ready!.id}`);
    await expect(row).toContainText(`Lopez consultation ${run}`);
    await expect(row).toContainText(customerName);
    await expect(row).toContainText('Draft ready');
    await expect(page.getByTestId(`row-consultation-${waiting!.id}`)).toContainText('Needs you');
    await noSidewaysScroll(page);
  });

  await test.step('the detail shows the transcript by speaker, open questions and the draft; the proposal has the banner', async () => {
    await page.getByRole('link', { name: `Lopez consultation ${run}` }).click();
    await expect(page.getByTestId('page-consultation')).toBeVisible();
    await expect(page.getByTestId('list-transcript')).toContainText('Speaker 2');
    await expect(page.getByTestId('list-transcript')).toContainText('A Sonos soundbar under the TV');
    await expect(page.getByTestId('card-open-questions')).toContainText('Confirm two access points upstairs.');
    await expect(page.getByTestId('card-draft')).toContainText('UniFi U7 Pro Access Point');
    await expect(page.getByTestId('text-customer')).toHaveText(customerName);
    await noSidewaysScroll(page);
    await page.getByTestId('link-open-draft').click();
    await expect(page).toHaveURL(new RegExp(`/proposals/quotes/${proposal.body.quoteId}`));
    await expect(page.getByTestId('proposal-section-picker')).toHaveAccessibleName(/Quoting/);
    await expect(page.getByTestId('banner-consultation')).toHaveCount(0);
    await page.getByTestId('proposal-section-picker').click();
    await page.getByRole('menuitemradio', { name: 'Engineering' }).click();
    await page.getByTestId('banner-consultation').locator('summary').click();
    await expect(page.getByTestId('banner-consultation')).toContainText('Confirm two access points upstairs.');
  });

  await test.step('picking the customer turns the waiting draft into a proposal', async () => {
    await page.goto(`/proposals/consultations/${waiting!.id}`);
    await expect(page.getByTestId('card-customer')).toContainText('Pick who this consultation was with');
    await page.getByTestId('input-cns-customer-search').fill(customerName);
    await page.getByTestId(`option-cns-customer-${customerId}`).click();
    await expect(page.getByTestId('text-customer')).toHaveText(customerName);
    await expect(page.getByTestId('link-open-draft')).toBeVisible();
    const [row] = await sql<{ status: string; quote_id: string | null }>('select status, quote_id from proposals.consultations where id = $1', [waiting!.id]);
    expect(row).toMatchObject({ status: 'draft_ready' });
    expect(row!.quote_id).toBeTruthy();
    const quote = await call(page, 'GET', '/api/proposals/workspace');
    const q = quote.body.quotes.find((x: { id: string }) => x.id === row!.quote_id);
    expect(q.title).toBe(`Walkthrough ${run}`);
  });

  await test.step('a pasted transcript stays as notes without prompting for credentials', async () => {
    await page.goto('/proposals/consultations?new=1');
    await page.getByTestId('input-consultation-title').fill(`Pasted ${run}`);
    await page.getByTestId('input-consultation-transcript').fill('Speaker 1: We would like two in-ceiling speakers in the kitchen and a Sonos Amp.\nSpeaker 2: Sounds good.');
    await page.getByTestId('button-add-consultation').click();
    await expect(page.getByTestId('page-consultation')).toBeVisible();
    await expect(page.getByText('Saved as notes.')).toBeVisible();
    await expect(page.getByTestId('button-redraft')).toHaveCount(0);
    await expect(page.getByTestId('list-transcript')).toContainText('in-ceiling speakers');
    await noSidewaysScroll(page);
    // Browser fixture only. The server independently decides which transcripts can be drafted.
    const id = new URL(page.url()).pathname.split('/').pop();
    await page.route('**/api/proposals/os/consultations/' + id, async route => {
      const response = await route.fetch();
      const item = await response.json();
      await route.fulfill({ response, json: { ...item, ready: { ...item.ready, openai: true } } });
    });
    await page.reload();
    await page.getByTestId('button-redraft').click();
    await expect(page.getByRole('dialog')).toContainText('OpenAI');
    await expect(page.getByTestId('input-redraft-notes')).toBeVisible();
    const details = 'Confirm the cable route. '.repeat(200) + 'The electrician is pulling the kitchen wire.';
    await page.getByTestId('input-redraft-notes').fill(details);
    await expect(page.getByTestId('input-redraft-notes')).toHaveValue(details);
    await noSidewaysScroll(page);
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  });

  expect(errors).toEqual([]);
});

test('technicians see no consultations; the Plaud card makes its webhook address once', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  expect((await call(page, 'GET', '/api/proposals/os/consultations')).status).toBe(403);
  await page.goto('/logout').catch(() => undefined);
  await page.context().clearCookies();

  await sql("delete from core.integration_settings where key = 'plaud'");
  await sql("delete from proposals.consultation_secrets");
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/integrations?section=plaud');
  const card = page.getByTestId('card-integration-plaud');
  await expect(card.getByTestId('text-status-plaud')).toHaveText('Off — make the webhook address below to turn on');
  await card.getByTestId('button-plaud-secret').click();
  const url = await card.getByTestId('text-plaud-webhook-url').innerText();
  expect(url).toMatch(/\/api\/webhooks\/plaud\/[A-Za-z0-9_-]{40,}$/);
  await expect(card.getByTestId('text-status-plaud')).toHaveText('Off — switch it on to start');
  await page.getByTestId('switch-plaud').click();
  await expect(card.getByTestId('badge-status')).toHaveText('Connected');
  await expect(card).toContainText('[Client] keeps it as notes');
  await expect(card.getByTestId('text-plaud-key-claude')).toHaveCount(0);
  await expect(card.getByTestId('input-plaud-key-deepgram')).toBeVisible();
  await expect(card.getByTestId('input-plaud-key-openai')).toHaveAttribute('type', 'password');
  const sample = card.getByTestId('button-plaud-test-draft');
  await expect(sample).toBeDisabled();
  // Show an already configured card without saving a key or calling an AI provider.
  await page.route('**/api/admin/integrations', async route => {
    const response = await route.fetch();
    const body = await response.json();
    body.items.find((item: { key: string }) => item.key === 'plaud').plaud.openai = { source: 'pasted', hint: 'demo' };
    await route.fulfill({ response, json: body });
  });
  let calls = 0;
  await page.route('**/api/admin/integrations/plaud/test-draft', async route => {
    expect(route.request().method()).toBe('POST');
    calls++;
    await route.fulfill({ json: { ok: true, model: 'GPT-6.3 Astra', lines: 3, questions: 1, passed: true } });
  });
  // Shown once: after a reload only the last characters are named.
  await page.reload();
  await expect(sample).toBeEnabled();
  expect(calls).toBe(0);
  await sample.click();
  await expect(card.getByTestId('result-plaud-test-draft')).toContainText('Sample passed · GPT-6.3 Astra · 3 line items · 1 question');
  expect(calls).toBe(1);
  await expect(card.getByTestId('text-plaud-webhook-url')).toHaveCount(0);
  await expect(card.getByTestId('section-plaud-webhook')).toContainText(`ends in …${url.slice(-4)}`);
  await noSidewaysScroll(page);
});
