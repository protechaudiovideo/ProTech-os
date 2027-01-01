// Meeting tests require CONNECT_TEST_PROVIDERS=1 on the isolated Playwright server.
// Real OS accounts, proposal, plan, cookies and webhook validation. No provider traffic.
import { devices, expect, test, type Page } from '@playwright/test';
import type { SessionCard, SessionIndex } from '../../shared/connect';
import { connectJob, enableRecorderFixture, fixtureLogin, host, manager, outsider, signedEvent } from './connect-fixtures';

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' });
const providers = process.env.CONNECT_TEST_PROVIDERS === '1';
test.setTimeout(100_000);

const collection = (jobId: string) => '/api/jobs/' + jobId + '/working-sessions';
const link = (s: SessionCard) => '/projects/' + s.jobId + '?connect=' + s.id;
const path = (s: SessionCard) => collection(s.jobId) + '/' + s.id;
const click = (page: Page, id: string) => page.getByTestId(id).click({ timeout: 10_000 });

async function read(page: Page, jobId: string): Promise<SessionIndex> {
  const r = await page.request.get(collection(jobId));
  await expect(r).toBeOK();
  expect(r.headers()['cache-control']).toContain('no-store');
  return r.json();
}

async function action(page: Page, s: SessionCard, testId: string) {
  const answered = page.waitForResponse(r => new URL(r.url()).pathname === path(s) && r.request().method() === 'POST');
  await click(page, testId);
  const response = await answered;
  expect(response.ok(), 'Expected successful Connect response, received HTTP ' + response.status()).toBeTruthy();
  return response.json() as Promise<{ session: SessionCard; url?: string }>;
}

async function pick(page: Page, testId: string, name: RegExp) {
  await click(page, testId);
  await page.getByRole('listbox').getByRole('option', { name }).click();
}

async function create(page: Page, jobId: string, existing = false) {
  await page.goto('/projects/' + jobId + (existing ? '?tab=kickoff' : ''));
  if (existing) await expect(page.getByTestId('kickoff-package')).toBeVisible();
  await click(page, 'connect-open');
  await expect(page.getByRole('dialog')).toContainText('12 Willow Lane');
  await expect(page.getByTestId('connect-dialog')).toContainText('Simulated providers');
  await expect(page.getByTestId('connect-create')).toBeDisabled();
  await expect(page.getByRole('radio', { name: 'No recording' })).toBeChecked();
  await pick(page, 'connect-person', /Pat Manager/);
  if (existing) {
    await click(page, 'connect-existing');
    await page.getByTestId('connect-zoom-link').fill('https://us02web.zoom.us/j/81234567891?pwd=fixture');
    await page.getByTestId('connect-occurrence').fill('fixture-event-1');
  }
  await click(page, 'connect-record');
  await expect(page.getByTestId('connect-scope')).toHaveValue('screen');
  await expect(page.getByTestId('connect-scope').locator('option[value=audio]')).toBeDisabled();
  await proof(page, existing ? 'existing-room' : 'new-room');
  const answered = page.waitForResponse(r => new URL(r.url()).pathname === collection(jobId) && r.request().method() === 'POST');
  await click(page, 'connect-create');
  const response = await answered;
  expect(response.ok(), 'Expected successful Connect response, received HTTP ' + response.status()).toBeTruthy();
  const s: SessionCard = await response.json();
  expect(s).toMatchObject({ jobId, existing, call: 'ready', scope: 'screen', capture: 'pending' });
  expect(s.sources.map(source => source.kind).sort()).toEqual(['layout', 'proposal']);
  expect(JSON.stringify(s)).not.toMatch(/zoom\.us|pwd=|start_url/);
  await expect(page.getByTestId('connect-join')).toBeVisible();
  const replay = await page.request.post(collection(jobId), {
    headers: { Origin: new URL(page.url()).origin }, data: response.request().postDataJSON(),
  });
  await expect(replay).toBeOK();
  expect((await replay.json()).id).toBe(s.id);
  expect((await read(page, jobId)).sessions).toHaveLength(1);
  return s;
}

async function join(page: Page, s: SessionCard) {
  const launch = await action(page, s, 'connect-join');
  expect(launch.url).toMatch(/^https:\/\/us02web\.zoom\.us\/j\/\d{11}\?pwd=fixture$/);
  expect(launch.session.call).toMatch(/launched|joined/);
  const joined = await action(page, s, 'connect-joined');
  expect(joined.session.call).toBe('joined');
  return new URL(launch.url!).pathname.split('/').at(-1)!;
}

async function proof(page: Page, state: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  if (!process.env.CONNECT_PROOF) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: process.env.CONNECT_PROOF + '/' + state + '.png', scale: 'css', animations: 'disabled' });
}

async function drag(page: Page, dx: number, dy: number, fromX = 0, fromY = 0) {
  const rect = (await page.getByTestId('review-canvas').boundingBox())!;
  const x = rect.x + rect.width / 2 + fromX, y = rect.y + rect.height / 2 + fromY;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 9 });
  await page.mouse.up();
}

async function review(owner: Page, pm: Page, s: SessionCard) {
  const plan = s.sources.find(source => source.kind === 'layout')!;
  const sourcePath = '/api/layout/plans/' + plan.id;
  const original = await (await owner.request.get(sourcePath)).json();
  for (const page of [owner, pm]) {
    await click(page, 'connect-review');
    await expect(page.getByTestId('review-sheet')).toBeVisible();
  }
  const proposal = owner.getByTestId('review-canvas');
  const layout = pm.getByTestId('review-canvas');
  if (await proposal.getAttribute('data-kind') !== 'proposal') await pick(owner, 'review-source-select', /Proposal/);
  if (await layout.getAttribute('data-kind') !== 'layout') await pick(pm, 'review-source-select', /Speaker locations/);
  await expect(proposal).toHaveAttribute('data-kind', 'proposal');
  await pick(owner, 'review-page-select', /Living room/);
  await expect(proposal).toContainText('CS-650');
  await expect(proposal.getByText('4', { exact: true })).toBeVisible();
  await expect(pm.getByTestId('review-device')).toHaveCount(4);
  const saved = await proposal.getAttribute('data-page-id');
  await proof(owner, 'owner-proposal');
  await click(owner, 'review-zoom-in');
  const savedZoom = await proposal.getAttribute('data-zoom');
  await proof(pm, 'manager-plan');
  await pick(pm, 'review-page-select', /Upper floor/);
  await expect(layout).toHaveAttribute('data-page-id', 'floor1');
  await expect(pm.getByTestId('review-sheet').locator('image').first()).toBeVisible();
  await pick(pm, 'review-room-select', /Loft/);
  await click(pm, 'review-pan');
  await drag(pm, -62, 12);
  await click(pm, 'review-show');
  const managerId = s.members.find(member => member.role === 'participant')!.userId;
  const follow = owner.getByTestId('review-follow-' + managerId);
  await expect(owner.getByTestId('review-open-offer')).toBeVisible();
  await expect(proposal).toHaveAttribute('data-page-id', saved!);
  await click(owner, 'review-open-offer');
  await expect(proposal).toHaveAttribute('data-page-id', 'floor1');
  await expect(proposal).toHaveAttribute('data-room-id', 'room1');
  await expect(owner.getByTestId('review-mode')).toHaveText('Exploring');
  await click(owner, 'review-explore');
  await expect(follow).toBeVisible();
  await expect(proposal).toHaveAttribute('data-page-id', saved!);
  await follow.click();
  await expect(proposal).toHaveAttribute('data-page-id', 'floor1');
  await expect(proposal).toHaveAttribute('data-room-id', 'room1');
  const priorX = await layout.getAttribute('data-x');
  await drag(pm, 45, -20);
  await expect(layout).not.toHaveAttribute('data-x', priorX!);
  await expect.poll(async () => Number(await proposal.getAttribute('data-x'))).toBeCloseTo(Number(await layout.getAttribute('data-x')), 3);
  await expect(proposal).toHaveAttribute('data-zoom', (await layout.getAttribute('data-zoom'))!);
  await expect(owner.getByTestId('review-mode')).toHaveText('Following Pat Manager');
  const cursor = owner.getByTestId('review-pointer');
  const box = (await layout.boundingBox())!;
  let offset = 0;
  await expect.poll(async () => {
    await pm.mouse.move(box.x + box.width / 2 + offset++, box.y + box.height / 2);
    return cursor.allTextContents();
  }).toContain('Pat Manager');
  await expect(cursor).toHaveAttribute('data-user-id', managerId);
  await pm.mouse.move(0, 0);
  await expect(cursor).toHaveCount(0);
  // Panning locally exits Follow without moving the presenter.
  const lead = await layout.getAttribute('data-x');
  await drag(owner, -40, 12);
  await expect(owner.getByTestId('review-mode')).toHaveText('Exploring');
  await expect(layout).toHaveAttribute('data-x', lead!);
  await expect(proposal).not.toHaveAttribute('data-x', lead!);
  await follow.click();
  await expect(proposal).toHaveAttribute('data-x', lead!);
  await click(pm, 'review-draw');
  await drag(pm, 95, 30);
  await expect(owner.getByTestId('review-stroke')).toHaveCount(1);
  await expect(owner.getByTestId('review-undo')).toBeDisabled();
  await click(owner, 'review-draw');
  // Hold the first write while the author draws two more cable segments.
  // All three must stay visible locally, then arrive in order at the other screen.
  let release!: () => void;
  const latency = new Promise<void>(resolve => { release = resolve; });
  await owner.route(path(s) + '/views/stroke', async route => {
    await latency;
    await route.continue();
  }, { times: 1 });
  try {
    await drag(owner, -95, -55);
    await drag(owner, -85, 0, -95, -55);
    await drag(owner, 0, -100, -180, -55);
    await expect(owner.getByTestId('review-draft')).toHaveCount(3);
    await expect(owner.getByTestId('review-save')).toBeDisabled();
  } finally { release(); }
  await expect(pm.getByTestId('review-stroke')).toHaveCount(4);
  const marks = await pm.getByTestId('review-stroke').evaluateAll(elements => elements.map(el => ({
    points: el.getAttribute('points')!.split(' '), author: el.getAttribute('data-user-id'),
  })));
  expect(marks.map(m => m.author)).toEqual([managerId, s.ownerId, s.ownerId, s.ownerId]);
  expect(marks[1].points.at(-1)).toBe(marks[2].points[0]);
  expect(marks[2].points.at(-1)).toBe(marks[3].points[0]);
  await proof(owner, 'shared-markup');
  await click(owner, 'review-save');
  await expect(owner.getByTestId('review-copy-select')).toBeVisible();
  for (const remaining of [3, 2, 1]) {
    await click(owner, 'review-undo');
    await expect(owner.getByTestId('review-stroke')).toHaveCount(remaining);
  }
  await expect(pm.getByTestId('review-stroke')).toHaveCount(1);
  await expect(pm.getByTestId('review-stroke')).toHaveAttribute('data-user-id', managerId);
  await click(owner, 'review-explore');
  await expect(proposal).toHaveAttribute('data-page-id', saved!);
  await expect(proposal).toContainText('CS-650');
  await expect(proposal).toHaveAttribute('data-zoom', savedZoom!);
  await expect(layout).toHaveAttribute('data-page-id', 'floor1');
  // A reload must recover strokes from PostgreSQL without changing the approved document.
  await pm.goto(link(s));
  await click(pm, 'connect-review');
  await expect(pm.getByTestId('review-sheet')).toBeVisible();
  if (await layout.getAttribute('data-kind') !== 'layout') await pick(pm, 'review-source-select', /Speaker locations/);
  if (await layout.getAttribute('data-page-id') !== 'floor1') await pick(pm, 'review-page-select', /Upper floor/);
  await expect(pm.getByTestId('review-stroke')).toHaveCount(1);
  await pick(pm, 'review-copy-select', /Ada Admin/);
  await expect(pm.getByTestId('review-stroke')).toHaveCount(4);
  await expect(pm.getByTestId('review-undo')).toHaveCount(0);
  await proof(pm, 'manager-copy');
  const latest = await (await owner.request.get(sourcePath)).json();
  expect(latest.version).toBe(original.version);
  expect(latest.doc).toEqual(original.doc);
  await owner.goto(link(s));
}

async function requestReview(owner: Page, pm: Page, s: SessionCard) {
  const reminders = async () => {
    const response = await owner.request.get('/api/inbox');
    await expect(response).toBeOK();
    const { items } = await response.json() as { items: { source: string; evidenceUrl: string }[] };
    return items.filter(i => i.source === 'connect-review' && i.evidenceUrl.startsWith(link(s)));
  };
  await click(owner, 'connect-request-0');
  expect(await reminders()).toEqual([]);
  await action(owner, s, 'connect-confirm-review');
  await expect(owner.getByTestId('connect-dialog')).toContainText('Sent for review');
  const existing = await reminders();
  expect(existing).toHaveLength(1);
  expect(existing[0].evidenceUrl).toContain('&candidate=');
  expect(JSON.stringify(existing)).not.toMatch(/speaker|Mike|zoom\.us|fireflies\.ai/i);
  const notOwner = await pm.request.get('/api/inbox');
  expect(await notOwner.text()).not.toContain(existing[0].evidenceUrl);
  await owner.goto(existing[0].evidenceUrl);
  await expect(owner.getByTestId('connect-dialog')).toContainText('Mike will confirm the four speaker locations');
  await expect(owner.getByTestId('connect-request-0')).toHaveCount(0);
  await proof(owner, 'review-reminder');
  // A correction must remove the Inbox pointer and the private copy in OS.
  await owner.getByRole('button', { name: 'Back to session' }).click();
  await click(owner, 'connect-repair');
  await pick(owner, 'connect-repair-kind', /Detach recap/);
  await owner.getByTestId('connect-reason').fill('Incorrect meeting association');
  await expect(owner.getByTestId('connect-save-link')).toBeDisabled();
  await click(owner, 'connect-confirm-link');
  await action(owner, s, 'connect-save-link');
  await expect(owner.getByTestId('connect-recap')).toHaveCount(0);
  expect(await reminders()).toEqual([]);
  await pm.goto(link(s));
  await expect(pm.getByTestId('connect-status')).toBeVisible();
  await expect(pm.getByTestId('connect-recap')).toHaveCount(0);
}

test('two staff share a private plan and one signed recap while the job and Kickoff stay unchanged', async ({ page, browser, isMobile }) => {
  test.skip(isMobile || !providers, 'Uses local provider fixtures and two desktop contexts.');
  await page.setViewportSize({ width: 1440, height: 900 });
  const { jobId, otherId } = await connectJob(page);
  await enableRecorderFixture(page);
  const pm = await browser.newPage({ viewport: { width: 1120, height: 800 }, deviceScaleFactor: 2, reducedMotion: 'reduce', serviceWorkers: 'block' });
  const tech = await browser.newPage({ serviceWorkers: 'block' });
  try {
    await fixtureLogin(pm, manager);
    await fixtureLogin(tech, outsider);
    const s = await create(page, jobId);
    expect(s.purpose).toBe('Proposal review');
    await proof(page, 'host-pending');
    // Capture the copy locally. The test never writes to the system clipboard.
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (value: string) => {
        document.body.dataset.copied = value;
      } } });
    });
    await click(page, 'connect-copy');
    expect(await page.locator('body').getAttribute('data-copied')).toBe(new URL(page.url()).origin + link(s));
    expect((await read(page, otherId)).sessions).toHaveLength(0);
    const wrongJob = await page.request.get(collection(otherId) + '/' + s.id);
    expect(wrongJob.status()).toBe(404);
    await tech.goto(link(s));
    await expect(tech.getByTestId('job-display-name')).toBeVisible();
    await expect(tech.getByTestId('connect-join')).toHaveCount(0);
    for (const url of [path(s), path(s) + '/recap', path(s) + '/views']) {
      const denied = await tech.request.get(url);
      expect([403, 404]).toContain(denied.status());
      expect(await denied.text()).not.toMatch(/Proposal review|zoom\.us|four speaker locations/);
    }
    await pm.goto('/projects/' + jobId);
    await click(pm, 'connect-open');
    await click(pm, 'connect-session-' + s.id);
    const room = await join(page, s);
    await action(page, s, 'connect-agree');
    await expect(page.getByTestId('connect-invite')).toBeDisabled();
    await pm.goto(link(s));
    expect(await join(pm, s)).toBe(room);
    await action(pm, s, 'connect-agree');
    await click(page, 'connect-roster');
    expect((await action(page, s, 'connect-invite')).session.capture).toBe('requested');
    await signedEvent(page, room, 'meeting.bot_joined');
    await expect(page.getByTestId('connect-status')).toContainText('Fireflies present', { timeout: 10_000 });
    await click(page, 'connect-recording-check');
    const confirmed = await action(page, s, 'connect-confirm-recording');
    expect(confirmed.session.capture).toBe('recording');
    expect(confirmed.session.recap).not.toBe('ready');
    await review(page, pm, s);
    await expect(page.getByTestId('connect-status')).toContainText('Recording confirmed');
    await click(page, 'connect-end');
    expect((await action(page, s, 'connect-confirm')).session.call).toBe('ended');
    await signedEvent(page, room, 'meeting.summarized');
    expect((await signedEvent(page, room, 'meeting.summarized')).status).toBe('duplicate');
    for (const member of [page, pm]) {
      await member.goto(link(s));
      await click(member, 'connect-recap');
      await expect(member.getByRole('dialog')).toContainText('Mike will confirm the four speaker locations');
      await expect(member.getByTestId('connect-playback')).toBeVisible();
    }
    await expect(pm.getByTestId('connect-request-0')).toHaveCount(0);
    await proof(pm, 'manager-recap');
    const playback = pm.waitForResponse(r => new URL(r.url()).pathname === path(s) + '/playback');
    await click(pm, 'connect-playback');
    const permitted = await playback;
    expect(permitted.ok()).toBeTruthy();
    expect(new URL((await permitted.json()).url).origin).toBe('https://app.fireflies.ai');
    await expect(pm.getByTestId('connect-dialog')).toBeVisible();
    const mobile = await browser.newPage({ ...devices['Pixel 7'], serviceWorkers: 'block', reducedMotion: 'reduce' });
    try {
      await fixtureLogin(mobile, manager);
      await mobile.goto(link(s));
      await click(mobile, 'connect-recap');
      await expect(mobile.getByTestId('connect-playback')).toBeVisible();
      await expect(mobile.getByTestId('connect-dialog')).toContainText('Mike will confirm the four speaker locations');
      await expect(mobile.locator('[data-testid=connect-join],[data-testid=connect-review],[data-testid=connect-repair],[data-testid=connect-invite]')).toHaveCount(0);
      await proof(mobile, 'phone-recap');
    } finally { await mobile.context().close(); }
    const deniedRecap = await tech.request.get(path(s) + '/recap');
    expect(deniedRecap.status()).toBe(404);
    expect(await deniedRecap.text()).not.toContain('four speaker locations');
    await requestReview(page, pm, s);
    const search = await tech.request.get('/api/search?q=four%20speaker%20locations');
    await expect(search).toBeOK();
    expect(await search.text()).not.toContain('Mike will confirm');
    await page.goto('/projects/' + jobId + '?tab=kickoff');
    await expect(page.getByTestId('kickoff-status')).toHaveText('Awaiting review');
    await expect(page.getByTestId('kickoff-next')).toHaveText('Assign manager');
  } finally {
    await pm.context().close();
    await tech.context().close();
  }
});

test('a participant can decline recording and still join an existing invitation from Kickoff', async ({ page, browser, isMobile }) => {
  test.skip(isMobile || !providers, 'Uses local provider fixtures and desktop meeting controls.');
  const { jobId } = await connectJob(page);
  await enableRecorderFixture(page);
  const s = await create(page, jobId, true);
  expect(s.purpose).toBe('Kickoff');
  const pm = await browser.newPage({ serviceWorkers: 'block' });
  try {
    await fixtureLogin(pm, manager);
    await pm.goto(link(s));
    const declined = await action(pm, s, 'connect-decline');
    expect(declined.session.capture).toBe('declined');
    expect(await join(pm, s)).toBe('81234567891');
    await page.goto(link(s));
    await expect(page.getByTestId('connect-status')).toContainText('Declined');
    await expect(page.getByTestId('connect-invite')).toHaveCount(0);
    await expect(page.getByTestId('connect-recap')).not.toBeVisible();
    await proof(page, 'declined');
    await click(page, 'connect-end');
    const ended = await action(page, s, 'connect-confirm');
    expect(ended.session).toMatchObject({ call: 'ended', recap: 'none' });
    await page.goto('/projects/' + jobId + '?tab=kickoff');
    await expect(page.getByTestId('kickoff-status')).toHaveText('Awaiting review');
  } finally { await pm.context().close(); }
});

test('a removed participant loses a private link and the host can cancel a room without recording', async ({ page, browser, isMobile }) => {
  test.skip(isMobile || !providers, 'Uses local provider fixtures and desktop meeting controls.');
  const { jobId } = await connectJob(page);
  await page.goto('/projects/' + jobId);
  await click(page, 'connect-open');
  await pick(page, 'connect-person', /Pat Manager/);
  await pick(page, 'connect-purpose', /Floor plan check/);
  const answered = page.waitForResponse(r => new URL(r.url()).pathname === collection(jobId) && r.request().method() === 'POST');
  await click(page, 'connect-create');
  const s: SessionCard = await (await answered).json();
  expect(s).toMatchObject({ call: 'ready', purpose: 'Floor plan check', scope: 'off', capture: 'off' });
  const pm = await browser.newPage({ serviceWorkers: 'block' });
  try {
    await fixtureLogin(pm, manager);
    await pm.goto(link(s));
    await expect(pm.getByTestId('connect-join')).toBeVisible();
    await expect(pm.getByTestId('connect-agree')).toHaveCount(0);
    await page.getByRole('button', { name: 'Remove Pat Manager' }).click();
    await action(page, s, 'connect-confirm');
    await expect(pm.getByTestId('connect-dialog')).toContainText('This link is unavailable', { timeout: 10_000 });
    await expect(pm.getByTestId('connect-join')).toHaveCount(0);
    expect((await read(pm, jobId)).sessions).toEqual([]);
    await click(page, 'connect-cancel');
    const cancelled = await action(page, s, 'connect-confirm');
    expect(cancelled.session).toMatchObject({ call: 'cancelled', live: false, recap: 'none' });
    await expect(page.getByTestId('connect-join')).toHaveCount(0);
    await proof(page, 'cancelled');
  } finally { await pm.context().close(); }
});

test('the phone can read permitted job information without starting a meeting', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Phone-only layout.');
  await fixtureLogin(page, host);
  const jobs = await page.request.get('/api/crm/projects?q=Theater&status=all');
  await expect(jobs).toBeOK();
  const { items } = await jobs.json();
  const jobId = items.find((job: { name: string }) => job.name === 'Theater').id;
  for (const tab of ['', '?tab=kickoff']) {
    const received = page.waitForResponse(r => new URL(r.url()).pathname === collection(jobId));
    await page.goto('/projects/' + jobId + tab);
    const index = await (await received).json();
    expect(index).toMatchObject({ canCreate: false, sessions: [], sources: [], staff: [] });
    await expect(page.getByTestId('job-display-name')).toContainText('Theater');
    await expect(page.getByTestId('connect-open')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Start working session' })).toHaveCount(0);
    await proof(page, tab ? 'phone-kickoff' : 'phone-job');
  }
});

test('the session picker keeps the purpose, time and urgent status readable on a narrow phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await fixtureLogin(page, host);
  const jobs = await (await page.request.get('/api/crm/projects?q=Theater&status=all')).json();
  const jobId = jobs.items.find((job: { name: string }) => job.name === 'Theater').id;
  const index = await read(page, jobId);
  const sessions = ['Proposal review', 'Floor plan check', 'Kickoff'].map((purpose, i) => ({
    id: crypto.randomUUID(), purpose, createdAt: '2026-12-30T19:00:00Z',
    recap: ['ready', 'processing', 'none'][i], capture: i === 2 ? 'stop_required' : 'stopped',
  }));
  await page.route('**' + collection(jobId), route => route.fulfill({ json: { ...index, sessions } }));
  await page.goto('/projects/' + jobId);
  await click(page, 'connect-open');
  const rows = page.locator('[data-testid^="connect-session-"]');
  await expect(rows).toHaveCount(3);
  await expect(rows.last()).toContainText('Stop recording now');
  for (const size of ['100%', '125%']) {
    await page.evaluate(value => { document.documentElement.style.fontSize = value; }, size);
    await expect.poll(() => rows.evaluateAll(elements => elements.every(row =>
      [row, ...row.querySelectorAll('span')].every(el => el.scrollWidth <= el.clientWidth + 1),
    ))).toBe(true);
  }
});
