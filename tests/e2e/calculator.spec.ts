import { revealCrmControl } from './crm-sections';
// The one "Speaker & amp calculator" (plan 5.11, docs/features/origin-calculator.md and kgear-calculator.md, DES-xxx):
// one sidebar entry and home card, the Origin | KGEAR switch, old addresses redirecting, each engine's own permission,
// and saved designs attached to a job (picked when saving, or opened from the job).
import { expect, test, type Page } from '@playwright/test';
import { PASSWORD } from './users';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

async function theaterJobId(page: Page) {
  const res = await page.request.get('/api/crm/projects?q=Theater&status=all');
  expect(res.ok()).toBe(true);
  return ((await res.json()).items as Array<{ id: string; name: string }>).find((p) => p.name === 'Theater')!.id;
}

test('one calculator entry, the Origin | KGEAR switch, and the old addresses redirect (DES-001, DES-002)', async ({ page, isMobile }) => {
  await login(page, 'pm@e2e.test');
  await expect(page.getByTestId('card-module-calculator')).toHaveText(/Speaker & amp calculator/);
  await expect(page.getByTestId('card-module-origin')).toHaveCount(0);
  await expect(page.getByTestId('card-module-kgear')).toHaveCount(0);
  if (!isMobile) {
    await expect(page.getByTestId('nav-module-calculator')).toHaveText(/Speaker & amp calculator/);
    await expect(page.getByTestId('nav-module-origin')).toHaveCount(0);
    await expect(page.getByTestId('nav-module-kgear')).toHaveCount(0);
    await expect(page.getByTestId('nav-module-projects')).toHaveText('Projects'); // UI-024: no rename
  }

  await page.goto('/calculator/origin');
  await expect(page.getByTestId('text-page-title')).toHaveText('Speaker & amp calculator');
  await expect(page.getByTestId('switch-engine-origin')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('link-origin-dashboard')).toBeVisible();
  await page.getByTestId('switch-engine-kgear').click();
  await expect(page).toHaveURL(/\/calculator\/kgear$/);
  await expect(page.getByTestId('switch-engine-kgear')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('text-page-title')).toHaveText('Speaker & amp calculator');
  await expect(page.getByTestId('card-zone-0')).toBeVisible();
  await expect(page.getByTestId('link-origin-dashboard')).toHaveCount(0);

  // /calculator opens the engine used last.
  await page.goto('/calculator');
  await expect(page).toHaveURL(/\/calculator\/kgear$/);
  await page.getByTestId('switch-engine-origin').click();
  await expect(page).toHaveURL(/\/calculator\/origin$/);
  await page.goto('/calculator');
  await expect(page).toHaveURL(/\/calculator\/origin$/);

  // Old addresses land on the same place in the new page.
  await page.goto('/origin/project-builder');
  await expect(page).toHaveURL(/\/calculator\/origin\/project-builder$/);
  await expect(page.getByTestId('panel-rack-empty')).toBeVisible();
  await page.goto('/kgear');
  await expect(page).toHaveURL(/\/calculator\/kgear$/);
  await page.goto('/m/origin');
  await expect(page).toHaveURL(/\/calculator\/origin$/);

  // Phone-first: no sideways scroll on either engine.
  for (const path of ['/calculator/kgear', '/calculator/origin/project-builder']) {
    await page.goto(path);
    await expect(page.getByTestId('text-page-title')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test('each engine keeps its permission: the switch offers only engines you can open (DES-002)', async ({ page, browser }) => {
  await login(page, 'admin@e2e.test');
  const users = (await (await page.request.get('/api/admin/users')).json()) as Array<{ id: string; email: string }> | { users: Array<{ id: string; email: string }> };
  const list = Array.isArray(users) ? users : users.users;
  const va = list.find((u) => u.email === 'va@e2e.test')!;

  const ctx = await browser.newContext();
  const vaPage = await ctx.newPage();
  try {
    await login(vaPage, 'va@e2e.test');
    // Virtual assistants have neither calculator.
    await expect(vaPage.getByTestId('card-module-calculator')).toHaveCount(0);
    await vaPage.goto('/calculator');
    await expect(vaPage.getByTestId('text-not-found')).toBeVisible();
    await vaPage.goto('/origin');
    await expect(vaPage.getByTestId('text-not-found')).toBeVisible();

    // Given KGEAR only: one card, the KGEAR side only, and Origin stays "not found".
    expect((await page.request.put(`/api/admin/users/${va.id}/overrides`, { data: { kgear: 'view' } })).ok()).toBe(true);
    await vaPage.goto('/');
    await expect(vaPage.getByTestId('card-module-calculator')).toBeVisible();
    await vaPage.getByTestId('card-module-calculator').click();
    await expect(vaPage).toHaveURL(/\/calculator\/kgear$/);
    await expect(vaPage.getByTestId('switch-engine-kgear')).toBeVisible();
    await expect(vaPage.getByTestId('switch-engine-origin')).toHaveCount(0);
    await vaPage.goto('/calculator/origin');
    await expect(vaPage.getByTestId('text-not-found')).toBeVisible();
    expect((await vaPage.request.get('/api/origin/speakers')).status()).toBe(403);
  } finally {
    await page.request.put(`/api/admin/users/${va.id}/overrides`, { data: { kgear: null } });
    await ctx.close();
  }
});

test('a design is saved to a job and opens from the job hub (DES-003, DES-004, DES-006)', async ({ page }, info) => {
  await login(page, 'pm@e2e.test');
  const jobId = await theaterJobId(page);

  // Origin: pick the job in the Save dialog.
  await page.goto('/calculator/origin/project-builder');
  await expect(page.getByTestId('text-pending-no-job')).toBeVisible();
  await page.getByTestId('button-save-project').click();
  const dialog = page.getByRole('dialog');
  const originName = `Theater speakers ${info.project.name}`;
  await dialog.getByTestId('input-config-name').fill(originName);
  await dialog.getByTestId('button-pick-design-job').click();
  await page.getByTestId('input-job-search').fill('Theater');
  await page.getByTestId(`option-job-${jobId}`).click();
  await expect(dialog.getByTestId('text-pending-job')).toHaveText('Job: Theater · Smith Residence');
  await dialog.getByTestId('button-save-confirm').click();
  await expect(page.getByTestId('toast-origin')).toHaveText(`Saved "${originName}"`);
  await expect(page.getByTestId('link-job')).toHaveText('Job: Theater · Smith Residence');
  await expect(page.getByTestId('button-change-job')).toBeVisible(); // the designer may change it

  // KGEAR: opened from the job (?job=), saved straight to it.
  await page.goto(`/calculator/kgear?job=${jobId}`);
  await expect(page.getByTestId('text-pending-job')).toHaveText('Job: Theater · Smith Residence');
  const kgearName = `Theater KGEAR ${info.project.name}`;
  await page.getByTestId('input-project-name').fill(kgearName);
  await page.getByTestId('button-save').click();
  await expect(page.getByTestId('link-job')).toHaveText('Job: Theater · Smith Residence');
  await page.getByTestId('button-load-projects').click();
  await expect(page.getByTestId('list-projects').getByText('Job: Theater · Smith Residence').first()).toBeVisible();

  // The job hub lists both designs; each opens in the calculator.
  await page.goto(`/projects/${jobId}`);
  const originLink = page.locator('[data-testid^="link-module-origin-"]', { hasText: originName });
  await expect(originLink).toBeVisible();
  await expect(page.locator('[data-testid^="link-module-kgear-"]', { hasText: kgearName })).toBeVisible();
  await originLink.click();
  await expect(page).toHaveURL(/\/calculator\/origin\/project-builder\?design=\d+$/);
  await expect(page.getByTestId('toast-origin')).toHaveText(`Loaded "${originName}"`);
  await expect(page.getByTestId('link-job')).toHaveText('Job: Theater · Smith Residence');

  await page.goto(`/projects/${jobId}`);
  await page.locator('[data-testid^="link-module-kgear-"]', { hasText: kgearName }).click();
  await expect(page).toHaveURL(/\/calculator\/kgear\?design=\d+$/);
  await expect(page.getByTestId('input-project-name')).toHaveValue(kgearName);

  // "Design speakers" on the job opens the calculator with the job chosen.
  await page.goto(`/projects/${jobId}`);
  await revealCrmControl(page, 'link-design-speakers');
  await page.getByTestId('link-design-speakers').click();
  await expect(page).toHaveURL(new RegExp(`/calculator/(origin/project-builder|kgear)\\?job=${jobId}$`));
  await expect(page.getByTestId('text-pending-job')).toHaveText('Job: Theater · Smith Residence');
});
