import { openSection } from './nav';
import { expect, test } from '@playwright/test';
import { login } from './login';

test('one meeting review links its proposal and evidence, keeps client work separate and records only a review', async ({ page, isMobile }) => {
  await page.setViewportSize({ width: isMobile ? 393 : 1440, height: 852 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const group = 'Morgan Residence';
  const path = '/proposals/quotes/qt_sample';
  const evidenceUrl = 'https://app.fireflies.ai/view/EXAMPLE';
  const review = {
    id: 'revision', status: 'open', group, createdAt: new Date(Date.now() - 3600000).toISOString(), evidenceUrl,
    title: 'Review the updated proposal', body: 'A private revision is ready. Nothing has been sent.',
    meeting: { lane: 'decision', meetingId: 'EXAMPLE', path, actions: ['Added a patio speaker', 'Updated installation labor'] },
  };
  const waiting = {
    ...review, id: 'waiting', status: 'answered', title: 'Confirm patio finish', body: 'Patio speakers',
    meeting: { lane: 'waiting', meetingId: 'EXAMPLE', actions: ['Confirm patio finish'] },
  };
  const activity = {
    ...review, id: 'activity', status: 'answered', title: 'Updated the proposal', body: null,
    meeting: { ...review.meeting, lane: 'activity', actions: [...review.meeting.actions, 'Checked rack space', 'Checked available power'] },
  };
  const answers: unknown[] = [];
  await page.route('**/api/inbox/count', route => route.fulfill({ json: { open: answers.length ? 0 : 1 } }));
  await page.route(/\/api\/inbox(\?.*)?$/, route => {
    const lane = new URL(route.request().url()).searchParams.get('lane');
    const items = lane === 'waiting' ? [waiting] : lane === 'activity' ? [activity] : answers.length ? [] : [review];
    return route.fulfill({ json: { items, groups: [{ group, items }], open: answers.length ? 0 : 1 } });
  });
  await page.route('**/api/inbox/revision/answer', route => {
    answers.push(route.request().postDataJSON());
    return route.fulfill({ json: { item: { ...review, status: 'answered' }, already: false } });
  });
  await page.goto('/inbox');
  const card = page.getByTestId('inbox-item-revision');
  await expect(card.getByRole('link', { name: 'Review proposal' })).toHaveAttribute('href', path);
  await expect(card.getByRole('link', { name: 'View meeting' })).toHaveAttribute('href', evidenceUrl);
  await expect(card.getByRole('button')).toHaveCount(1);
  await expect(card.getByRole('textbox')).toHaveCount(0);
  await expect(card.getByText('Added a patio speaker')).toBeVisible();
  await expect(page.getByText('Confirm patio finish')).toHaveCount(0);
  await openSection(page, 'tab-inbox-waiting');
  await expect(page.getByText('Confirm patio finish')).toBeVisible();
  await expect(page.getByTestId('inbox-item-waiting').getByRole('button')).toHaveCount(0);
  await openSection(page, 'tab-inbox-answered');
  const progress = page.getByTestId('inbox-item-activity');
  await progress.getByRole('button', { name: 'Show 1 more' }).click();
  await expect(progress.getByText('Checked available power')).toBeVisible();
  await expect(progress.getByRole('button', { name: 'Mark reviewed' })).toHaveCount(0);
  await page.goBack();
  await expect(page.getByTestId('tab-inbox-waiting')).toHaveAttribute('aria-current', 'page');
  await page.setViewportSize({ width: isMobile ? 320 : 820, height: 780 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await openSection(page, 'tab-inbox-open');
  await expect(card).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  expect(answers).toEqual([]);
  await card.getByRole('button', { name: 'Mark reviewed' }).click();
  await expect(page.getByTestId('text-inbox-empty')).toBeVisible();
  expect(answers).toEqual([{ answer: 'Reviewed' }]);
});

test('read-only Inbox access keeps the evidence but cannot review or open a restricted quote', async ({ page, isMobile }) => {
  await page.setViewportSize({ width: isMobile ? 320 : 820, height: 780 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  // Default field roles have no Inbox. Simulate the optional view-only grant without touching a role.
  await login(page, 'tech@e2e.test');
  await page.route('**/api/auth/state', async route => {
    const response = await route.fetch();
    const state = await response.json();
    state.user.access.missioncontrol = 'view';
    await route.fulfill({ response, json: state });
  });
  const group = 'Morgan Residence';
  const items = [{
    id: 'private', status: 'open', group, createdAt: new Date().toISOString(), title: 'Meeting review',
    evidenceUrl: 'https://app.fireflies.ai/view/EXAMPLE',
    meeting: { lane: 'decision', meetingId: 'EXAMPLE', path: '/proposals/quotes/qt_sample', actions: ['A'.repeat(200)] },
  }];
  await page.route('**/api/inbox', route => route.fulfill({ json: { items, groups: [{ group, items }], open: 1 } }));
  await page.goto('/inbox');
  const card = page.getByTestId('inbox-item-private');
  await expect(card.getByRole('link', { name: 'View meeting' })).toBeVisible();
  await expect(card.getByRole('link')).toHaveCount(1);
  await expect(card.getByRole('button')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test('technical evidence is linked separately from open questions, with no extra confirmations', async ({ page, isMobile }, info) => {
  await page.setViewportSize({ width: isMobile ? 393 : 1440, height: 852 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const group = 'Morgan Residence';
  const source = 'https://docs.example.com/projectors/series/reference/installation/throw-distance-guide.pdf';
  const question = 'Measure the distance from the lens to the screen.';
  const finding = 'Engineering · Projector placement — Check the throw chart for the selected screen size. ' + source;
  const items = [{
    id: 'evidence', group, status: 'open', title: 'Review theater installation',
    body: 'A private revision is ready. Nothing has been sent.',
    createdAt: new Date(Date.now() - 3600000).toISOString(), evidenceUrl: 'https://app.fireflies.ai/view/EXAMPLE',
    meeting: { lane: 'decision', path: '/proposals/quotes/qt_sample', meetingId: 'EXAMPLE',
      actions: ['Added a ceiling mount', finding, question], review: [question] },
  }];
  await page.route('**/api/inbox/count', route => route.fulfill({ json: { open: 1 } }));
  await page.route('**/api/inbox', route => route.fulfill({ json: { items, groups: [{ group, items }], open: 1 } }));
  await page.goto('/inbox');
  const card = page.getByTestId('inbox-item-evidence');
  await expect(card.getByText(question, { exact: false })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  if (process.env.INBOX_PROOF) {
    console.log(info.project.name, await card.boundingBox());
    await page.screenshot({ path: process.env.INBOX_PROOF + '/' + info.project.name + '-' + process.env.PROOF_STAGE + '.png', animations: 'disabled' });
  }
  const link = card.getByRole('link', { name: 'Source · docs.example.com' });
  await expect(link).toHaveAttribute('href', source);
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(card.getByText(question, { exact: false })).toHaveCount(1);
  await expect(card.getByText('Needs review')).toBeVisible();
  await expect(card.getByText(source, { exact: false })).toHaveCount(0);
  await page.setViewportSize({ width: isMobile ? 320 : 820, height: 780 });
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  items[0]!.meeting.actions = [question, question, 'Engineering · Bogus https://docs.example.com@untrusted.test/', 'Engineering · Unsafe javascript:alert(1)'];
  await page.reload();
  await expect(card.getByText('Engineering · Bogus', { exact: false })).toBeVisible();
  await expect(card.getByText(question, { exact: false })).toHaveCount(1);
  await expect(card.getByRole('link', { name: /^Source/ })).toHaveCount(0);
});

test('a saved reply shows the webhook receipt separately from any action, only on Mission Control answers', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const group = 'Morgan Residence';
  const first = {
    id: 'choice', group, source: 'missioncontrol', type: 'decision', typeLabel: 'Decision', status: 'answered', statusLabel: 'Answered',
    title: 'Patio speakers', options: ['Black', 'White'], answer: 'Black', createdAt: new Date().toISOString(), delivery: 'uncertain',
  };
  const activity = [
    first, { ...first, id: 'paused', delivery: 'held' }, { ...first, id: 'ack', delivery: 'acknowledged' },
    { ...first, id: 'blocked', delivery: 'not_sent' }, { ...first, id: 'chat', delivery: undefined },
    { ...first, id: 'approval', type: 'payment_run', status: 'approved', statusLabel: 'Approved', delivery: undefined },
  ];
  let writes = 0;
  await page.route(/\/api\/inbox(\?.*)?$/, route => {
    const items = route.request().url().includes('activity') ? activity : writes ? [] : [{ ...first, status: 'open', answer: null, delivery: undefined }];
    return route.fulfill({ json: { items, groups: [{ group, items }], open: writes ? 0 : 1 } });
  });
  await page.route('**/api/inbox/choice/answer', route => {
    writes++;
    return route.fulfill({ json: { already: false, item: first } });
  });
  await page.goto('/inbox');
  await page.getByTestId('button-answer-choice-0').click();
  await expect(page.getByText('Saved here · delivery unconfirmed').first()).toBeVisible();
  await page.goto('/inbox/answered');
  for (const [id, text] of [
    ['choice', 'Saved here · delivery unconfirmed'], ['paused', 'Saved here · delivery paused'],
    ['ack', 'Delivery accepted · follow-up unconfirmed'], ['blocked', 'Saved here · not sent'],
  ]) {
    await expect(page.getByTestId(`receipt-inbox-${id}`)).toHaveText(text);
    await expect(page.getByTestId(`inbox-item-${id}`).getByRole('button')).toHaveCount(0);
  }
  await expect(page.getByTestId('receipt-inbox-chat')).toHaveCount(0);
  await expect(page.getByTestId('receipt-inbox-approval')).toHaveCount(0);
  await expect(page.getByTestId('status-inbox-approval')).toHaveText('Approved');
  expect(writes).toBe(1);
});

test('owner-only decisions show the saved answer and outstanding destinations separately', async ({page}) => {
  await login(page, 'admin@e2e.test');
  const group = 'Patio';
  const item = {
    id:'one', group, source:'owner-register', type:'decision', typeLabel:'Decision', status:'open', statusLabel:'Waiting',
    title:'Speaker finish', body:'Which finish?', options:['White','Black'], ownerFollowUp:['register','project'],
    questionVersion:'a'.repeat(64), createdAt:new Date().toISOString(),
  };
  const settled = {...item,status:'answered',statusLabel:'Answered',answer:'White',ownerFollowUp:['project']};
  let hit = 0;
  await page.route(/\/api\/inbox(\?.*)?$/, route=>{
    const items = route.request().url().includes('activity') ? [settled] : hit ? [] : [item];
    return route.fulfill({json:{items,groups:items.length?[{group,items}]:[],open:hit?0:1}});
  });
  await page.route('**/api/inbox/one/answer',route=>{
    hit++;
    expect(route.request().postDataJSON()).toEqual({answer:'White',questionVersion:item.questionVersion});
    return route.fulfill({json:{already:false,item:settled}});
  });
  await page.goto('/inbox');
  await expect(page.getByText('Private · Saves your decision here.')).toBeVisible();
  await page.getByTestId('button-answer-one-0').click();
  await expect(page.getByText('Check project').first()).toBeVisible();
  await page.goto('/inbox/answered');
  await expect(page.getByTestId('receipt-inbox-one')).toHaveText('Check project');
  await expect(page.getByTestId('inbox-item-one').getByRole('button')).toHaveCount(0);
  expect(hit).toBe(1);
});

test('a private write-in keeps the full prompt, privacy note and draft on a rejected save', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const group = 'Sample residence';
  const body = 'Which room should the team start in? ' + 'Check the drawing. '.repeat(27) + 'Confirm the date first.';
  const item = {
    id: 'note', group, source: 'owner-register', type: 'decision', typeLabel: 'Decision',
    title: 'Walkthrough', status: 'open', statusLabel: 'Waiting', options: [], body,
    questionVersion: 'b'.repeat(64), ownerFollowUp: ['register'], createdAt: new Date().toISOString(),
  };
  const answer = 'First floor after the walkthrough.';
  const requests: unknown[] = [];
  let saved = false;
  await page.route(/\/api\/inbox(\?.*)?$/, route => {
    const items = saved ? [] : [item];
    return route.fulfill({ json: { items, groups: saved ? [] : [{ group, items }], open: items.length } });
  });
  await page.route('**/api/inbox/note/answer', route => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) return route.fulfill({ status: 400, json: { message: 'Review your answer.' } });
    saved = true;
    return route.fulfill({ json: { already: false, item: { ...item, status: 'answered', answer } } });
  });
  await page.goto('/inbox');
  const card = page.getByTestId('inbox-item-note');
  await expect(card.getByText('Private · Saves your decision here.')).toBeVisible();
  await expect(card.locator('[data-testid^="button-answer-"]')).toHaveCount(0);
  const more = card.getByRole('button', { name: 'More' });
  await more.click();
  await expect(card.getByText(body)).toBeVisible();
  const input = card.getByLabel('Your answer');
  const save = card.getByRole('button', { name: 'Save answer' });
  await input.fill(' ');
  await expect(save).toBeDisabled();
  await input.fill(answer);
  await input.press('Enter');
  await expect(page.getByText('Not saved', { exact: true })).toBeVisible();
  await expect(input).toHaveValue(answer);
  await save.click();
  await expect(page.getByTestId('text-inbox-empty')).toBeVisible();
  expect(requests).toEqual(Array(2).fill({ answer, questionVersion: item.questionVersion }));
});
