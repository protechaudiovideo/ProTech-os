import { expect, test, type Page } from '@playwright/test';
import { login } from './login';
test.use({ serviceWorkers: 'block' });

// Mixed directory, including a published history record and an unlinked materials list.
async function projectFixtures(page: Page, tasks: { id: string; title: string; done: boolean; dueDate: string }[] = []) {
  const jobs = [
    ['Blair Kelly', 'Whole-home audio', 'in_progress'],
    ['Chandler Wright', 'Home theater', 'planning'],
    ['Danielle Nash', 'Lighting control', 'in_progress'],
    ['Elliott Parker', 'Media room', 'complete'],
    ['Francis Stone', 'Wi-Fi upgrade', 'complete'],
    ['Grace Bell', 'Outdoor speakers', 'planning'],
    ['Harper Singh', 'Gate intercom', 'in_progress'],
    ['Isla Walker', 'Conference room', 'complete'],
    ['Jason Chen', 'Security cameras', 'complete'],
    ['Kiara Collins', 'Kiara Collins', 'history'],
    ['LangdonCooperativeResidentialGroup', 'Outdoor audio and landscape lighting', 'planning'],
    [null, 'Unlinked equipment list', 'history'],
  ] as const;
  await page.route('**/api/proposals/os/dtools-projects', r => r.fulfill({ json: jobs.map(([customer, name, status], i) => ({
    id: 'job-' + i, name, published: i === 0, customer, status, number: 'P-' + (127 - i), customerId: customer ? 'customer-' + i : null,
    stage: i ? null : 'Installation', jobId: i ? null : 'crm-0', materials: [], opportunityIds: i ? [] : ['opp-0'],
    priceCents: i === 11 ? null : i === 10 ? 100345670 : 1862400 - i * 107317,
  })) }));
  await page.route('**/api/proposals/workspace', async route => {
    const ws = await (await route.fetch()).json();
    const client = { id: 'cl-a', name: 'Alex Morgan' };
    const project = {
      id: 'native', clientId: client.id, opportunityId: 'opp-a', quoteId: 'q-a2', name: 'Network installation', status: 'planning',
      number: 'P-128', contractCents: 540000, baseContractCents: 540000, tasks, bom: [], paymentSchedule: [], appliedChangeOrderIds: [],
      accepted: { quoteNumber: 'Q-114', quoteVersion: 2, client, publicationId: 'pub-1' },
    };
    const quotes = ['a', '0'].flatMap(key => [1, 2].map(version => ({
      id: 'q-' + key + version, opportunityId: 'opp-' + key, version, number: key === 'a' ? 'Q-114' : 'Q-113',
      title: key === 'a' ? project.name : jobs[0][1], status: version === 2 ? 'accepted' : 'open',
    })));
    const opportunities = [
      { id: 'opp-a', name: project.name, clientId: client.id },
      { id: 'opp-0', name: jobs[0][1], clientId: 'cl-b' },
    ];
    await route.fulfill({ json: { ...ws, clients: [client, { id: 'cl-b', name: jobs[0][0] }], opportunities, projects: [project], quotes } });
  });
  await page.route('**/api/jobs/links/proposals/native', r => r.fulfill({ json: { job: null, canEdit: false } }));
  await page.route('**/api/proposals/os/projects/native/handoff', r => r.fulfill({ json: { handoff: null } }));
}

test('Projects opens linked proposals and keeps D-Tools records separate from active jobs', async ({ page, isMobile }) => {
  const viewport = isMobile ? { width: 393, height: 852 } : { width: 1440, height: 900 };
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: isMobile ? 'dark' : 'light', reducedMotion: 'reduce' });
  await login(page, 'pm@e2e.test');
  await projectFixtures(page);
  await page.goto('/proposals/projects');
  const rows = page.locator('tr[data-alpha-index]');
  await expect(rows).toHaveCount(13);
  const snapshot = async (name: string) => {
    if (!process.env.PROJECT_SHOTS) return;
    await page.waitForLoadState('networkidle');
    await page.screenshot({ scale: 'css', path: process.env.PROJECT_SHOTS + '-' + name + (isMobile ? '-phone' : '-desktop') + '.png' });
  };
  const fits = async () => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(await page.locator('.project-directory .money').evaluateAll(amounts => amounts.every(a => a.getClientRects().length === 1))).toBe(true);
    for (const el of [page.getByRole('group', { name: 'Project status' }), page.locator('.project-directory').locator('..')]) {
      expect(await el.evaluate(n => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(1);
    }
  };
  await snapshot('directory');
  await fits();
  await expect(rows.first().getByRole('link').first()).toHaveAccessibleName(/^Alex Morgan Network installation/);
  await expect(rows.nth(1).getByRole('link').first()).toHaveAccessibleName(/^Blair Kelly Whole-home audio/);
  await expect(rows.nth(10).getByRole('link').first()).not.toHaveAccessibleName(/Kiara Collins.*Kiara Collins/);
  await expect(rows.last().getByRole('link').first()).toHaveAccessibleName(/^Unlinked equipment list/);
  await rows.nth(1).getByRole('link').first().click();
  const history = page.getByRole('dialog', { name: 'Blair Kelly' });
  await expect(history).toBeVisible();
  await expect(history.getByRole('textbox')).toHaveCount(0);
  await expect(history.getByRole('link', { name: 'View client' })).toHaveAttribute('href', '/customers/customer-0');
  await expect(history.getByRole('link', { name: 'D-Tools record' })).toHaveAttribute('href', '/proposals/history/project/job-0');
  const versions = history.getByRole('link', { name: /Q-113/ });
  await expect(versions.first()).toHaveAttribute('href', '/proposals/quotes/q-02');
  await expect(versions.last()).toHaveAttribute('href', '/proposals/quotes/q-01');
  await snapshot('history');
  await page.keyboard.press('Escape');
  await expect(history).toHaveCount(0);

  await page.setViewportSize({ width: isMobile ? 320 : 820, height: viewport.height });
  await fits();
  await snapshot('compact');
  await page.getByRole('button', { name: /^Complete / }).click();
  await expect(rows).toHaveCount(4);
  await page.getByRole('button', { name: /^Active / }).click();
  const search = page.getByLabel('Search projects', { exact: true });
  for (const term of ['Alex', 'installation', 'P-128']) {
    await search.fill(term);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Alex Morgan');
  }
  await search.clear();
  await page.setViewportSize(viewport);
  await rows.first().getByRole('link').first().click();
  await expect(page.getByRole('heading', { name: 'Alex Morgan' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'View client' })).toHaveAttribute('href', '/proposals/clients?focus=cl-a');
  await expect(page.getByRole('link', { name: /Q-114 · v2/ })).toHaveAttribute('href', '/proposals/quotes/q-a2');
  await expect(page.getByRole('link', { name: 'View approved copy' })).toHaveAttribute('href', '/proposals/proposal/pub-1');
  await snapshot('detail');
  await page.getByText('Other proposals and versions', { exact: false }).click();
  await expect(page.getByRole('link', { name: /Q-114.*Version 1/ })).toHaveAttribute('href', '/proposals/quotes/q-a1');
  await expect(page.getByRole('link', { name: /Q-113/ })).toHaveCount(0);
});

test('a project conflict shows one reload action without replaying a task or status edit', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const task = { id: 'rack', title: 'Confirm rack location', done: false, dueDate: '' };
  await projectFixtures(page, [task]);
  const commands: unknown[] = [];
  let reads = 0;
  await page.route('**/api/proposals/workspace', route => {
    if (route.request().method() === 'GET') {
      reads++;
      return route.fallback();
    }
    // No edits reach the fixture workspace. A denied edit must still show its own message.
    commands.push(route.request().postDataJSON().command);
    return commands.length < 3
      ? route.fulfill({ status: 409, json: { error: { code: 'revision_conflict', message: 'The project has changed.' } } })
      : route.fulfill({ status: 403, json: { error: { code: 'forbidden', message: 'You cannot edit this project.' } } });
  });
  await page.goto('/proposals/projects/native');
  const checkbox = page.getByRole('checkbox', { name: task.title });
  const notices = page.getByRole('region', { name: 'Notifications', exact: true }).getByRole('alert');
  const reload = notices.getByRole('button', { name: 'Reload latest' });
  const close = notices.getByRole('button', { name: 'Dismiss notification' });
  await page.getByText(task.title, { exact: true }).click();
  await expect(notices).toHaveCount(1);
  await expect(checkbox).not.toBeChecked();
  const previousReads = reads;
  await reload.press('Enter');
  await expect.poll(() => reads).toBe(previousReads + 1);
  await expect(notices).toHaveCount(0);
  expect(commands).toEqual([{ type: 'task.toggle', projectId: 'native', taskId: task.id, done: true }]);
  await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption('in_progress');
  await expect(reload).toBeVisible();
  await expect(notices).toHaveCount(1);
  await close.click();
  await expect(notices).toHaveCount(0);
  await checkbox.press('Space');
  await expect(notices).toHaveText('You cannot edit this project.');
  await expect(reload).toHaveCount(0);
  await close.press('Space');
  await expect(notices).toHaveCount(0);
  await expect(checkbox).not.toBeChecked();
  expect(commands).toHaveLength(3);
});
