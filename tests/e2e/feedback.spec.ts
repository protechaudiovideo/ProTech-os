import { expect, test } from '@playwright/test';
import { login } from './login';

test('the shared feedback dialog keeps a failed draft and never includes private URL details', async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 320, height: 568 } : { width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await login(page, 'tech@e2e.test');
  await page.goto('/jobs?client=private-example#private-note');
  await expect(page.getByTestId('page-projects')).toBeVisible();

  const trigger = page.getByTestId('button-feedback');
  await expect(trigger).toHaveAccessibleName(/feedback/i);
  const controls = [trigger, page.getByTestId('button-theme'), page.getByTestId('button-notifications')];
  for (const button of controls) await expect(button).toBeInViewport({ ratio: 0.99 });
  const boxes = (await Promise.all(controls.map(button => button.boundingBox()))).sort((a, b) => a!.x - b!.x);
  for (let i = 1; i < boxes.length; i++) {
    expect(boxes[i]!.x).toBeGreaterThanOrEqual(boxes[i - 1]!.x + boxes[i - 1]!.width - 1);
    expect(Math.abs(boxes[i]!.y - boxes[0]!.y)).toBeLessThanOrEqual(1);
  }

  const input = page.getByTestId('input-feedback');
  const submit = page.getByTestId('button-submit-feedback');
  await trigger.press('Enter');
  await expect(input).toHaveAccessibleName(/Projects/);
  await expect(page.getByRole('dialog').getByRole('link', { name: 'View feedback' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(input).toBeInViewport({ ratio: 0.99 });
  await expect(submit).toBeInViewport({ ratio: 0.99 });
  await input.fill('   \n  ');
  await expect(submit).toBeDisabled();

  const message = 'Please add a filter for jobs due this week.';
  await input.fill(message);
  await page.route('**/api/feedback', route => route.fulfill({
    status: 503, json: { error: 'Please try again.' },
  }));
  const response = page.waitForResponse('**/api/feedback');
  await submit.click();
  expect((await response).request().postDataJSON()).toEqual({ message, app: 'Projects' });
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
  await expect(submit).toBeEnabled();
  await expect(input).toHaveValue(message);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test('staff can submit feedback and only administrators can review it', async ({ page, isMobile }, info) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 900 });
  await login(page, 'tech@e2e.test');
  await page.goto('/jobs');
  await expect(page.getByTestId('page-projects')).toBeVisible();
  await page.getByTestId('button-feedback').click();
  const message = `Remember my sort order · ${info.project.name} ${Date.now()}`;
  const input = page.getByTestId('input-feedback');
  await input.fill(message);
  const submitted = page.waitForResponse('**/api/feedback');
  await page.getByTestId('button-submit-feedback').click();
  expect((await submitted).ok()).toBe(true);
  await expect(input).toBeHidden();
  await page.getByTestId('button-feedback').click();
  await expect(input).toHaveValue('');

  await page.goto('/admin/feedback');
  await expect(page.getByTestId('text-not-found')).toBeVisible();
  expect((await page.request.get('/api/admin/feedback')).status()).toBe(403);

  await page.context().clearCookies();
  await login(page, 'admin@e2e.test');
  await page.getByTestId('button-feedback').click();
  await page.getByRole('dialog').getByRole('link', { name: 'View feedback' }).click();
  await expect(page).toHaveURL(/\/admin\/feedback$/);
  const row = page.getByTestId(/^row-feedback-/).filter({ hasText: message });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Terry Tech');
  await expect(row).toContainText('Projects');
  const toggle = row.getByTestId(/^button-review-feedback-/);
  await expect(toggle).toBeInViewport({ ratio: 0.99 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);

  const saved = page.waitForResponse('**/api/admin/feedback/*');
  await toggle.click();
  const result = await saved;
  expect(result.ok()).toBe(true);
  expect(result.request().postDataJSON()).toEqual({ reviewed: true });
  await page.reload();
  await expect(page.getByTestId('tab-pending')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('tab-reviewed').click();
  await expect(row).toBeVisible();
  const reopened = page.waitForResponse('**/api/admin/feedback/*');
  await toggle.click();
  const undo = await reopened;
  expect(undo.ok()).toBe(true);
  expect(undo.request().postDataJSON()).toEqual({ reviewed: false });
});

test('a private reply opens from the bell and a staff answer brings it back for review', async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 320, height: 568 } : { width: 1440, height: 900 });
  const signIn = async (role: string) => {
    await page.context().clearCookies();
    await login(page, role + '@e2e.test');
  };
  await signIn('tech');
  const sent = await page.request.post('/api/feedback', { data: { app: 'Projects', message: 'Keep my room selected.' } });
  expect(sent.ok()).toBe(true);
  const { id } = await sent.json();
  const row = page.getByTestId('row-feedback-' + id);
  const input = page.getByTestId('input-reply');
  const submit = page.getByTestId('send-reply');
  const openNotice = async () => {
    await page.getByTestId('button-notifications').click();
    const link = page.locator('a[href="/feedback/' + id + '"]');
    await expect(link).toHaveCount(1);
    await link.click();
    await expect(input).toBeVisible();
  };
  await page.getByTestId('button-feedback').click();
  await page.getByRole('link', { name: 'My feedback' }).click();
  await row.getByTestId('feedback-open').click();
  await expect(page.getByText('Keep my room selected.', {exact: true})).toBeVisible();
  await expect(input).toHaveCount(0);
  const back = page.getByRole('button', { name: 'Go back', exact: true });
  await back.click();
  await expect(row).toBeVisible();
  await back.click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();

  await signIn('admin');
  await page.goto('/admin/feedback');
  const review = row.getByTestId('button-review-feedback-' + id);
  await review.click();
  await expect(row).toHaveCount(0);
  await page.getByTestId('tab-reviewed').click();
  await expect(review).toHaveAccessibleName(/Reopen/);
  await row.getByTestId('feedback-open').click();
  await expect(submit).toBeDisabled();
  const question = 'Which room did you select?';
  await input.fill(question);
  // Deliver the reply but simulate a lost response. A retry must reuse its ID.
  await page.route('**/api/feedback/' + id + '/replies', async route => {
    expect((await route.fetch()).ok()).toBe(true);
    await route.fulfill({ status: 503, json: {error: 'Connection interrupted'} });
  }, { times: 1 });
  await submit.click();
  await expect(page.getByRole('alert').filter({hasText:/confirm delivery/})).toBeVisible();
  await expect(input).toHaveValue(question);
  await submit.click();
  await expect(input).toHaveValue('');
  await expect(page.getByText(question, {exact: true})).toHaveCount(1);
  await page.getByRole('link', { name: 'All feedback' }).click();
  await page.getByTestId('tab-reviewed').click();
  await expect(review).toHaveAccessibleName(/Reopen/);

  await signIn('tech');
  await openNotice();
  await expect(page.getByText(question, {exact: true})).toHaveCount(1);
  await back.click();
  await expect(page).toHaveURL(/\/notifications$/);
  await openNotice();
  await input.fill('Basement Rack');
  await submit.click();
  await expect(input).toHaveValue('');
  await expect(page.getByText('Basement Rack', {exact: true})).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);

  await signIn('admin');
  await openNotice();
  await expect(page.getByText('Basement Rack', {exact: true})).toBeVisible();
  await page.getByRole('link', { name: 'All feedback' }).click();
  await expect(row.getByTestId('feedback-open')).toContainText('2 replies');
  await expect(review).toHaveAccessibleName(/Mark reviewed/);
});

test('admin feedback keeps the author and timestamp readable on narrow phones', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await login(page, 'admin@e2e.test');
  const authorName = 'Alexandra Richardson';
  await page.route('**/api/admin/feedback?*', route => route.fulfill({ json: {
    total: 1, unreviewed: 1, items: [{
      id: 'sample', authorName, app: 'Projects', message: 'Filter by room?',
      reviewed: false, replyCount: 15, createdAt: '2026-12-28T16:22:00Z',
    }],
  } }));
  await page.goto('/admin/feedback');
  const row = page.getByTestId('row-feedback-sample');
  const name = row.getByText(authorName);
  await expect(name).toBeVisible();
  expect(await name.evaluate(el => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight))).toBeLessThanOrEqual(1);
  const time = await row.locator('time').boundingBox();
  const reply = await row.getByRole('button', { name: /Mark reviewed/ }).boundingBox();
  expect(reply!.y).toBeGreaterThanOrEqual(time!.y + time!.height);
  await expect(row.getByRole('button', { name: /Mark reviewed/ })).toBeInViewport({ ratio: 0.99 });
});

test('review tabs search matching requests and group by activity rather than submission', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const items = [
    { id: 'recent', reviewed: false, app: 'Projects', message: 'Remember this room', replyCount: 2,
      authorName: 'Lee', latestReplyByAuthor: true, createdAt: yesterday.toISOString(), activityAt: today.toISOString() },
    { id: 'older', reviewed: false, app: 'Photos', message: 'Sort by room', replyCount: 0,
      authorName: 'Sam', createdAt: yesterday.toISOString(), activityAt: yesterday.toISOString() },
    { id: 'done', reviewed: true, app: 'Projects', message: 'Add room list', replyCount: 0,
      authorName: 'Lee', createdAt: yesterday.toISOString(), activityAt: yesterday.toISOString() },
  ];
  await page.route('**/api/admin/feedback?*', route => {
    const params = new URL(route.request().url()).searchParams;
    const matches = items.filter(item => item.app.includes(params.get('search') || ''));
    return route.fulfill({ json: { total: matches.length, unreviewed: matches.filter(i => !i.reviewed).length,
      items: matches.filter(i => String(i.reviewed) === params.get('reviewed')) } });
  });
  await page.goto('/admin/feedback');
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Yesterday' })).toBeVisible();
  await expect(page.getByTestId('row-feedback-recent')).toContainText('New reply');
  const search = page.getByRole('searchbox', { name: 'Search feedback' });
  await search.fill('Projects');
  await expect(page.getByTestId('tab-pending')).toContainText('1');
  await expect(page.getByTestId('row-feedback-older')).toHaveCount(0);
  await expect(search).toBeFocused();
  await page.getByTestId('tab-reviewed').click();
  await expect(page.getByTestId('row-feedback-done')).toBeVisible();
  await expect(search).toHaveValue('Projects');
  await search.fill('missing');
  await expect(page.getByText('No matches in this tab')).toBeVisible();
  await search.clear();
  await expect(page.getByTestId('row-feedback-done')).toBeVisible();
});

test('clearing an unmatched bug search keeps the Bugs filter and restores its results', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.route('**/api/admin/feedback?*', route => {
    const params = new URL(route.request().url()).searchParams;
    const items = params.get('kind') === 'bug' && !params.get('search') ? [{
      id: 'sample', authorName: 'Terry', app: 'Floor Plan Design', message: 'The legend is missing.',
      bug: { status: 'held' }, reviewed: false, replyCount: 0, createdAt: '2026-12-28T16:22:00Z',
    }] : [];
    return route.fulfill({ json: { total: items.length, unreviewed: items.length, items } });
  });
  await page.goto('/admin/feedback?kind=bug');
  const row = page.getByTestId('row-feedback-sample');
  await expect(row).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Search feedback' });
  await search.fill('Video');
  await expect(page.getByText('No matches in this tab')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filter', exact: true }).click();
  await expect(search).toHaveValue('');
  await expect(page.getByTestId('filter-bugs')).toHaveAttribute('aria-pressed', 'true');
  await expect(row).toBeVisible();
});
