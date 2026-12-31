import { expect, test, type Page } from '@playwright/test';

// Keep all operations on disposable fixtures. The server tests exercise PDF copying and access checks.
test.use({ serviceWorkers: 'block' });

async function plans(page: Page, access: 'view' | 'edit' | 'manage', path = '/layout') {
  const user = { id: 'designer', name: 'Designer', role: 'staff', isAdmin: false, access: { layout: access } };
  const job = { id: 'job', name: 'Lake House' };
  const original = { id: 'main', name: 'Main house', coreProjectId: job.id, version: 1, floors: 3, devices: 54,
    updatedAt: '2026-12-20T00:00:00.000Z', updatedByName: 'Jordan' };
  const group = { job, plans: [original] };
  const writes: string[] = [];
  await page.route('**/api/**', route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === '/api/auth/state') return route.fulfill({ json: { user } });
    if (pathname === '/api/layout/home') return route.fulfill({ json: { jobs: [group] } });
    if (pathname === '/api/layout/jobs/job') return route.fulfill({ json: group });
    if (pathname.startsWith('/api/layout/') && request.method() !== 'GET') {
      writes.push(`${request.method()} ${pathname}`);
      if (pathname === '/api/layout/plans/main/duplicate' && request.method() === 'POST') {
        const copy = { ...original, id: 'copy', name: 'Main house (Copy)' };
        group.plans.push(copy);
        return route.fulfill({ status: 201, json: copy });
      }
      if (pathname === '/api/layout/plans/copy' && request.method() === 'DELETE') {
        group.plans = [original];
        return route.fulfill({ status: 204 });
      }
      return route.fulfill({ status: 403, json: { error: 'Plan is locked.' } });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto(path);
  await expect(page.getByTestId('link-plan-main')).toContainText(original.name);
  return writes;
}

test('the plan menu duplicates on the same job and confirms before deleting only the selected copy', async ({ page, hasTouch }) => {
  const writes = await plans(page, 'manage');
  const button = page.getByTestId('button-plan-menu-main');
  if (hasTouch) await button.tap();
  else await button.press('Enter');
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  const copy = page.getByTestId('link-plan-copy');
  await expect(copy).toContainText('Main house (Copy)');
  await expect(page).toHaveURL(/\/layout$/);
  const options = page.getByTestId('button-plan-menu-copy');
  const remove = page.getByRole('menuitem', { name: 'Delete' });
  const confirm = page.getByRole('alertdialog');
  await options.click();
  await remove.click();
  await expect(confirm).toContainText('Main house (Copy)');
  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();
  await expect(options).toBeFocused();
  expect(writes).toEqual(['POST /api/layout/plans/main/duplicate']);
  await options.click();
  await remove.click();
  await confirm.getByRole('button', { name: 'Delete plan' }).click();
  await expect(copy).toHaveCount(0);
  await expect(page.getByTestId('link-plan-main')).toBeVisible();
  expect(writes).toEqual(['POST /api/layout/plans/main/duplicate', 'DELETE /api/layout/plans/copy']);
});

test('a rejected delete keeps the job plan available and shows the error', async ({ page }) => {
  const writes = await plans(page, 'manage', '/layout/jobs/job');
  await page.getByTestId('button-plan-menu-main').click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const confirm = page.getByRole('alertdialog');
  await confirm.getByRole('button', { name: 'Delete plan' }).click();
  await expect(confirm).toContainText('Plan is locked.');
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByTestId('link-plan-main')).toBeVisible();
  expect(writes).toEqual(['DELETE /api/layout/plans/main']);
});

test('editors can duplicate from the job but cannot delete, and the row still opens the plan', async ({ page }) => {
  await plans(page, 'edit', '/layout/jobs/job');
  const button = page.getByTestId('button-plan-menu-main');
  await button.click();
  await expect(page.getByRole('menuitem', { name: 'Duplicate' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(button).toBeFocused();
  await page.getByTestId('link-plan-main').click();
  await expect(page).toHaveURL(/\/layout\/plans\/main$/);
});

test('read-only plan rows have no menu', async ({ page }) => {
  await plans(page, 'view');
  await expect(page.getByTestId('button-plan-menu-main')).toHaveCount(0);
  await expect(page.getByTestId('link-plan-main')).toHaveAttribute('href', '/layout/plans/main');
});
