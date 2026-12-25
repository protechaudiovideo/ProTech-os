// Onboarding in the browser (docs/features/onboarding.md, ONB-xxx), desktop and phone on the same database one after
// the other: a Project Manager assigns Terry the Junior Technician path (People → Assign path); Terry opens My training,
// finishes the next lesson (checklist autosaves), says he can log in to an outside tool, and sends the ride-along
// practical; the manager signs it off from Reviews. On the phone run the path already exists, so it picks up there.
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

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
  await expect(page.getByTestId('text-page-title')).toHaveText('People');
  // Other fixtures can add technicians who still need a path after Terry has started.
  const terry = page.getByText('Terry Tech', { exact: true });
  const waiting = page.getByTestId('group-needs-path').getByRole('listitem').filter({ has: terry });
  const training = page.getByTestId('group-in-training').getByRole('listitem').filter({ has: terry });
  await expect(waiting.or(training)).toBeVisible();
  if (await waiting.isVisible()) {
    await waiting.getByRole('button', { name: 'Assign path' }).click();
    const sheet = page.getByTestId('sheet-assign');
    await expect(sheet).toContainText('Assign a path to Terry Tech');
    await sheet.getByTestId('select-assign-path').selectOption({ label: 'Junior Technician' });
    await sheet.getByTestId('select-assign-mentor').selectOption({ label: 'Pat Manager' });
    await sheet.getByTestId('select-assign-manager').selectOption({ label: 'Pat Manager' });
    await sheet.getByTestId('button-assign-save').click();
    await expect(page).toHaveURL(/\/onboarding\/people\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId('text-page-title')).toHaveText('Terry Tech');
  }
  await page.goto('/onboarding/people');
  await expect(training).toContainText('Junior Technician');
  if (phone) await noSideScroll(page);
  await logout(page);

  // Terry: My training shows one next step; the lesson's checklist must be ticked before it can be done.
  await login(page, 'tech@e2e.test');
  await page.goto('/onboarding');
  await expect(page.getByTestId('tab-onb-home')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('tab-onb-people')).toHaveCount(0);
  const next = page.getByTestId('card-next-step');
  await expect(next).toBeVisible();
  const title = (await next.locator('p').nth(1).textContent())!.trim();
  if (phone) await noSideScroll(page);
  await page.getByTestId('button-start-next').click();
  await expect(page.getByTestId('text-page-title')).toHaveText(title);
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
  await expect(page.getByTestId('text-page-title')).toHaveText('Reviews');
  if (!phone) {
    await page.getByTestId('group-review-practicals').getByRole('link', { name: /First-week ride-along reflection.*Terry Tech/ }).click();
    await expect(page.getByTestId(/^rubric-.*-met$/).first()).toBeVisible();
    for (const met of await page.getByTestId(/^rubric-.*-met$/).all()) await met.click();
    await page.getByTestId('input-practical-comments').fill('Good questions, good conduct on site.');
    await page.getByTestId('button-practical-pass').click();
    await expect(page).toHaveURL(/\/onboarding\/people\//);
    await expect(page.getByTestId('person-step-practical-ride-along')).toContainText('Done');
  } else {
    await expect(page.getByRole('link', { name: /Slack.*Terry Tech · says they can log in/ })).toBeVisible();
    await noSideScroll(page);
  }
});

test('Onboarding sections follow the access level', async ({ page }) => {
  await login(page, 'va@e2e.test');
  expect((await page.request.get('/api/onboarding/me')).status()).toBe(403);
  await logout(page);
  await login(page, 'admin@e2e.test');
  await page.goto('/onboarding/policies');
  await expect(page.getByTestId('text-page-title')).toHaveText('Policies');
  await expect(page.getByTestId('row-policy-handbook')).toContainText('Text needed');
  await page.goto('/onboarding/content');
  await expect(page.getByTestId('text-page-title')).toHaveText('Content');
});

test.describe('Onboarding keyboard', () => {
  test.use({ serviceWorkers: 'block' });

  test('onboarding choices support arrows without submitting or changing multiple answers', async ({ page }) => {
    await login(page, 'tech@e2e.test');
    const origin = new URL(page.url()).origin;
    await page.route('**/*', route => {
      const request = route.request();
      return request.method() === 'GET' && new URL(request.url()).origin === origin ? route.continue() : route.abort();
    });
    const id = '8ec27e65-b1ba-4022-825f-25638775eca4';
    const path = '/onboarding/step/' + id;
    const api = '**/api/onboarding/steps/' + id;
    const step = { id, title: 'Handoff', actionable: true, done: false, itemKey: 'handoff' };
    const options = [{ id: 'a', text: 'Start the next job' }, { id: 'b', text: 'Review the work' }];
    let practice = true;
    await page.route(api, route => route.fulfill({ json: practice ? {
      step: { ...step, kind: 'simulation' }, progress: { data: {} },
      content: { ownerApproved: true, steps: [{ id: 'first', title: 'On site', md: 'Installation is complete.', question: { prompt: 'What comes next?', options } }] },
    } : {
      step: { ...step, kind: 'quiz' },
      questions: [
        { id: 'handoff', prompt: 'What comes next?', options, multi: false },
        { id: 'report', prompt: 'What should be recorded?', multi: true, options: [{ id: 'a', text: 'Progress' }, { id: 'b', text: 'Open issues' }] },
      ],
    } }));
    // Keep grading local to this browser and verify the answer IDs the service would receive.
    const attempts: Record<string, string[]>[] = [];
    await page.route(api + '/quiz', route => {
      attempts.push(route.request().postDataJSON().answers);
      return route.fulfill({ json: { scorePercent: 0, passMark: 80, passed: false, criticalMissed: false, feedback: [
        { questionId: 'handoff', correct: false, correctOptionIds: ['b'], explanation: 'Review the work together.' },
        { questionId: 'report', correct: false, correctOptionIds: ['a', 'b'], explanation: 'Include both.' },
      ] } });
    });
    const move = async (key: string, target: string) => {
      await page.keyboard.down(key);
      try {
        await expect(page.getByTestId(target)).toBeFocused();
        await expect(page.getByTestId(target)).toBeChecked();
      } finally { await page.keyboard.up(key); }
    };

    await page.goto('/onboarding/help/new');
    await page.getByTestId('help-cat-Field').focus();
    await move('ArrowRight', 'help-cat-Private');
    await expect(page.getByText('Private: only your manager sees it.')).toBeVisible();
    await page.goto(path);
    await page.getByTestId('sim-option-first-a').focus();
    await move('ArrowDown', 'sim-option-first-b');
    await noSideScroll(page);

    practice = false;
    await page.reload();
    const radio = page.getByRole('radiogroup', { name: 'Question 1' });
    const submit = page.getByTestId('button-submit-quiz');
    await expect(radio.getByRole('radio', { checked: true })).toHaveCount(0);
    await expect(radio.locator('[tabindex="0"]')).toHaveCount(1);
    await page.getByTestId('option-0-a').focus();
    await move('ArrowRight', 'option-0-b');
    await move('ArrowDown', 'option-0-a');
    await expect(submit).toBeDisabled();
    await page.getByText('Progress', { exact: true }).click();
    await page.getByTestId('option-1-b').press('Space');
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(2);
    await page.getByTestId('option-1-b').press('Space');
    await expect(submit).toBeEnabled();
    expect(attempts).toEqual([]);
    await submit.click();
    await expect(page.getByTestId('quiz-result')).toBeVisible();
    expect(attempts).toEqual([{ handoff: ['a'], report: ['a'] }]);
    await expect(page.getByTestId('option-0-a')).toHaveAttribute('aria-description', 'Incorrect answer');
    await expect(page.getByTestId('option-1-b')).toHaveAttribute('aria-description', 'Correct answer');
    await expect(page.getByTestId('option-1-b')).not.toBeChecked();
    await page.getByTestId('button-retry').click();
    await expect(submit).toBeDisabled();
    await expect(page.getByTestId('option-0-a')).toHaveAttribute('tabindex', '0');
    await noSideScroll(page);
  });
});
