import { expect, test } from '@playwright/test';
import { login } from './login';

test('a manager reviews one training version and only the owner can approve it', async ({ page }, info) => {
  test.setTimeout(90_000);
  const phone = info.project.name === 'phone';
  await page.setViewportSize(phone ? { width: 393, height: 852 } : { width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const key = phone ? 'daily-summary-handoff' : 'scope-and-checklist';
  const proof = async (scene: string) => {
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.GOV_PROOF) await page.screenshot({ path: `${process.env.GOV_PROOF}/after-${info.project.name}-${scene}.png`, animations: 'disabled' });
  };
  await login(page, 'pm@e2e.test');
  await page.goto('/onboarding/content');
  const item = page.getByTestId('row-content-' + key);
  await expect(item).toBeVisible();
  await proof('list');
  await item.click();
  const review = page.getByTestId('button-mark-reviewed');
  const approve = page.getByTestId('button-owner-approve');
  const status = page.getByTestId('review-status');
  await expect(review).toBeVisible();
  const url = page.url();
  await proof('lesson');
  await page.getByTestId('button-edit-content').click();
  await expect(page.getByTestId('sheet-edit-content')).toBeVisible();
  await proof('edit');
  await page.reload();
  await review.click();
  await expect(status).toContainText('Awaiting owner approval');
  await expect(review).toHaveCount(0);
  await expect(approve).toHaveCount(0);
  if (phone) {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/onboarding/content');
    await expect(item).toContainText('Awaiting owner approval');
    expect(await item.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 393, height: 852 });
  }
  await page.context().clearCookies();
  await login(page, 'admin@e2e.test');
  await page.goto(url);
  await expect(approve).toBeVisible();
  await expect(status).toContainText('Pat Manager');
  await proof('owner');
  await approve.click();
  await page.getByTestId('confirm-owner-approval').click();
  await expect(status).toContainText('Owner approved');
  await expect(status).toContainText('Pat Manager');
  await expect(status).toContainText('Ada Admin');
  await page.reload();
  await expect(status).toContainText('Owner approved');
  await proof('signed');

  await page.getByTestId('button-edit-content').click();
  await page.getByTestId('input-change-note').fill('Clarify the training example');
  await page.locator('#ed-title').fill('Updated example for training');
  await page.getByTestId('button-publish-revision').click();
  await expect(status).toContainText('Proposed');
  await expect(review).toBeVisible();
  await expect(approve).toHaveCount(0);
  await expect(page.getByText(/Version 1 · retired/)).toBeVisible();
  await expect(page.getByText(/Approved by Ada Admin/)).toBeVisible();
});

test('a trainee can check Field Procedures independently of training without exposing an unverified procedure', async ({ page }, info) => {
  await login(page, 'tech@e2e.test');
  await page.route('**/api/onboarding/procedures/*', route => route.fulfill({ json: {
    topic: 'daily_report', title: 'Finish the day', source: 'Notion', status: 'missing',
    reason: 'The field procedure page could not be verified.', checkedAt: '2026-12-18T10:00:00.000Z',
  } }));
  for (const width of info.project.name === 'phone' ? [320, 393] : [820, 1440]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 852 });
    await page.goto('/onboarding/library');
    await expect(page.getByTestId('open-handbook')).toHaveAccessibleName('Field Procedures');
    await page.getByTestId('open-handbook').click();
    await expect(page.getByTestId('sheet-handbook')).toContainText('Field Procedures');
    await page.getByTestId('procedure-daily_report').click();
    const sheet = page.getByTestId('sheet-handbook');
    await expect(sheet.getByTestId('procedure-stop')).toContainText('Ask the owner');
    await expect(sheet).not.toContainText('four questions');
    await expect(sheet.getByText('Approve procedure')).toHaveCount(0);
    expect(await sheet.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
    await sheet.getByRole('button', { name: 'All procedures' }).click();
    await expect(sheet.getByTestId('procedure-equipment')).toBeVisible();
  }
});

test('the owner previews, confirms and can withdraw one field procedure revision', async ({ page }, info) => {
  const phone = info.project.name === 'phone';
  await page.setViewportSize(phone ? { width: 393, height: 852 } : { width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const checkedAt = '2026-12-18T10:00:00.000Z';
  const revision = 'a'.repeat(64);
  const candidate = { editedAt: checkedAt, steps: ['Confirm the drawing with the project manager.'], revision };
  const actions: object[] = [];
  let approved = false;
  let offline = false;
  const id = 'ea54b515-0fcb-4780-b77d-dbe8e04a3fd0';
  await page.route('**/api/onboarding/procedures/kickoff/preview', route => {
    if (offline) return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
    return route.fulfill({ json: {
      procedure: { topic: 'kickoff', title: 'Start a job', source: 'Notion', checkedAt,
        ...(approved ? { ...candidate, status: 'approved', approvedAt: checkedAt }
          : { status: 'unapproved', reason: 'The company owner has not approved this field procedure.' }) },
      review: { decisionId: approved ? id : null, canWithdraw: approved, ...(!approved ? { candidate } : {}) },
    } });
  });
  await page.route('**/api/onboarding/procedures/kickoff/decision', route => {
    const value = route.request().postDataJSON();
    actions.push(value);
    approved = value.action === 'approve';
    return route.fulfill({ json: { approved, decisionId: id, revision } });
  });
  await page.goto('/onboarding/content');
  await expect(page.getByTestId('open-handbook')).toHaveAccessibleName('Field Procedures');
  await page.getByTestId('open-handbook').click();
  await expect(page.getByTestId('sheet-handbook')).toContainText('Field Procedures');
  await page.getByTestId('procedure-kickoff').click();
  const sheet = page.getByTestId('sheet-handbook');
  await expect(sheet).toContainText('Owner preview');
  await expect(sheet).toContainText(candidate.steps[0]!);
  if (process.env.GOV_PROOF) await page.screenshot({ path: `${process.env.GOV_PROOF}/after-${info.project.name}-handbook.png`, animations: 'disabled' });
  await sheet.getByRole('button', { name: 'Approve procedure' }).click();
  expect(actions).toHaveLength(0);
  await sheet.getByRole('button', { name: 'Confirm approval' }).click();
  await expect(sheet).toContainText('Owner approved');
  expect(actions).toEqual([{ action: 'approve', revision, decisionId: null }]);
  await sheet.getByRole('button', { name: 'Withdraw approval' }).click();
  await sheet.getByRole('button', { name: 'Confirm withdrawal' }).click();
  await expect(sheet).toContainText('Owner preview');
  expect(actions[1]).toEqual({ action: 'withdraw', decisionId: id });
  offline = true;
  await sheet.getByRole('button', { name: 'Check again' }).click();
  await expect(sheet).toContainText('Ask the owner');
  await expect(sheet).not.toContainText(candidate.steps[0]!);
});
