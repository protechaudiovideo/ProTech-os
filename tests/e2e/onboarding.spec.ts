// Onboarding in the browser (docs/features/onboarding.md, ONB-xxx), desktop and phone on the same database one after
// the other: a Project Manager assigns Terry the Junior Technician path (People → Assign path); Terry opens My training,
// finishes the next lesson (checklist autosaves), says he can log in to an outside tool, and sends the ride-along
// practical; the manager signs it off from Reviews. On the phone run the path already exists, so it picks up there.
import { expect, test, type Page } from '@playwright/test';
import { PASSWORD } from './users';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

async function logout(page: Page) {
  await page.request.post('/api/auth/logout', { headers: { Origin: new URL(page.url()).origin } });
  await page.context().clearCookies();
}

async function noSideScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test('a manager assigns a path, the technician learns and sends a practical, the manager signs it off', async ({ page }, info) => {
  test.setTimeout(150_000);
  const phone = info.project.name === 'phone';

  // Pat (Project Manager, manage) assigns Terry a path, with Pat as mentor.
  await login(page, 'pm@e2e.test');
  await page.goto('/onboarding/people');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('People');
  await expect(page.getByTestId('group-needs-path').or(page.getByTestId('group-in-training')).first()).toBeVisible();
  const assign = page.getByTestId('group-needs-path').getByRole('button', { name: 'Assign path' });
  if (await assign.count()) {
    await assign.first().click();
    const sheet = page.getByTestId('sheet-assign');
    await expect(sheet).toBeVisible();
    await sheet.getByTestId('select-assign-path').selectOption({ label: 'Junior Technician' });
    const pmOption = await sheet.getByTestId('select-assign-mentor').locator('option', { hasText: 'Pat Manager' }).getAttribute('value');
    await sheet.getByTestId('select-assign-mentor').selectOption(pmOption!);
    await sheet.getByTestId('select-assign-manager').selectOption(pmOption!);
    await sheet.getByTestId('button-assign-save').click();
    await expect(page).toHaveURL(/\/onboarding\/people\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Terry Tech');
  }
  await page.goto('/onboarding/people');
  await expect(page.getByTestId('group-in-training')).toContainText('Terry Tech');
  if (phone) await noSideScroll(page);
  await logout(page);

  // Terry: My training shows one next step; the lesson's checklist must be ticked before it can be done.
  await login(page, 'tech@e2e.test');
  await page.goto('/onboarding');
  await expect(page.getByTestId('tab-onb-home')).toBeVisible();
  await expect(page.getByTestId('tab-onb-people')).toHaveCount(0);
  const next = page.getByTestId('card-next-step');
  await expect(next).toBeVisible();
  const title = (await next.locator('p').nth(1).textContent())!.trim();
  if (phone) await noSideScroll(page);
  await page.getByTestId('button-start-next').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  await expect(page.getByTestId('text-proposed')).toBeVisible();
  const done = page.getByTestId('button-complete-lesson');
  const boxes = page.getByTestId('list-checklist').getByRole('checkbox');
  if (await boxes.count()) {
    await expect(done).toBeDisabled();
    for (let i = 0; i < await boxes.count(); i++) {
      await boxes.nth(i).click();
      await expect(page.getByText('Saved')).toBeVisible();
    }
  }
  if (phone) await noSideScroll(page);
  await done.click();
  await expect(page.getByTestId(/^badge-step-/)).toHaveText('Done');

  // An outside tool: "I can log in" waits for the manager to verify (it is not done by itself).
  await page.goto('/onboarding/tools');
  const tool = page.getByTestId(phone ? 'tool-Slack' : 'tool-Company email (Google Workspace)');
  await tool.getByRole('button').first().click();
  const canLogin = tool.getByRole('button', { name: 'I can log in' });
  if (await canLogin.count()) await canLogin.click();
  await expect(tool.getByText('Waiting to verify')).toBeVisible();
  if (phone) await noSideScroll(page);

  if (!phone) {
    // The ride-along reflection goes to the mentor; sending it never signs it off.
    await page.goto('/onboarding');
    await page.getByTestId('phase-E').click();
    await page.getByTestId('row-step-practical-ride-along').click();
    await page.getByTestId('input-practical-body').fill('Rode along with Jules at the Smith theater: watched the rack dressing and asked about labels.');
    await page.getByTestId('button-send-practical').click();
    await expect(page.getByTestId('badge-step-practical-ride-along')).toHaveText('Waiting for sign-off');
  }
  await logout(page);

  // Pat signs the practical off from Reviews.
  await login(page, 'pm@e2e.test');
  await page.goto('/onboarding/reviews');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Reviews');
  if (!phone) {
    await page.getByTestId('group-review-practicals').getByText('First-week ride-along reflection').click();
    await expect(page.getByTestId(/^rubric-.*-met$/).first()).toBeVisible();
    for (const met of await page.getByTestId(/^rubric-.*-met$/).all()) await met.click();
    await page.getByTestId('input-practical-comments').fill('Good questions, good conduct on site.');
    await page.getByTestId('button-practical-pass').click();
    await expect(page).toHaveURL(/\/onboarding\/people\//);
    await expect(page.getByTestId('person-step-practical-ride-along')).toContainText('Done');
  } else {
    await expect(page.getByText(/says they can log in/).first()).toBeVisible();
    await noSideScroll(page);
  }
});

test('Onboarding sections follow the access level', async ({ page }) => {
  await login(page, 'va@e2e.test');
  expect((await page.request.get('/api/onboarding/me')).status()).toBe(403);
  await logout(page);
  await login(page, 'admin@e2e.test');
  await page.goto('/onboarding/policies');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Policies');
  await expect(page.getByTestId('row-policy-handbook')).toContainText('Text needed');
  await page.goto('/onboarding/content');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Content');
});
