// Admin → Data move → Files in the browser: each app's card, creating an import code (the one-line command is
// shown once), the checks, and revoking the code. No export runs here (tests/server/datamove/files-export.test.ts
// runs the script end to end).
import { expect, test, type Page } from '@playwright/test';
import { PASSWORD } from './users';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

test('admins create an import code, see the command once, and revoke it', async ({ page, isMobile }) => {
  // Desktop and phone run side by side: each uses its own app (a new code revokes the app's older one).
  const appKey = isMobile ? 'sign' : 'inventory';
  const label = isMobile ? 'Sign' : 'Inventory';
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/data-move');
  const files = page.getByTestId('section-datamove-files');
  await expect(files).toBeVisible();
  for (const app of ['projects', 'protrack', 'rackbuilder', 'sign', 'inventory']) await expect(files.getByTestId(`card-files-${app}`)).toBeVisible();

  const card = files.getByTestId(`card-files-${appKey}`);
  await expect(card.getByTestId(`text-received-${appKey}`)).toContainText('Received:');
  await expect(card.getByTestId(`list-file-checks-${appKey}`)).toContainText(`files are referenced by ${label} rows`);

  await card.getByTestId(`button-code-${appKey}`).click();
  const command = page.getByTestId('text-export-command');
  await expect(command).toHaveText(/^curl -fsS 'http:\/\/[^']+\/api\/import-files\/script\/ptfi_[A-Za-z0-9_-]{32}' \| node -$/);
  const text = (await command.textContent())!;
  const box = await command.boundingBox();
  expect(box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.getByTestId('button-close-command').click();
  await expect(command).toBeHidden();

  // The command's address serves the script for this app only.
  const url = /'([^']+)'/.exec(text)![1]!;
  const res = await page.request.get(url);
  expect(res.status()).toBe(200);
  expect(await res.text()).toContain(`"app":"${appKey}"`);

  // The code is listed by its last 4 characters only, and can be revoked.
  const hint = text.slice(text.indexOf("' |") - 4, text.indexOf("' |"));
  await expect(card.getByTestId(`button-revoke-${appKey}`)).toContainText(hint);
  await expect(page.locator('body')).not.toContainText(url.split('/').pop()!);
  await card.getByTestId(`button-revoke-${appKey}`).click();
  await expect(card.getByTestId(`button-revoke-${appKey}`)).toBeHidden();
  expect((await page.request.get(url)).status()).toBe(410);
});

test('other roles cannot reach the file move', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  const res = await page.request.post('/api/admin/datamove/files/apps/sign/codes', { headers: { Origin: new URL(page.url()).origin } });
  expect(res.status()).toBe(403);
});
