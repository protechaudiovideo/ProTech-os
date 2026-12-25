import { expect, test, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const audit = '/api/protrack/admin/audit-logs';
const session = '/api/auth/state';
const people = [
  { userId: 'alpha', userName: 'Sam Grant', userEmail: 'sam.one@example.test' },
  { userId: 'beta', userName: 'Sam Grant', userEmail: 'sam.two@example.test' },
  { userId: 'gamma', userName: '', userEmail: 'morgan@example.test' },
];

// Stub every API, including shell identity. Keep the module roles independent
// of the OS admin flag and parse real query strings instead of matching a prefix.
async function fixture(page: Page, baseURL: string) {
  const state = {
    id: 'first', isAdmin: true, packageAdmin: true,
    actors: [people[0], people[1], people[0], people[2]], calls: [] as URL[],
  };
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(baseURL).origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    state.calls.push(url);
    const user = {
      id: state.id, name: 'Casey Stone', email: 'casey@example.test', isAdmin: state.isAdmin,
      access: { protrack: state.packageAdmin ? 'manage' : 'view', timeclock: 'manage' },
    };
    const worker = { id: 'worker', role: 'admin', username: 'casey', isActive: true };
    switch (url.pathname) {
      case session: return route.fulfill({ json: { user } });
      case '/api/protrack/auth/user':
        return route.fulfill({ json: { ...user, role: state.packageAdmin ? 'admin' : 'tech' } });
      case audit: {
        const who = url.searchParams.get('userId');
        const action = url.searchParams.get('action');
        const entries = state.actors.map((actor, n) => ({
          ...actor, id: String(n), action: 'create', entityType: 'package', createdAt: '2026-12-16T12:00:00Z',
        }));
        return route.fulfill({ json: entries.filter(e => (!who || e.userId === who) && (!action || action === e.action)) });
      }
      case '/api/timeclock/auth/me': return route.fulfill({ json: worker });
      case '/api/timeclock/admin/users': return route.fulfill({ json: [worker] });
      case '/api/protrack/admin/users':
      case '/api/timeclock/auth/state': return route.fulfill({ status: 404, json: {} });
      default: return route.fulfill({ json: [] });
    }
  });
  return state;
}

async function openWho(page: Page) {
  const who = page.getByTestId('select-user-filter');
  if (await who.isHidden()) await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await who.click();
  return who;
}

test('Activity filters use distinct staff from loaded entries and survive zero matches', async ({ page, baseURL }) => {
  const state = await fixture(page, baseURL!);
  await page.goto('/protrack/audit-logs');
  const count = page.getByTestId('text-results-count');
  await expect(count).toHaveText('4 entries');
  const who = await openWho(page);
  await expect(page.getByRole('option')).toHaveCount(4); // Anyone plus three unique IDs
  await expect(page.getByRole('option', { name: 'morgan@example.test' })).toBeVisible();
  expect(state.calls.filter(u => u.pathname === audit)).toHaveLength(1);
  const first = state.calls.find(u => u.pathname === audit)!;
  expect(first.searchParams.get('limit')).toBe('500');
  await page.getByRole('option', { name: /sam.one@example\.test/ }).click();
  await expect(count).toHaveText('2 entries');
  expect(state.calls.filter(u => u.pathname === audit).at(-1)?.searchParams.get('userId')).toBe('alpha');
  await page.getByTestId('select-action-filter').click();
  await page.getByRole('option', { name: 'Deleted', exact: true }).click();
  await expect(count).toHaveText('0 entries');
  await expect(who).toContainText('sam.one@example.test');
  await who.click();
  await page.getByRole('option', { name: /sam.two@example\.test/ }).click();
  await expect.poll(() => state.calls.filter(u => u.pathname === audit).at(-1)?.searchParams.get('userId')).toBe('beta');
  await expect(who).toContainText('sam.two@example.test');
  await page.getByTestId('button-clear-filters').click();
  await expect(count).toHaveText('4 entries');
  await expect(who).toHaveText('Anyone');
  expect(state.calls.some(u => u.pathname === '/api/protrack/admin/users')).toBe(false);
});

test('Package Track resets the actor list across accounts and closes the log for a technician', async ({ page, baseURL }) => {
  await page.clock.install();
  const state = await fixture(page, baseURL!);
  await page.goto('/protrack/audit-logs');
  await expect(page.getByTestId('text-results-count')).toHaveText('4 entries');
  await openWho(page);
  await page.getByRole('option', { name: /sam.one@example\.test/ }).click();
  await expect(page.getByTestId('text-results-count')).toHaveText('2 entries');

  // Simulate a different account signing in on another tab and the shell
  // rechecking its session on return. No reload or cache reset by the test.
  state.id = 'second';
  state.actors = [people[2]];
  await refreshSession(page);
  await expect(page.getByTestId('text-results-count')).toHaveText('1 entry');
  await openWho(page);
  await expect(page.getByRole('option')).toHaveCount(2);
  await expect(page.getByRole('option', { name: /Sam Grant/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  const reads = state.calls.filter(u => u.pathname === audit).length;
  state.isAdmin = false;
  state.packageAdmin = false;
  await refreshSession(page);
  await expect(page.getByText('Only administrators can view the activity log.')).toBeVisible();
  await expect(page.getByTestId('select-user-filter')).toHaveCount(0);
  expect(state.calls.filter(u => u.pathname === audit)).toHaveLength(reads);
});

async function refreshSession(page: Page) {
  await page.clock.fastForward(65_000);
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
}

test('Only OS administrators see the employee management link in Timeclock', async ({ page, baseURL }) => {
  await page.clock.install();
  const state = await fixture(page, baseURL!);
  state.isAdmin = false; // Can manage Timeclock but cannot create OS users.
  await page.goto('/timeclock/admin/users');
  await page.getByTestId('button-add-user').click();
  const panel = page.getByTestId('panel-add-user-protech');
  const link = panel.getByRole('link', { name: 'Manage employees in Users' });
  await expect(panel).toContainText('Ask a ProTech OS administrator');
  await expect(link).toHaveCount(0);
  expect(state.calls.filter(u => u.pathname === session)).toHaveLength(1);
  state.isAdmin = true;
  await refreshSession(page);
  await expect(link).toHaveAttribute('href', '/admin/users');
  state.isAdmin = false;
  await refreshSession(page);
  await expect(panel).toContainText('Ask a ProTech OS administrator');
  await expect(link).toHaveCount(0);
  expect(state.calls.some(u => u.pathname === '/api/timeclock/auth/state')).toBe(false);
});
