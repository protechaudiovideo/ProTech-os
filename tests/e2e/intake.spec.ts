// Intake module in the browser: the Replit app's workflows (INT-001..022), now saved on the server.
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

async function toggleSectionsIfPhone(page: Page, isMobile: boolean) {
  if (isMobile) await page.getByRole('button', { name: /^(Sections|Close sections)$/ }).click();
}

test('create an intake, answer questions, and they survive a reload on another device', async ({ page, browser, isMobile }, info) => {
  const name = `Lee residence ${info.project.name}`;
  await login(page, 'pm@e2e.test');
  await page.getByTestId('card-module-intake').click();
  await expect(page).toHaveURL(/\/intake$/);
  await toggleSectionsIfPhone(page, isMobile);
  await page.getByTestId('button-intake-new').click();
  await page.getByTestId('input-intake-name').fill(name);
  await page.getByTestId('input-intake-name').press('Enter');
  await expect(page.getByTestId('text-intake-name')).toHaveText(name);
  await toggleSectionsIfPhone(page, isMobile); // the drawer stays open after creating, as in the Replit app

  await page.getByTestId('input-client_names').fill('Jo Lee');
  await page.getByTestId('input-project_type').selectOption('Other');
  await page.getByTestId('other-project_type').fill('Boat dock');
  await page.getByTestId('question-scope_breadth').getByText('Whole home', { exact: true }).click();
  await page.getByTestId('notes-toggle-client_names').click();
  await page.getByTestId('notes-client_names').fill('two kids');
  await expect(page.getByTestId('text-intake-saved')).toHaveClass(/show/);
  await toggleSectionsIfPhone(page, isMobile);
  await expect(page.getByTestId('nav-intake-setup')).toContainText('3/13');

  // Another browser, same account: everything is there (it used to live in one browser only).
  const intakeId = await page.getByTestId('select-intake').inputValue();
  const other = await browser.newPage();
  await login(other, 'pm@e2e.test');
  await other.goto('/intake');
  // The second device may also use the compact drawer. Its closed picker is inert.
  const compact = await other.evaluate(() => window.matchMedia('(max-width: 880px)').matches);
  await toggleSectionsIfPhone(other, compact);
  await other.getByTestId('select-intake').selectOption(intakeId);
  await toggleSectionsIfPhone(other, compact);
  await expect(other.getByTestId('text-intake-name')).toHaveText(name);
  await expect(other.getByTestId('input-client_names')).toHaveValue('Jo Lee');
  await expect(other.getByTestId('other-project_type')).toHaveValue('Boat dock');
  await expect(other.getByTestId('question-scope_breadth').getByText('Whole home', { exact: true })).toHaveAttribute('aria-checked', 'true');
  await other.close();
});

test('codes and passwords save and come back; previous / next move between sections', async ({ page, isMobile }, info) => {
  test.skip(info.project.name !== 'desktop', 'One run is enough; the phone layout is covered above.');
  await login(page, 'admin@e2e.test');
  await page.goto('/intake');
  await page.getByTestId('button-intake-new').click();
  await page.getByTestId('input-intake-name').fill('Codes test');
  await page.getByTestId('button-intake-confirm').click();
  await expect(page.getByTestId('button-intake-previous')).toBeDisabled();
  await page.getByTestId('button-intake-next').click();
  await expect(page.getByTestId('section-access')).toBeVisible();
  await page.getByTestId('input-alarm_code').fill('4321');
  await expect(page.getByTestId('text-intake-saved')).toHaveClass(/show/);
  await page.reload();
  await page.getByTestId('nav-intake-access').click();
  await expect(page.getByTestId('input-alarm_code')).toHaveValue('4321');
  void isMobile;
});

test('a client fills in their part through the link, without login and without staff notes', async ({ page, browser, isMobile }, info) => {
  const name = `Park site ${info.project.name}`;
  await login(page, 'va@e2e.test');
  await page.goto('/intake');
  await toggleSectionsIfPhone(page, isMobile);
  await page.getByTestId('button-intake-new').click();
  await page.getByTestId('input-intake-name').fill(name);
  await page.getByTestId('button-intake-confirm').click();
  await expect(page.getByTestId('text-intake-name')).toHaveText(name);
  await toggleSectionsIfPhone(page, isMobile);
  await page.getByTestId('notes-toggle-client_names').click();
  await page.getByTestId('notes-client_names').fill('staff only: seems in a hurry');
  await expect(page.getByTestId('text-intake-saved')).toHaveClass(/show/);
  await toggleSectionsIfPhone(page, isMobile);
  await page.getByTestId('button-intake-client-link').click();
  await page.getByTestId('button-intake-link-create').click();
  const url = await page.getByTestId('input-intake-link').inputValue();

  const client = await (await browser.newContext()).newPage();
  await client.goto(new URL(url).pathname);
  await expect(client.getByTestId('page-intake-client')).toBeVisible();
  await expect(client.getByTestId('text-intake-name')).toHaveText(name);
  await expect(client.getByTestId('nav-intake-recon')).toHaveCount(0);
  await expect(client.getByText('staff only')).toHaveCount(0);
  await client.getByTestId('input-client_names').fill('Sam Park');
  await expect(client.getByTestId('text-intake-saved')).toHaveClass(/show/);

  await page.reload();
  // The closed phone drawer stays out of the tab order, including the intake picker.
  await toggleSectionsIfPhone(page, isMobile);
  await page.getByTestId('select-intake').selectOption({ label: name });
  await toggleSectionsIfPhone(page, isMobile);
  await expect(page.getByTestId('input-client_names')).toHaveValue('Sam Park');
  await client.close();
});

test('dialogs, rename, delete, multi-choice "other", hints, failed saves and print (INT-003..005, 007, 010, 013, 021, 025)', async ({ page, request, isMobile }, info) => {
  test.skip(info.project.name !== 'desktop', 'Desktop only; the phone layout is covered above.');
  expect(await (await request.get('/api/health')).json()).toEqual({ ok: true }); // INT-025, now the ProTech OS health check
  await login(page, 'admin@e2e.test');
  await page.goto('/intake');

  // INT-005: the name box is focused; Escape and a backdrop click close without changes.
  await page.getByTestId('button-intake-new').click();
  await expect(page.getByTestId('input-intake-name')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByTestId('button-intake-new').click();
  await page.locator('.modal-backdrop').click({ position: { x: 5, y: 5 } });
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByTestId('button-intake-new').click();
  await page.getByTestId('input-intake-name').fill('Dialogs test');
  await page.getByTestId('input-intake-name').press('Enter');
  await expect(page.getByTestId('text-intake-name')).toHaveText('Dialogs test');

  // INT-010: hints and placeholders as in the Replit app.
  await expect(page.getByTestId('input-project_name')).toHaveAttribute('placeholder', 'e.g. dhruv residence — wynnewood');
  await expect(page.getByTestId('question-site_visit_date')).toContainText('when you completed this intake');

  // INT-013: chips toggle on and off; the "other" box is always there.
  const chips = page.getByTestId('question-scope_breadth');
  await expect(page.getByTestId('other-scope_breadth')).toBeVisible();
  await chips.getByText('Lighting control', { exact: true }).click();
  await expect(chips.getByText('Lighting control', { exact: true })).toHaveAttribute('aria-checked', 'true');
  await chips.getByText('Lighting control', { exact: true }).click();
  await expect(chips.getByText('Lighting control', { exact: true })).toHaveAttribute('aria-checked', 'false');
  await page.getByTestId('other-scope_breadth').fill('Pool house');
  await expect(page.getByTestId('text-intake-saved')).toHaveClass(/show/);

  // INT-007 (audit A-INT-07): a failed save no longer shows "saved"; it says so and retries, and the page keeps working.
  await page.route('**/api/intake/intakes/*', (route) => (route.request().method() === 'PATCH' ? route.abort() : route.continue()));
  await page.getByTestId('input-client_names').fill('Offline Ann');
  await expect(page.getByTestId('text-intake-error')).toBeVisible();
  await page.unroute('**/api/intake/intakes/*');
  await expect(page.getByTestId('text-intake-error')).toBeHidden({ timeout: 15_000 });
  await expect(page.getByTestId('text-intake-saved')).toHaveClass(/show/);

  // INT-021: print shows every section, not just the current one.
  await page.emulateMedia({ media: 'print' });
  for (const id of ['setup', 'access', 'recon']) await expect(page.getByTestId(`section-${id}`)).toBeVisible();
  await page.emulateMedia({ media: 'screen' });
  await expect(page.getByTestId('section-access')).toBeHidden();

  // INT-003 / INT-004: rename, then delete with confirmation.
  await page.getByTestId('button-intake-rename').click();
  await page.getByTestId('input-intake-name').fill('Dialogs test (renamed)');
  await page.getByTestId('button-intake-confirm').click();
  await expect(page.getByTestId('text-intake-name')).toHaveText('Dialogs test (renamed)');
  await page.getByTestId('button-intake-delete').click();
  await expect(page.getByRole('dialog')).toContainText('Permanently remove "Dialogs test (renamed)"');
  await page.getByTestId('button-intake-confirm').click();
  await expect(page.getByTestId('select-intake').locator('option', { hasText: 'Dialogs test (renamed)' })).toHaveCount(0);
  void isMobile;
});
