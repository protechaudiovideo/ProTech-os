// Interaction regressions use a local, synthetic workspace. No app data is needed.
import { expect, test } from '@playwright/test';
import { MODULES } from '../../shared/modules';

test.use({ serviceWorkers: 'block' });
test.beforeEach(async ({page}) => {
  const modules = MODULES.map(m => ({ ...m, level: 'manage' }));
  const user = { id: 'qa', name: 'Test User', email: 'qa@example.invalid', role: 'admin', isAdmin: true,
    access: Object.fromEntries(modules.map(m => [m.key, m.level])) };
  const routes: Record<string, unknown> = {
    '/api/auth/state': {user}, '/api/modules': modules, '/api/inbox/count': {open: 0},
    '/api/notifications': {items: [], unread: 0}, '/api/notifications/preferences': {categories: []},
    '/api/service/sites/example': {
      site: {id: 'example', name: 'West floor'}, customerName: 'Example client', jobs: [], tickets: [],
      equipment: [{id: 'speaker', name: 'Living room ceiling speaker', quantity: 2, serial: 'A'.repeat(84), location: 'Living room'}],
      unifi: {state: 'no_host', label: 'No host'}, plan: null, permissions: {works: true},
    },
    '/api/drive/list': {at: 'customers', kind: 'customers', breadcrumbs: [{at: 'customers', label: 'Customers'}],
      folders: ['Alpha', 'Bravo'].map(name => ({at: 'customer:' + name, kind: 'customer', name})), files: [], linked: []},
  };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({json: routes[path] ?? []});
  });
});

test('client questionnaire title clears the sections control', async ({page}) => {
  await page.route('**/api/public/intake/*', r => r.fulfill({json: {name: 'Sample residential project '.repeat(4), sections: ['setup'], answers: {}, secretsEnabled: false}}));
  await page.goto('/i/' + 'a'.repeat(32));
  const header = page.locator('.intake-client .header');
  await expect(header).toBeVisible();
  const trigger = page.locator('.sections-trigger');
  if (page.viewportSize()!.width <= 880) {
    await expect(trigger).toBeVisible();
    const box = (await trigger.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual((await header.boundingBox())!.y);
    await trigger.click();
    await expect.poll(async () => (await page.locator(".intake-client .sidebar").boundingBox())?.y).toBe(0);
    await page.getByRole('button', {name: 'Close sections'}).click();
    await expect(trigger).toBeFocused();
  }
  await expect(page.locator('.intake-client .sidebar')).toHaveCount(1);
});

test('one proposal signing action at a time', async ({page}) => {
  await page.route('**/api/public/portal/**', r => r.fulfill({json: {
    state: 'open', canSign: true, document: {proposal: {title: 'Test proposal', number: 'P01', version: 1},
      preparedFor: {name: 'Example'}, groups: [], options: [], services: [], supportPlans: [],
      paymentSchedule: [], scope: 'Example scope of work. '.repeat(400),
      totals: {subtotalCents: 1000, discountCents: 0, adjustments: [], taxCents: 0, totalCents: 1000}},
  }}));
  await page.goto('/portal/' + 'a'.repeat(43) + '/proposals/example');
  const jump = page.getByTestId('button-review-sign');
  await expect(jump).toHaveText('Review and sign');
  await jump.click();
  await expect(page.getByTestId('card-accept')).toBeInViewport();
  await expect(jump).toBeHidden();
  await expect(page.getByTestId('button-sign-accept')).toBeDisabled();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(jump).toBeVisible();
});

test('equipment warranty stays visible with long identifiers', async ({page}) => {
  await page.goto('/service/sites/example');
  const row = page.getByTestId('row-equipment-speaker');
  if (page.viewportSize()!.width < 640) await row.locator('summary').click();
  await expect(row.getByLabel(/Warranty for/)).toBeVisible();
  expect(await row.evaluate(el => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth + 2)).toBe(true);
});

test('Files directory has one scoped search', async ({page}) => {
  await page.goto('/files/customers');
  const filter = page.getByTestId('input-drive-filter');
  await expect(filter).toHaveCount(1);
  await expect(page.getByTestId('input-drive-search')).toHaveCount(0);
  await filter.fill('al');
  await expect(page.getByText('Alpha', {exact: true})).toBeVisible();
  await expect(page.getByText('Bravo', {exact: true})).toHaveCount(0);
  await page.getByLabel('Search scope').selectOption('all');
  await expect(page.getByTestId('input-drive-search')).toHaveValue('al');
});

for (const [route, trigger] of [['database', 'button-add'], ['project-builder', 'button-load-project']]) {
  test('calculator restores focus on ' + route, async ({page}) => {
    await page.goto('/calculator/origin/' + route);
    const opener = page.getByTestId(trigger);
    await expect(opener).toBeVisible();
    await opener.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(opener).toBeFocused();
  });
}

test('Proposals keeps its own tabs during slow workspace reads', async ({page}) => {
  await page.route('**/api/proposals/auth/state', r => r.fulfill({json: {authenticated: true}}));
  let resolve!: () => void;
  const ready = new Promise<void>(r => { resolve = r; });
  await page.route('**/api/proposals/workspace', async r => {
    await ready;
    await r.fulfill({status: 403, json: {error: 'No access'}});
  });
  await page.goto('/proposals/overview');
  try {
    await expect(page.getByTestId('proposals-opening')).toBeVisible();
    if (page.viewportSize()!.width < 768) {
      const bar = page.getByTestId('bottom-tab-bar');
      await expect(bar.getByText('Opps', { exact: true })).toBeVisible();
      await expect(bar).toContainText(/Overview\s*Opps\s*Projects\s*More/);
      await expect(bar.getByText('Today')).toHaveCount(0);
    }
  } finally { resolve(); }
  await expect(page.getByTestId('proposals-opening')).toContainText('does not have access');
});

test('Timeclock loading never offers other apps or unauthorized destinations', async ({page}) => {
  let resolve!: () => void;
  const ready = new Promise<void>(r => { resolve = r; });
  await page.route('**/api/timeclock/auth/me', async r => {
    await ready;
    await r.fulfill({json: null});
  });
  await page.goto('/timeclock');
  try {
    await expect(page.getByText('Opening Timeclock…')).toBeVisible();
    if (page.viewportSize()!.width < 768) {
      const bar = page.getByTestId('bottom-tab-bar');
      await expect(bar).toBeVisible();
      await expect(bar.locator('a:visible')).toHaveCount(0);
    }
    await expect(page.getByTestId('text-timeclock-no-access')).toHaveCount(0);
  } finally { resolve(); }
});
