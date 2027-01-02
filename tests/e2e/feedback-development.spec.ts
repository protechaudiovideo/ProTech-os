import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

const admin = 'admin@e2e.test';
const endpoint = '/api/admin/feedback-development';

// Only use the isolated Playwright server and fixture owner. No real runner,
// client message, Codex completion, Git push or external delivery belongs here.
async function localWorker(page: Page) {
  expect(new URL(page.url()).hostname).toBe('127.0.0.1');
  const me = await (await page.request.get('/api/auth/me')).json();
  expect(me.email).toBe(admin);
  const minted = await page.request.post('/api/admin/tokens', {
    data: { userId: me.id, name: 'Codex · ProTech OS', scopes: ['core:read'] },
  });
  expect(minted.ok()).toBe(true);
  const { id, token } = await minted.json();
  async function tool(name: string, data: object) {
    const result = await page.request.post('/api/agent/tools/development_' + name, {
      headers: { Authorization: 'Bearer ' + token }, data,
    });
    expect(result.ok()).toBe(true);
    return (await result.json()).result;
  }
  return {
    claim: async () => (await tool('claim', { workerId: randomUUID() })).job,
    report: (job: { id: string; lease: string }, update: object) => tool('report', { id: job.id, lease: job.lease, ...update }),
    revoke: async () => expect((await page.request.post('/api/admin/tokens/' + id + '/revoke')).ok()).toBe(true),
  };
}

test('owner creates one feature, reviews the plan and explicitly authorizes a build', async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 900 });
  await login(page, admin);
  const worker = await localWorker(page);
  try {
    await page.goto('/admin/feedback');
    const create = page.getByTestId('development-create');
    const confirm = page.getByTestId('development-confirm');
    const dialog = page.getByRole('dialog');
    const status = page.getByTestId('development-panel').getByTestId('development-status').first();
    await expect(create).toHaveAccessibleName('New request');
    await expect(create).toBeInViewport();
    await create.focus();
    await create.press('Enter');
    await expect(confirm).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(create).toBeFocused();
    await create.click();
    const idea = 'Keep my last room filter ' + randomUUID();
    await dialog.getByLabel('App (optional)').fill('Projects');
    await dialog.getByLabel('What should change?').fill(idea);
    // A successful insert with a lost response must be safe to retry.
    await page.route('**' + endpoint, async route => {
      expect((await route.fetch()).ok()).toBe(true);
      await route.fulfill({ status: 503, json: { error: 'Simulated interruption' } });
    }, { times: 1 });
    await confirm.click();
    await expect(dialog.getByRole('alert')).toContainText('Try again');
    await expect(dialog.getByLabel('What should change?')).toHaveValue(idea);
    await confirm.click();
    await expect(page).toHaveURL(/\/feedback\/[0-9a-f-]{36}$/);
    const id = page.url().split('/').pop()!;
    await expect(page.getByText(idea, { exact: true })).toBeVisible();
    const inbox = (await (await page.request.get('/api/admin/feedback')).json()).items;
    expect(inbox.filter((n: { message: string }) => n.message === idea)).toHaveLength(1);
    const build = page.getByTestId('development-build');
    await build.click();
    await expect(dialog).toContainText('go live automatically');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    expect(await worker.claim()).toBeNull();
    await page.getByTestId('development-plan').click();
    await dialog.getByLabel('Instructions for Codex').fill('Check mobile layout.');
    await confirm.click();
    await expect(status).toHaveText('Queued');
    await expect(build).toHaveCount(0);
    const plan = await worker.claim();
    expect(plan.kind).toBe('plan');
    expect(plan.instructions).toBe('Check mobile layout.');
    const summary = 'Remember the last room per user.';
    const threadId = randomUUID();
    await worker.report(plan, { status: 'planned', summary, threadId });
    await expect(status).toHaveText('Plan ready', { timeout: 12_000 });
    await expect(page.getByText(summary, { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open in Codex' })).toHaveAttribute('href', 'codex://threads/' + threadId);
    if (isMobile) {
      // In the signed app the embedded browser cannot launch Mac-only schemes.
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'userAgent', { value: navigator.userAgent + ' ProTechOS-iPhone/1.0' });
        Object.defineProperty(navigator, 'clipboard', { value: undefined });
      });
      await page.reload();
      const copy = page.getByRole('button', { name: 'Copy Codex link' });
      await expect(copy).toHaveText('Copy Codex link');
      await expect(page.getByRole('link', { name: 'Open in Codex' })).toHaveCount(0);
      await copy.click();
      await expect(dialog.getByRole('textbox')).toHaveValue('codex://threads/' + threadId);
      await dialog.getByRole('button', { name: 'Done' }).click();
    }
    await page.getByRole('link', { name: 'All feedback' }).click();
    const row = page.getByTestId('row-feedback-' + id);
    const quick = row.getByRole('button', { name: 'Approve & build' });
    await expect(quick).toBeInViewport();
    await quick.focus();
    await quick.press('Enter');
    await expect(dialog).toContainText(idea);
    await expect(dialog).toContainText(summary);
    await expect(dialog).toContainText('latest plan is included');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    expect(await worker.claim()).toBeNull();
    await quick.click();
    await dialog.getByLabel('Instructions for Codex').fill('Keep this per project.');
    await confirm.click();
    await expect(row).toHaveCount(0);
    await page.getByTestId('tab-reviewed').click();
    await expect(row.getByTestId('development-status')).toHaveText('Queued');
    await expect(quick).toHaveCount(0);
    await expect(page).toHaveURL(/\/admin\/feedback$/);
    const implementation = await worker.claim();
    expect(implementation.kind).toBe('build');
    expect(implementation.plan).toBe(summary);
    expect(implementation.instructions).toBe('Keep this per project.');
    await worker.report(implementation, { status: 'testing', threadId: randomUUID() });
    await page.goto('/feedback/' + id);
    await expect(status).toHaveText('Testing');
    await expect(build).toHaveCount(0);
    await worker.report(implementation, { status: 'blocked', summary: 'Which projects should save this setting?' });
    await page.reload();
    await expect(status).toHaveText('Needs input');
    await page.getByText('Previous decisions (1)').click();
    await expect(page.getByText(summary, { exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'All feedback' }).click();
    await expect(row.getByTestId('development-status')).toHaveText('Needs input');
    await row.getByTestId('feedback-open').click();
    await page.getByTestId('development-decline').click();
    await confirm.click();
    await expect(status).toHaveText('Declined');
    await page.getByRole('link', { name: 'All feedback' }).click();
    await expect(row).toHaveCount(0);
    await page.getByTestId('tab-reviewed').click();
    await expect(row.getByTestId('development-status')).toHaveText('Declined');
    await expect(quick).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  } finally {
    await worker.revoke();
  }
});

test('only the owner sees decisions and a new reply stops an outdated approval', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await login(page, 'tech@e2e.test');
  const sent = await page.request.post('/api/feedback', { data: { app: 'Photos', message: 'Show all rooms.' } });
  const { id } = await sent.json();
  await page.goto('/feedback/' + id);
  await expect(page.getByText('Show all rooms.', { exact: true })).toBeVisible();
  await expect(page.getByTestId('development-panel')).toHaveCount(0);
  await expect(page.getByTestId('development-create')).toHaveCount(0);
  await page.context().clearCookies();
  await login(page, admin);
  const worker = await localWorker(page);
  try {
    await page.goto('/feedback/' + id);
    const build = page.getByTestId('development-build');
    const dialog = page.getByRole('dialog');
    const confirm = page.getByTestId('development-confirm');
    await expect(build).toBeInViewport();
    await build.click();
    const instructions = dialog.getByLabel('Instructions for Codex');
    await instructions.fill('Keep permissions.');
    const response = await page.request.post('/api/feedback/' + id + '/replies',
      { data: { message: 'Check the new reply.', clientId: randomUUID() } });
    expect(response.ok()).toBe(true);
    const conflict = page.waitForResponse(r => r.url().endsWith(endpoint) && r.status() === 409);
    await confirm.click();
    await conflict;
    await expect(dialog.getByRole('alert')).toContainText('review');
    await expect(confirm).toBeDisabled();
    await expect(instructions).toHaveValue('Keep permissions.');
    await page.keyboard.press('Escape');
    await expect(page.getByText('Check the new reply.', { exact: true })).toBeVisible();
    expect(await worker.claim()).toBeNull();
    await expect(build).toBeEnabled();
    await page.getByRole('link', { name: 'All feedback' }).click();
    const row = page.getByTestId('row-feedback-' + id);
    await row.getByTestId('development-build').click();
    await expect(dialog).toContainText('Check the new reply.');
    await confirm.click();
    await expect(row).toHaveCount(0);
    await page.getByTestId('tab-reviewed').click();
    await expect(row.getByTestId('development-status')).toHaveText('Queued');
    const job = await worker.claim();
    expect(job.replies).toEqual(['Check the new reply.']);
    await worker.report(job, { status: 'blocked', summary: 'Private owner details.' });
    // Another administrator can reply but cannot read a plan or approve.
    await page.route('**' + endpoint + '**', route => route.fulfill({ json: { owner: false, connected: false, items: {} } }));
    await page.goto('/feedback/' + id);
    await expect(page.getByTestId('input-reply')).toBeVisible();
    await expect(page.getByTestId('development-panel')).toHaveCount(0);
    await page.goto('/admin/feedback');
    await expect(page.getByTestId('row-feedback-' + id)).toBeVisible();
    await expect(page.getByTestId('development-create')).toHaveCount(0);
    await expect(build).toHaveCount(0);
    await expect(page.getByText('Private owner details.')).toHaveCount(0);
  } finally {
    await worker.revoke();
  }
});

test('a verified release takes precedence over earlier Codex notes', async ({ page }) => {
  await login(page, admin);
  const sent = await page.request.post('/api/feedback', { data: { app: 'Floor plans', message: 'Add wireless speakers.' } });
  expect(sent.status()).toBe(201);
  const { id } = await sent.json();
  // Only the read side of the isolated dashboard gets a sample receipt. No real deployment.
  const job = {
    id: randomUUID(), kind: 'build', status: 'live', threadId: randomUUID(), updatedAt: new Date().toISOString(),
    demoSha: 'a'.repeat(40), productionSha: 'b'.repeat(40), instructions: '', snapshotReplyCount: 0,
    summary: 'Added speakers. Test execution is pending.',
  };
  await page.route('**' + endpoint + '?*', route => route.fulfill({ json: {
    owner: true, connected: true, items: { [id]: { revision: 'v1', replyCount: 0, latest: job, history: [job] } },
  } }));
  await page.goto('/feedback/' + id);
  const panel = page.getByTestId('development-panel');
  await expect(panel.getByText('Release checks passed. Verified in production.')).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Production commit' })).toHaveAttribute('href',
    'https://github.com/protechaudiovideo/ProTech-os/commit/' + job.productionSha);
  await expect(panel.getByTestId('development-build')).toHaveCount(0);
  await expect(panel.getByText(job.summary)).toBeHidden();
  const notes = panel.getByText('Codex notes before testing');
  await notes.click();
  await expect(panel.getByText(job.summary)).toBeVisible();
  await notes.click();
  await expect(panel.getByText(job.summary)).toBeHidden();
});
