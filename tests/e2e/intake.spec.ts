// Intake module in the browser: the Replit app's workflows (INT-001..022), now saved on the server.
import { expect, test, type Page } from '@playwright/test';
import { PASSWORD } from './users';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

async function openMenuIfPhone(page: Page, isMobile: boolean) {
  if (isMobile) await page.locator('.intake .menu-toggle').click();
}

test('create an intake, answer questions, and they survive a reload on another device', async ({ page, browser, isMobile }, info) => {
  const name = `Lee residence ${info.project.name}`;
  await login(page, 'pm@e2e.test');
  await page.getByTestId('card-module-intake').click();
  await expect(page).toHaveURL(/\/intake$/);
  await openMenuIfPhone(page, isMobile);
  await page.getByTestId('button-intake-new').click();
  await page.getByTestId('input-intake-name').fill(name);
  await page.getByTestId('input-intake-name').press('Enter');
  await expect(page.getByTestId('text-intake-name')).toHaveText(name);
  await openMenuIfPhone(page, isMobile); // the drawer stays open after creating, as in the Replit app

  await page.getByTestId('input-client_names').fill('Jo Lee');
  await page.getByTestId('input-project_type').selectOption('Other');
  await page.getByTestId('other-project_type').fill('Boat dock');
  await page.getByTestId('question-scope_breadth').getByText('Whole home', { exact: true }).click();
  await page.getByTestId('notes-toggle-client_names').click();
  await page.getByTestId('notes-client_names').fill('two kids');
  await expect(page.getByTestId('text-intake-saved')).toHaveClass(/show/);
  await openMenuIfPhone(page, isMobile);
  await expect(page.getByTestId('nav-intake-setup')).toContainText('3/13');

  // Another browser, same account: everything is there (it used to live in one browser only).
  const other = await browser.newPage();
  await login(other, 'pm@e2e.test');
  await other.goto('/intake');
  await other.getByTestId('select-intake').selectOption({ label: name });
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
  await openMenuIfPhone(page, isMobile);
  await page.getByTestId('button-intake-new').click();
  await page.getByTestId('input-intake-name').fill(name);
  await page.getByTestId('button-intake-confirm').click();
  await expect(page.getByTestId('text-intake-name')).toHaveText(name);
  await openMenuIfPhone(page, isMobile);
  await page.getByTestId('notes-toggle-client_names').click();
  await page.getByTestId('notes-client_names').fill('staff only: seems in a hurry');
  await expect(page.getByTestId('text-intake-saved')).toHaveClass(/show/);
  await openMenuIfPhone(page, isMobile);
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
  await page.getByTestId('select-intake').selectOption({ label: name });
  await expect(page.getByTestId('input-client_names')).toHaveValue('Sam Park');
  await client.close();
});
