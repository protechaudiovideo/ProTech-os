// Mission Control in the browser (docs/features/mission-control.md): the TV dashboard on a phone-sized screen (one
// column) and on a desktop / TV (paged grid), one-tap and typed answers, sync, the in-app states, TV paging, device
// links for a wall screen (D-30b) and role access. The dashboard is only on a device screen: its copy inside the
// ProTech OS shell was removed (cut list A5, Ben Dec 14 2026), so each test signs the page in as a screen. GrokBot is played by a ProTech OS bot token pushing through the API (D-30c).
// Nothing reaches Grok: OUTBOUND_ENABLED is off on the e2e server, so answers are held; the "sent", "failed" and
// rate-limit states are shown by answering the page's requests in the test (fixtures replace the app's
// /dev-preview/tv page, open question 7).
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import pg from 'pg';
import { login } from './login';
import { E2E_DB } from '../../playwright.config';

/** Other specs (automations, payments, the client portal) leave real open inbox items, which the TV shows too. */
async function expireOtherInboxItems() {
  const c = new pg.Client({ connectionString: E2E_DB });
  await c.connect();
  try { await c.query(`update core.inbox_items set status = 'expired' where status = 'open' and dedupe_key not like 'missioncontrol:%'`); } finally { await c.end(); }
}

const ASK_MORE = 'I have a question, explain more';

/** A GrokBot token (missioncontrol:write) made by the signed-in admin. */
async function grokToken(page: Page): Promise<string> {
  const me = await (await page.request.get('/api/auth/me')).json();
  const res = await page.request.post('/api/admin/tokens', { data: { name: 'GrokBot e2e', userId: me.id, scopes: ['missioncontrol:write'], expiresInDays: 1 }, headers: { Origin: new URL(page.url()).origin } });
  expect(res.status()).toBe(201);
  return (await res.json()).token;
}

async function grokPush(request: APIRequestContext, token: string, path: string, data: object) {
  const res = await request.post(`/api/missioncontrol/${path}`, { data, headers: { Authorization: `Bearer ${token}` } });
  expect(res.status(), await res.text()).toBe(200);
}

const card = (page: Page, id: string) => page.getByTestId(`card-question-${id}`);

/**
 * Makes this browser a Mission Control screen (D-30b): the signed-in admin adds a screen and the page opens its link,
 * which signs the admin out of this browser. Returns once the TV dashboard is open.
 */
async function becomeScreen(page: Page, name: string) {
  const res = await page.request.post('/api/missioncontrol/devices', { data: { name }, headers: { Origin: new URL(page.url()).origin } });
  expect(res.status(), await res.text()).toBe(201);
  await page.goto((await res.json()).url);
  await page.getByTestId('button-use-screen').click();
  await expect(page).toHaveURL(/\/mission-control$/);
  await expect(page.getByTestId('sidebar')).toHaveCount(0); // no ProTech OS shell
}

test('the screen: tasks, questions by client, one-tap, "I have a question" and typed answers, older questions', async ({ page }, info) => {
  test.setTimeout(45_000); // Four visible receipts plus one full live refresh interval.
  const phone = info.project.name === 'phone';
  const p = info.project.name; // answered ids are permanent, so each project uses its own
  await login(page, 'admin@e2e.test');
  await expireOtherInboxItems();
  const token = await grokToken(page);
  const yesterday = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
  await grokPush(page.request, token, 'tasks', {
    tasks: [
      { id: 't1', title: 'Call Gary (P-87) today', priority: 1, client: 'Smith Residence', note: 'About PRO-12 rack', due: yesterday },
      { id: 't2', title: 'Order speakers', priority: 2, due: '2030-01-16' },
      { id: 't3', title: 'Review the plan', priority: 3 },
      ...Array.from({ length: 5 }, (_, i) => ({ id: `x${i}`, title: `Later task ${i + 1}`, priority: 10 + i })),
    ],
  });
  await grokPush(page.request, token, 'questions', {
    open: [
      { client: 'Smith Residence (P-12)', qs: [
        { question_id: `${p}-mount`, name: 'TV mount', q: 'Which mount for the patio TV?', opts: ['Approve (P-12)', 'Move 6 inches left'] },
        { question_id: `${p}-ask`, name: 'Subwoofers', q: 'How many subs?', opts: ['Two'] },
      ] },
      { client: 'Jones Theater', qs: [{ question_id: `${p}-typed`, name: 'Screen size', q: 'Which screen size?', opts: ['120 inch'] }] },
    ],
    older: [{ question_id: `${p}-old`, client: 'Old Client', name: 'Invoice', q: 'Ready to send?', opts: ['Send it'] }],
  });

  await becomeScreen(page, `${p} screen`);
  const mc = page.getByTestId('mission-control');
  await expect(mc.getByTestId('text-wordmark')).toBeVisible();
  await expect(mc.getByRole('heading', { name: `Mission Control / ${p} screen` })).toBeVisible();
  await expect(page.getByTestId('text-last-push')).toContainText('Last update from Grok: ');
  await expect(page.getByTestId('text-clock')).toBeVisible();
  // Sending is off in ProTech OS (plan §1), and the page says so.
  await expect(page.getByTestId('text-outbound-off')).toHaveText(/^Sending to Grok is off in ProTech OS/);

  // MC-038, MC-039, MC-036: top tasks in priority order, plain language, Overdue / due labels.
  await expect(page.getByTestId('text-task-title-t1')).toHaveText('Call Gary today');
  await expect(page.getByTestId('text-task-note-t1')).toHaveText('About rack');
  await expect(page.getByTestId('text-task-due-t1')).toHaveText('Overdue');
  await expect(page.getByTestId('text-task-due-t2')).toHaveText('Due Wednesday (1/16)');
  await expect(page.getByTestId('badge-priority-t1')).toHaveText('P1');
  await expect(page.locator('[data-testid^="row-task-"]')).toHaveCount(7); // at most 7 of 8
  // On a 720-pixel-high TV only five fit (the app's TV rule); a phone shows all seven.
  await expect(page.getByTestId('row-task-x3')).toBeVisible({ visible: phone });

  // MC-034: grouped by client in push order; codes hidden from the display.
  await expect(page.getByTestId('text-group-Smith Residence (P-12)').first()).toHaveText('Smith Residence');
  // Grok's three open questions are counted; open inbox items other tests left (TOD-022, e.g. "Draft proposal
  // ready") are shown and counted after them, so the count is Grok's three plus whatever the inbox has open.
  const listed = await (await page.request.get('/api/missioncontrol/questions')).json() as { open: Array<{ qs: Array<{ question_id: string; questionVersion: string }> }> };
  const openIds = listed.open.flatMap((g) => g.qs.map((x) => x.question_id));
  expect(openIds.slice(0, 3)).toEqual([`${p}-mount`, `${p}-ask`, `${p}-typed`]);
  await expect(page.getByTestId('text-open-count')).toHaveText(String(openIds.length));
  await expect(page.getByTestId(`button-option-${p}-mount-0`)).toHaveText('Approve');

  // MC-022, MC-030: one tap sends the original option text; held while sending is off, then the card goes.
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/missioncontrol/answer'));
  await page.getByTestId(`button-option-${p}-mount-0`).click();
  const questionVersion = listed.open[0].qs[0].questionVersion;
  expect(questionVersion).toMatch(/^[0-9a-f]{64}$/);
  expect((await sent).postDataJSON()).toEqual({ question_id: `${p}-mount`, answer: 'Approve (P-12)', questionVersion });
  await expect(page.getByTestId(`status-held-${p}-mount`)).toHaveText('Saved here · delivery paused');
  await expect(card(page, `${p}-mount`)).toHaveCount(0);
  await expect(page.getByTestId('text-outbound-off')).toContainText(/answers? (is|are) waiting/);

  // MC-023: the fixed clarification answer.
  const ask = page.waitForRequest((r) => r.url().endsWith('/api/missioncontrol/answer'));
  await page.getByTestId(`button-ask-more-${p}-ask`).click();
  expect((await ask).postDataJSON().answer).toBe(ASK_MORE);
  await expect(card(page, `${p}-ask`)).toHaveCount(0);

  // MC-024: type my own answer (Send waits for text; Cancel closes the box).
  await page.getByTestId(`button-type-own-${p}-typed`).click();
  await expect(page.getByTestId(`button-send-own-${p}-typed`)).toBeDisabled();
  await page.getByTestId(`button-cancel-own-${p}-typed`).click();
  await expect(page.getByTestId(`input-own-${p}-typed`)).toHaveCount(0);
  await page.getByTestId(`button-type-own-${p}-typed`).click();
  const editor = page.getByTestId(`input-own-${p}-typed`);
  await expect(editor).toBeFocused();
  // The shared editor prevents zoom on touch screens. TV fields use the responsive control size.
  await expect(editor).toHaveCSS('font-size', phone ? '16px' : Math.min(19, Math.max(14, page.viewportSize()!.width / 100)) + 'px');
  await page.getByTestId(`input-own-${p}-typed`).fill('  110 inch, matte  ');
  const typed = page.waitForRequest((r) => r.url().endsWith('/api/missioncontrol/answer'));
  await page.getByTestId(`button-send-own-${p}-typed`).click();
  expect((await typed).postDataJSON().answer).toBe('  110 inch, matte  ');
  await expect(card(page, `${p}-typed`)).toHaveCount(0);
  // This test's questions are all answered (other specs may leave their own open items on the TV).
  await expect(page.locator(`[data-testid^="card-question-${p}-"]`)).toHaveCount(0);

  // MC-035: older questions: a collapsible block on the phone, a grid switch on the TV.
  await page.getByTestId('button-toggle-older').click();
  await expect(page.getByTestId(`text-name-${p}-old`)).toHaveText('Invoice');
  if (!phone) await expect(page.getByTestId('button-toggle-older')).toContainText('Back to open');
  await page.getByTestId(`button-option-${p}-old-0`).click();
  await expect(card(page, `${p}-old`)).toHaveCount(0);
  await expect(page.getByTestId('button-toggle-older')).toHaveCount(0);

  // MC-016: a re-push of the same questions keeps them hidden.
  await grokPush(page.request, token, 'questions', {
    open: [{ client: 'Smith Residence (P-12)', qs: [{ question_id: `${p}-mount`, name: 'TV mount', q: 'Which mount?', opts: ['Approve'] }] }],
    older: [],
  });
  await page.reload();
  await expect(page.getByTestId('status-empty')).toBeVisible();
  await expect(page.getByTestId('text-outbound-off')).toContainText('answers are waiting');

  // MC-033: a push shows up on its own within the 10-second refresh.
  await grokPush(page.request, token, 'questions', {
    open: [{ client: 'New Client', qs: [{ question_id: `${p}-fresh`, name: 'Fresh question', q: 'New?', opts: ['Yes'] }] }],
    older: [],
  });
  await expect(page.getByTestId(`text-name-${p}-fresh`)).toBeVisible({ timeout: 15_000 });

  // MC-044: Full screen on wider screens only.
  if (phone) await expect(page.getByTestId('button-fullscreen')).toBeHidden();
  else await expect(page.getByTestId('button-fullscreen')).toBeVisible();
  // Omission never closes a question. Retire only this test's outstanding fixture.
  await grokPush(page.request, token, 'questions/answered', { question_id: `${p}-fresh` });
});

test('a stale answer is rejected in Inbox and on the screen, and drafts stay with the original question', async ({ page }, info) => {
  test.setTimeout(40_000);
  await login(page, 'admin@e2e.test');
  const token = await grokToken(page);
  const at = Date.now() - 30_000;
  const id = `${info.project.name}-stale-${at}`;
  const push = (revision: number) => grokPush(page.request, token, 'questions', {
    issued_at: new Date(at + revision * 1000).toISOString(),
    open: [{ client: 'Test residence', qs: [{ question_id: id, name: id, q: `Approve option ${revision}?`, opts: ['Yes', 'No'] }] }],
    older: [],
  });
  const changed = page.getByText('Review it again before answering.', { exact: true }).first();
  await push(1);
  try {
    await page.goto('/inbox');
    const list = await (await page.request.get('/api/inbox')).json();
    const item = list.items.find((i: { title: string }) => i.title === id);
    expect(item.questionVersion).toMatch(/^[0-9a-f]{64}$/);
    const editor = page.getByTestId(`input-answer-${item.id}`);
    await editor.fill('Use the original');
    await push(2);
    const inbox = page.waitForResponse(r => r.url().endsWith(`/api/inbox/${item.id}/answer`));
    await page.getByTestId(`button-send-${item.id}`).click();
    expect((await inbox).request().postDataJSON().questionVersion).toBe(item.questionVersion);
    expect((await inbox).status()).toBe(409);
    await expect(changed).toBeVisible();
    await expect(page.getByTestId(`inbox-item-${item.id}`)).toContainText('Approve option 2?');
    await expect(editor).toHaveValue('');
    const next = await (await page.request.get(`/api/inbox/${item.id}`)).json();
    expect(next.questionVersion).not.toBe(item.questionVersion);

    await becomeScreen(page, id);
    await page.getByTestId(`button-type-own-${id}`).click();
    const reply = page.getByTestId(`input-own-${id}`);
    await reply.fill('Keep option two');
    await push(3);
    const screen = page.waitForResponse(r => r.url().endsWith('/api/missioncontrol/answer'));
    await page.getByTestId(`button-send-own-${id}`).click();
    expect((await screen).request().postDataJSON().questionVersion).toBe(next.questionVersion);
    expect((await screen).status()).toBe(409);
    await expect(changed).toBeVisible();
    await expect(card(page, id)).toContainText('Approve option 3?');
    await expect(reply).toHaveCount(0);

    // A background update must discard an unsent draft even when no conflict has occurred.
    await page.getByTestId(`button-type-own-${id}`).click();
    await expect(reply).toHaveValue('');
    await reply.fill('Only applies to option three');
    await push(4);
    await expect(card(page, id)).toContainText('Approve option 4?', { timeout: 15_000 });
    await expect(reply).toHaveCount(0);
    await page.getByTestId(`button-type-own-${id}`).click();
    await expect(reply).toHaveValue('');
  } finally {
    await grokPush(page.request, token, 'questions/answered', { question_id: id, issued_at: new Date().toISOString() });
  }
});

test('card and header states: receipt, already answered, closed by Grok, unconfirmed and refreshed; sync sent, saved, limited and failed', async ({ page }, info) => {
  const p = `${info.project.name}-states`;
  await login(page, 'admin@e2e.test');
  const token = await grokToken(page);
  await grokPush(page.request, token, 'questions', {
    open: [{ client: 'Acme', qs: ['a', 'b', 'c', 'd'].map((x) => ({ question_id: `${p}-${x}`, name: `Question ${x}`, q: `Text ${x}?`, opts: ['Yes', 'No'] })) }],
    older: [],
  });
  await becomeScreen(page, `${p} screen`);
  const replies: Array<{ status: number; body: object }> = [];
  await page.route('**/api/missioncontrol/answer', async (route) => {
    const next = replies.shift() ?? { status: 200, body: { ok: true } };
    await new Promise((r) => setTimeout(r, 150));
    await route.fulfill({ status: next.status, json: next.body });
  });

  // MC-025: acknowledgement alone can't establish that Grok took action.
  replies.push({ status: 200, body: { ok: true, delivery: 'acknowledged' } });
  await page.getByTestId(`button-option-${p}-a-0`).click();
  await expect(page.getByTestId(`status-acknowledged-${p}-a`)).toHaveText('Delivery accepted · follow-up unconfirmed');
  await expect(card(page, `${p}-a`)).toHaveCount(0);

  // A-MC-05: answered elsewhere (e.g. the Grok chat).
  replies.push({ status: 200, body: { ok: true, already_answered: true } });
  await page.getByTestId(`button-option-${p}-b-0`).click();
  await expect(page.getByTestId(`status-already-${p}-b`)).toHaveText('Already answered');

  // A-MC-04: Grok closed the question meanwhile.
  replies.push({ status: 404, body: { error: 'Question not found' } });
  await page.getByTestId(`button-option-${p}-c-1`).click();
  await expect(page.getByTestId(`status-closed-${p}-c`)).toHaveText('This question was closed by Grok');

  // A lost response might follow a saved answer. Refresh reads the board without another write.
  let writes = 0;
  page.on('request', r => { if (r.url().endsWith('/api/missioncontrol/answer')) writes++; });
  replies.push({ status: 502, body: { ok: false } });
  const initialRefresh = page.waitForResponse(r => r.url().endsWith('/api/missioncontrol/questions'));
  await page.getByTestId(`button-option-${p}-d-1`).click();
  const check = page.getByTestId(`button-check-${p}-d`);
  await expect(check).toHaveText('Answer unconfirmed · Refresh');
  await initialRefresh;
  const refreshed = page.waitForRequest(r => r.url().endsWith('/api/missioncontrol/questions'));
  await check.click();
  expect((await refreshed).method()).toBe('GET');
  expect(writes).toBe(1);

  // MC-031, MC-032: the sync button.
  const syncReplies: Array<{ status: number; body: object }> = [
    { status: 200, body: { ok: true, requested_at: '2026-12-07T21:50:00.000Z' } },
    { status: 429, body: { ok: false, error: 'Sync already requested', requested_at: '2026-12-07T21:50:00.000Z', retry_after_seconds: 42 } },
    { status: 502, body: { ok: false } },
  ];
  await page.route('**/api/missioncontrol/sync-request', (route) => {
    const next = syncReplies.shift();
    return next ? route.fulfill({ status: next.status, json: next.body }) : route.continue();
  });
  await page.getByTestId('button-refresh').click();
  await expect(page.getByTestId('status-sync')).toHaveText('Sync requested at 4:50 PM, the list updates when Grok pushes');
  await page.getByTestId('button-refresh').click();
  await expect(page.getByTestId('status-sync')).toContainText('Sync already requested at 4:50 PM, try again in 4');
  await page.getByTestId('button-refresh').click();
  await expect(page.getByTestId('button-retry-sync')).toHaveText('Sync not sent, tap to retry');
  // The real server: sending is off, so the request is saved.
  await page.getByTestId('button-retry-sync').click();
  await expect(page.getByTestId('status-sync')).toContainText(/Sync request saved at .*, it goes to Grok when sending is switched on|Sync already requested at/);
  await grokPush(page.request, token, 'questions/answered', { question_ids: ['a', 'b', 'c', 'd'].map(x => `${p}-${x}`) });
});

test('in-app states: loading errors, signed out, not allowed, and a crash fallback', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  await becomeScreen(page, `${info.project.name} states screen`);
  let reply: { status: number; body: unknown } = { status: 500, body: { error: 'x' } };
  await page.route('**/api/missioncontrol/questions', (route) => route.fulfill({ status: reply.status, json: reply.body }));
  await page.goto('/mission-control');
  // MC-045: other errors → "Couldn't load questions" with Try again.
  await expect(page.getByText("Couldn't load questions")).toBeVisible({ timeout: 15_000 });
  reply = { status: 403, body: { error: 'Not allowed' } };
  await page.getByTestId('button-retry-load').click();
  await expect(page.getByText('Not allowed', { exact: true })).toBeVisible();
  await expect(page.getByTestId('button-switch-account')).toBeVisible();
  reply = { status: 401, body: { error: 'Please sign in.' } };
  await page.reload();
  await expect(page.getByText('Sign in to continue')).toBeVisible();
  // "Sign in" goes to the ProTech OS login, which sends a screen that is still signed in back to Mission Control.
  const toLogin = page.waitForRequest((r) => r.isNavigationRequest() && new URL(r.url()).pathname === '/login');
  await page.getByTestId('button-login').click();
  await toLogin;

  // MC-047: a crash shows the fallback, not a blank page.
  await page.goto('/mission-control');
  reply = { status: 200, body: { open: [{ client: 'Broken', qs: null }], older: [], last_push_at: null, delivery: { outbound: false, held: 0 } } };
  await page.reload();
  await expect(page.getByTestId('mc-error-fallback')).toContainText('Something went wrong');
  await expect(page.getByTestId('button-error-retry')).toBeVisible();
});

test('TV layout: whole-card pages, page buttons and the 20-second auto-advance that pauses on hover', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'The TV layout is for screens 1024 pixels and wider.');
  await page.clock.install();
  await login(page, 'admin@e2e.test');
  const token = await grokToken(page);
  await grokPush(page.request, token, 'questions', {
    open: [
      { client: 'Hadley Residence', qs: Array.from({ length: 6 }, (_, i) => ({ question_id: `tv-h${i}`, name: `Hadley question ${i + 1}`, q: 'A longer question so the card has some height. '.repeat(3), opts: ['Approve, add four days', 'Keep current engraving'] })) },
      { client: 'Okafor Media Room', qs: Array.from({ length: 6 }, (_, i) => ({ question_id: `tv-o${i}`, name: `Okafor question ${i + 1}`, q: 'Quote one sub or two?', opts: ['Quote two subs', 'Quote one sub', 'Quote both options'] })) },
    ],
    older: [],
  });
  await becomeScreen(page, 'TV layout screen');
  await expect(page.getByTestId('questions-grid')).toBeVisible();
  // MC-042: 2 columns at 1280 wide; pages of whole cards.
  const indicator = page.getByTestId('text-page-indicator');
  await expect(indicator).toHaveText(/^Page 1 of \d+$/);
  const viewport = await page.getByTestId('questions-viewport').boundingBox();
  for (const c of await page.locator('[data-testid="questions-grid"] article').all()) {
    const box = await c.boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.y + viewport!.height + 1);
  }
  await page.getByTestId('button-page-next').click();
  await expect(indicator).toHaveText(/^Page 2 of/);
  await page.getByTestId('button-page-prev').click();
  await expect(indicator).toHaveText(/^Page 1 of/);

  // MC-043: every 20 seconds, but not while the pointer is over the questions or focus is inside them.
  await page.clock.runFor(20_500);
  await expect(indicator).toHaveText(/^Page 1 of/); // focus is still on the page button
  await page.getByTestId('text-clock').click();
  await page.mouse.move(5, 5);
  await page.clock.runFor(20_500);
  await expect(indicator).toHaveText(/^Page 2 of/);
  const area = await page.getByTestId('lower-questions-area').boundingBox();
  await page.mouse.move(area!.x + area!.width / 2, area!.y + area!.height / 2);
  await page.clock.runFor(41_000);
  await expect(indicator).toHaveText(/^Page 2 of/);
  await page.mouse.move(5, 5);
  await page.clock.runFor(20_500);
  await expect(indicator).toHaveText(/^Page 3 of|^Page 1 of/);
  await grokPush(page.request, token, 'questions/answered', { question_ids: ['h', 'o'].flatMap(letter => Array.from({ length: 6 }, (_, i) => `tv-${letter}${i}`)) });
});

test('shared screens show pending status without exposing an earlier answer', async ({ page }) => {
  const user = { kind: 'device', name: 'Team room', id: 'display', isAdmin: false, access: { missioncontrol: 'read' } };
  const qs = [
    { question_id: 'pending', name: 'Schedule', q: 'When?', opts: ['Tomorrow'], last_attempt: { status: 'pending' } },
    { question_id: 'legacy', name: 'Access', q: 'Approved?', opts: ['Yes'], last_attempt: { status: 'pending', answer: 'Private draft' } },
  ];
  await page.route('**/api/auth/state', r => r.fulfill({ json: { user, challenge: null, needsSetup: false } }));
  await page.route('**/api/missioncontrol/questions', r => r.fulfill({ json: { open: [{ client: 'Team room', qs }], older: [], last_push_at: null } }));
  await page.route('**/api/missioncontrol/tasks', r => r.fulfill({ json: { tasks: [], last_tasks_push_at: null } }));
  await page.goto('/mission-control');
  for (const { question_id } of qs) {
    await expect(page.getByTestId(`status-pending-${question_id}`)).toHaveText('Delivery pending');
    await expect(page.getByTestId(`button-option-${question_id}-0`)).toBeDisabled();
  }
  await expect(page.getByText('Private draft')).toHaveCount(0);
});

test('TV long questions keep the reply and refresh actions readable on compact displays', async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 320, height: 680 } : { width: 1024, height: 768 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const user = { kind: 'device', name: 'Team room', id: 'display', isAdmin: false, access: { missioncontrol: 'read' } };
  const qs = Array.from({ length: 12 }, (_, i) => ({
    question_id: 'item-' + i,
    name: i === 2 ? 'Arrange a final walkthrough with the installation team before work starts' : 'Equipment delivery',
    q: i % 2 ? 'Ready to review?' : 'Confirm when the crew can access the side entrance for the delivery. '.repeat(4),
    opts: i % 2 ? ['Yes', 'No'] : ['Tuesday', 'Thursday'],
    ...(i === 0 && { last_attempt: { status: 'failed', answer: 'Thursday' } }),
  }));
  await page.route('**/api/auth/state', r => r.fulfill({ json: { user, challenge: null, needsSetup: false } }));
  await page.route('**/api/missioncontrol/questions', r => r.fulfill({
    json: { open: [{ client: 'Team room', qs }], older: [], last_push_at: null },
  }));
  await page.route('**/api/missioncontrol/tasks', r => r.fulfill({ status: 422, json: { error: 'Unavailable' } }));
  await page.route('**/api/missioncontrol/sync-request', r => r.fulfill({ status: 502, json: { error: 'Unavailable' } }));
  await page.goto('/mission-control');
  await page.getByTestId('button-refresh').click();
  await expect(page.getByTestId('button-retry-sync')).toBeVisible();
  await expect(page.getByTestId('button-retry-tasks')).toBeVisible();
  const refresh = page.getByTestId('button-check-item-0');
  await expect(refresh).toHaveAccessibleName('Answer unconfirmed · Refresh');
  if (isMobile) {
    const label = refresh.locator('span').first();
    await page.evaluate(() => { document.documentElement.style.fontSize = "125%"; });
    expect(await label.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(await refresh.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    return;
  }
  // Check before clicking. A test click can scroll a clipped control into view.
  await expect(page.getByTestId('button-more-item-2')).toBeVisible();
  const reply = page.getByTestId('button-type-own-item-2');
  await expect(reply).toBeInViewport({ ratio: 1 });
  await reply.click();
  await expect(page.getByTestId('input-own-item-2')).toBeVisible();
});

test('a TV gets a device link: Mission Control only, listed with last use, revoked at once (D-30b)', async ({ page, browser }, info) => {
  const name = `${info.project.name} wall TV`;
  await login(page, 'admin@e2e.test');
  // The display app is retired, but existing device sessions and their API are independent.
  await expect(page.getByTestId('card-module-missioncontrol')).toHaveCount(0);
  await page.goto('/mission-control/settings');
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(page.getByTestId('button-new-device')).toHaveCount(0);
  const headers = { Origin: new URL(page.url()).origin };
  const link = await page.request.post('/api/missioncontrol/devices', { data: { name }, headers });
  expect(link.status()).toBe(201);
  const { id, url, status } = await link.json();
  expect(status).toBe('waiting');
  expect(url).toMatch(/\/mission-control\/device#[A-Za-z0-9_-]{43}$/);

  // The screen opens the link in its own browser.
  const tv = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const screen = await tv.newPage();
  await screen.goto(url);
  await expect(screen.getByTestId('text-device-intro')).toContainText(name);
  expect(screen.url()).not.toContain('#'); // the token is taken off the address bar
  await screen.getByTestId('button-use-screen').click();
  await expect(screen).toHaveURL(/\/mission-control$/);
  const mc = screen.getByTestId('mission-control');
  await expect(mc.getByRole('heading', { name: `Mission Control / ${name}` })).toBeVisible();
  await expect(screen.getByTestId('sidebar')).toHaveCount(0); // no ProTech OS shell
  await expect(screen.getByTestId('button-logout')).toBeVisible();

  // Nothing else opens: pages lead back to Mission Control, other APIs are refused.
  await screen.goto('/customers');
  await expect(screen).toHaveURL(/\/mission-control$/);
  expect((await screen.request.get('/api/crm/customers')).status()).toBe(403);
  expect((await screen.request.get('/api/admin/users')).status()).toBe(403);
  expect((await screen.request.get('/api/missioncontrol/devices')).status()).toBe(403);

  // The admin sees it signed in, with its last use; then revokes it.
  const list = await (await page.request.get('/api/missioncontrol/devices')).json();
  expect(list.devices).toContainEqual(expect.objectContaining({ id, status: 'active', lastUsedAt: expect.any(String) }));
  const revoke = await page.request.post(`/api/missioncontrol/devices/${id}/revoke`, { headers });
  expect(revoke.ok()).toBe(true);

  // The link cannot be used again, and the screen is signed out on its next load.
  await screen.reload();
  await expect(screen).toHaveURL(/\/login$/);
  const again = await (await browser.newContext()).newPage();
  await again.goto(url);
  await expect(again.getByTestId('text-device-error')).toContainText('expired or was already used');
  await tv.close();
});

test('only Admin has Mission Control by default: others neither see nor open it', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await expect(page.getByTestId('card-module-missioncontrol')).toHaveCount(0);
  await page.goto('/mission-control');
  await expect(page.getByTestId('mission-control')).toHaveCount(0);
  expect((await page.request.get('/api/missioncontrol/questions')).status()).toBe(403);
});
