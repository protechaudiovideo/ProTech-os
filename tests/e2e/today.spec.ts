import { openSection } from './nav';
// Today, the approvals inbox, search and notification choices in the browser (docs/features/today-inbox.md, TOD-xxx).
// Runs on desktop and phone against the same database, so every step works on the second run too (dedupe keys and
// titles carry the project name).
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { login } from './login';
import { siteTest, confirmedMap } from './schedule-sites';
import { E2E_DB } from '../../playwright.config';

/** Other specs (automations, payments, the client portal) leave real open inbox items; this test's card counts its own. */
async function expireOtherInboxItems(keep: string) {
  const c = new pg.Client({ connectionString: E2E_DB });
  await c.connect();
  try { await c.query(`update core.inbox_items set status = 'expired' where status = 'open' and dedupe_key not like $1`, [`${keep}%`]); } finally { await c.end(); }
}

async function logout(page: Page) {
  await page.request.post('/api/auth/logout', { headers: { Origin: new URL(page.url()).origin } });
  await page.context().clearCookies();
}

async function noSideScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

/** A GrokBot token for the admin, made through Admin → Bot tokens' API. */
async function grokToken(page: Page) {
  const origin = new URL(page.url()).origin;
  const users = (await (await page.request.get('/api/admin/users')).json()) as { users?: Array<{ id: string; email: string }> } | Array<{ id: string; email: string }>;
  const list = Array.isArray(users) ? users : users.users ?? [];
  const admin = list.find((u) => u.email === 'admin@e2e.test')!;
  const res = await page.request.post('/api/admin/tokens', { headers: { Origin: origin }, data: { name: 'GrokBot e2e', userId: admin.id, scopes: ['missioncontrol:write'] } });
  expect(res.status()).toBe(201);
  return (await res.json()).token as string;
}

test('Ben answers a question and approves a purchase from the inbox in one tap; settled items never come back', async ({ page }, info) => {
  const tag = info.project.name;
  await login(page, 'admin@e2e.test');
  const token = await grokToken(page);
  const post = (data: Record<string, unknown>) => page.request.post('/api/inbox', { headers: { Authorization: `Bearer ${token}` }, data });
  const question = { type: 'decision', dedupeKey: `e2e:${tag}:install-day`, clientLabel: `Garcia ${tag}`, title: `Install on Friday? (${tag})`, body: 'The client asked to move the install.', options: ['Yes', 'Monday instead'], evidenceUrl: '/customers' };
  const q = await post(question);
  expect(q.status()).toBe(201);
  const qid = (await q.json()).item.id as string;
  const a = await post({ type: 'purchase_approval', dedupeKey: `e2e:${tag}:order`, clientLabel: `Garcia ${tag}`, title: `Approve the ADI order for the Garcia theater (${tag})` });
  const aid = (await a.json()).item.id as string;
  await expireOtherInboxItems(`e2e:${tag}:`);

  // Today: the decisions card lists both, approvals first.
  await page.goto('/');
  await expect(page.getByTestId('text-page-title')).toHaveText('Today');
  const card = page.getByTestId('card-today-inbox');
  await expect(card).toBeVisible();
  await expect(card.getByTestId(`today-item-inbox-${aid}`)).toContainText('Approval');
  await expect(page.getByTestId('grid-modules')).toBeVisible(); // "All apps" stays below
  await noSideScroll(page);
  await card.getByTestId(`today-item-inbox-${qid}`).click();
  await expect(page).toHaveURL(new RegExp(`/inbox\\?item=${qid}`));

  // Inbox: grouped by client, with the "why" link; one tap answers.
  const item = page.getByTestId(`inbox-item-${qid}`);
  await expect(item).toBeVisible();
  await expect(page.getByTestId(`text-inbox-group-Garcia ${tag}`)).toBeVisible();
  await expect(item.getByTestId(`link-inbox-why-${qid}`)).toHaveAttribute('href', '/customers');
  await item.getByTestId(`button-answer-${qid}-1`).click();
  await expect(page.getByTestId(`inbox-item-${qid}`)).toHaveCount(0);
  await page.getByTestId(`button-approve-${aid}`).click();
  await expect(page.getByTestId(`inbox-item-${aid}`)).toHaveCount(0);
  await noSideScroll(page);

  await openSection(page, 'tab-inbox-answered');
  await expect(page).toHaveURL(/\/inbox\/answered$/);
  await expect(page.getByTestId(`text-inbox-answer-${qid}`)).toContainText('Monday instead');
  await expect(page.getByTestId(`status-inbox-${aid}`)).toHaveText('Approved');

  // Grok asks again: the same item comes back settled, not as a new question.
  const again = await post(question);
  expect(again.status()).toBe(200);
  expect(await again.json()).toMatchObject({ created: false, item: { id: qid, status: 'answered' } });
});

// Earlier room visits put Theater beyond the six-row preview in both cards.
// One is for the manager alone so expanding the list also checks crew filtering.
async function planVisits(page: Page, ids: string[], date: string, managerId: string, crew: string[]) {
  for (const id of ids) {
    const url = '/api/lifecycle/jobs/' + id + '/visits';
    const { rooms: [room] } = await (await page.request.get(url)).json();
    const response = await page.request.post(url + '/plan', {
      headers: { Origin: new URL(page.url()).origin },
      data: {
        requestId: randomUUID(), roomKey: room.key, fingerprint: room.fingerprint,
        phase: 'initial', visitDate: date, crewUserIds: id === ids[0] ? [managerId] : crew,
        goal: 'Check the room', leaveWhen: 'Confirm the screen location',
        materials: [], noMaterialsReason: 'Walkthrough only',
      },
    });
    expect(response.status()).toBe(200);
  }
}

siteTest('a technician’s Today shows today’s job with directions and equipment, without prices or the inbox', async ({ page, sites }, info) => {
  if (info.project.name === 'phone') await page.setViewportSize({ width: 390, height: 844 });
  await login(page, 'pm@e2e.test');
  const jobId = sites.confirmed;
  const people = (await (await page.request.get('/api/lifecycle/people')).json()) as Array<{ id: string; name: string }>;
  const crew = people.filter((u) => ['Terry Tech', 'Pat Manager'].includes(u.name)).map((u) => u.id);
  const managerId = people.find(p => p.name === 'Pat Manager')!.id;
  const date = today();

  async function showTheater(id: 'jobs-today' | 'jobs-week') {
    const card = page.getByTestId('card-today-' + id);
    const theater = card.locator(`a[href="/projects/${jobId}"]`);
    await expect(card.getByRole('listitem')).toHaveCount(6);
    await expect(theater).toHaveCount(0);
    await card.getByRole('button', { name: /^Show \d+ more$/ }).click();
    await expect(theater).toContainText('Theater');
    return card;
  }

  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  let ids: string[] = [];
  try {
    const { rows } = await db.query<{ id: string }>(`
      insert into core.projects(name) select 'Annex ' || i from generate_series(1,7) i returning id`);
    ids = rows.map(r => r.id);
    await planVisits(page, ids, date, managerId, crew);
    for (const id of [jobId, sites.pending]) {
      const saved = await page.request.put(`/api/lifecycle/jobs/${id}/schedule`, {
        headers: { Origin: new URL(page.url()).origin }, data: { installStart: date, crewUserIds: crew },
      });
      expect(saved.ok()).toBe(true);
    }

    await page.goto('/');
    await expect(page.getByTestId('grid-today')).toHaveAttribute('data-role', 'project_manager');
    const manager = await showTheater('jobs-today');
    await expect(manager.getByTestId(`today-item-jobs-today-job-${ids[0]}`)).toBeVisible();
    await expect(manager.getByTestId(`today-item-jobs-today-map-${jobId}`).locator('a')).toHaveAttribute('href', confirmedMap);
    await expect(manager.getByTestId(`today-item-jobs-today-map-${sites.pending}`)).toHaveCount(0);
    const review = manager.getByTestId(`today-item-jobs-today-site-${sites.pending}`).locator('a');
    await expect(review).toHaveAttribute('href', `/projects/${sites.pending}?tab=documents`);
    const week = await showTheater('jobs-week');
    const weekly = week.getByTestId(`today-item-jobs-week-${sites.pending}${date}`);
    await expect(weekly).toContainText('Review installation site');
    await expect(weekly.locator('a')).toHaveAttribute('href', `/projects/${sites.pending}?tab=documents`);
    await expect(page.getByTestId('card-today-packages')).toBeVisible();
    await expect(page.getByTestId('card-today-low-stock')).toBeVisible();
    await expect(page.getByTestId('card-today-balances')).toHaveCount(0);
    await expect(page.getByTestId('card-today-inbox')).toHaveCount(0);
    await review.click();
    await expect(page.getByText('No intake confirmed for this property.')).toBeVisible();
    await logout(page);

    await login(page, 'tech@e2e.test');
    await expect(page.getByTestId('grid-today')).toHaveAttribute('data-role', 'technician');
    const card = await showTheater('jobs-today');
    await expect(card.getByTestId(`today-item-jobs-today-job-${ids[0]}`)).toHaveCount(0);
    await expect(card.getByTestId(`today-item-jobs-today-equipment-${ids[1]}`).locator('a')).toHaveAttribute('href', `/projects/${ids[1]}?tab=readiness`);
    await expect(card.getByTestId(`today-item-jobs-today-map-${jobId}`).locator('a')).toHaveAttribute('href', confirmedMap);
    await expect(card.getByTestId(`today-item-jobs-today-map-${sites.pending}`)).toHaveCount(0);
    await expect(card.getByTestId(`today-item-jobs-today-site-${sites.pending}`).locator('a'))
      .toHaveAttribute('href', `/projects/${sites.pending}?tab=readiness`);
    await expect(card.getByTestId(`today-item-jobs-today-equipment-${jobId}`).locator('a')).toHaveAttribute('href', `/projects/${jobId}?tab=equipment`);
    await expect(card.getByTestId('button-today-action-jobs-today')).toHaveAttribute('href', '/my-day');
    await expect(page.getByTestId('card-today-inbox')).toHaveCount(0);
    await expect(page.getByTestId('card-today-low-stock')).toHaveCount(0);
    await expect(page.getByTestId('grid-today').getByText(/\$\d/)).toHaveCount(0);
    await expect(page.getByTestId('nav-inbox')).toHaveCount(0);
    await noSideScroll(page);
  } finally {
    try { await db.query('delete from core.projects where id=any($1::uuid[])', [ids]); }
    finally { await db.end(); }
  }
});

test('search finds customers and jobs grouped by kind, and opens one with the keyboard', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'Keyboard navigation is a desktop feature; the phone uses taps (covered by the result links).');
  await login(page, 'admin@e2e.test');
  await page.mouse.move(0, 0);
  await page.getByTestId('input-search').fill('Smith');
  await expect(page.getByTestId('search-group-customer')).toContainText('Smith Residence');
  await expect(page.getByTestId('search-group-job')).toBeVisible();
  // Hovering a result makes it the active one; keep the pointer off the list so Enter opens the first result.
  await page.mouse.move(0, 0);
  await page.getByTestId('input-search').press('Enter');
  await expect(page).toHaveURL(/\/customers\/[0-9a-f-]{36}$/);

  // A technician never gets Sign documents (no Sign access), checked on the server.
  await logout(page);
  await login(page, 'tech@e2e.test');
  const res = await page.request.get('/api/search?q=Smith');
  const groups = ((await res.json()).groups as Array<{ type: string }>).map((g) => g.type);
  expect(groups).toContain('customer');
  expect(groups).not.toContain('document');
  expect(groups).not.toContain('proposal');
});

test('notification choices: a kind can be turned off and stays off', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await page.goto('/settings/notifications/inventory');
  const row = page.getByTestId('row-pref-event:inventory:low_stock');
  await expect(row).toBeVisible();
  const sw = page.getByTestId('switch-pref-app-event:inventory:low_stock');
  await expect(sw).toHaveAccessibleName('Low stock In the app');
  await expect(page.getByTestId('switch-pref-push-event:inventory:low_stock')).toHaveAccessibleName('Low stock Phone');
  if ((await sw.getAttribute('data-state')) === 'unchecked') {
    await sw.click();
    await expect(sw).toHaveAttribute('data-state', 'checked');
  }
  await sw.click();
  await expect(sw).toHaveAttribute('data-state', 'unchecked');
  await expect(page.getByTestId('switch-pref-push-event:inventory:low_stock')).toBeDisabled();
  await page.reload();
  await expect(page.getByTestId('switch-pref-app-event:inventory:low_stock')).toHaveAttribute('data-state', 'unchecked');
  // Mike has no Account Balances access: that kind is not offered.
  await page.goto('/settings/notifications');
  await expect(page.getByTestId('row-notification-app-inventory')).toBeVisible();
  await expect(page.getByTestId('row-notification-app-balances')).toHaveCount(0);
  await noSideScroll(page);
});

test('iPhone shell keeps in-app choices without offering browser push setup', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: navigator.userAgent + ' ProTechOS-iPhone/0.3' });
  });
  await login(page, 'admin@e2e.test');
  await page.goto('/settings/notifications/inventory');
  await expect(page.getByTestId('switch-pref-app-event:inventory:low_stock')).toHaveAccessibleName('Low stock In the app');
  await expect(page.getByTestId('card-notification-preferences')).toContainText('Lock Screen');
  await expect(page.getByTestId(/^switch-pref-push-/)).toHaveCount(0);
  await expect(page.getByTestId('text-push-status')).toHaveCount(0);
});
