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
    // Compare both edges in one layout pass, after fonts and responsive styles settle.
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await expect.poll(() => trigger.evaluate(el => {
      const title = el.parentElement!.querySelector('.header')!;
      return title.getBoundingClientRect().top - el.getBoundingClientRect().bottom;
    })).toBeGreaterThanOrEqual(0);
    await trigger.click();
    await expect.poll(async () => (await page.locator(".intake-client .sidebar").boundingBox())?.y).toBe(0);
    await page.getByRole('button', {name: 'Close sections'}).click();
    await expect(trigger).toBeFocused();
  }
  await expect(page.locator('.intake-client .sidebar')).toHaveCount(1);
});

test('one proposal signing action at a time', async ({page}) => {
  await page.route('**/api/public/portal/**', r => r.fulfill({json: {
    state: 'open', canSign: true, choices: { current: {options: [], plan: null}, options: [], plans: [] },
    document: {summary: '', paymentTerms: '', serviceTerms: '', preparedBy: {name:'ProTech', logoUrl:''},
      presentation: {groupBy:'location'}, proposal: {title: 'Test proposal', number: 'P01', version: 1},
      preparedFor: {name: 'Example'}, groups: [], options: [], services: [], supportPlans: [],
      paymentSchedule: [], scope: 'Example scope of work. '.repeat(400),
      totals: {equipmentCents: 1000, allowanceCents: 0, laborCents: 0, subtotalCents: 1000, discountCents: 0, adjustments: [], taxCents: 0, totalCents: 1000}},
  }}));
  await page.goto('/portal/' + 'a'.repeat(43) + '/proposals/example');
  // Scope now opens as a short excerpt. Exercise the jump on the full document.
  await page.locator('[data-chapter=scope]').getByRole('button', { name: /Read more/ }).click();
  const jump = page.getByTestId('button-review-sign');
  await expect(jump).toHaveText('Review and sign');
  await jump.click();
  await expect(page.getByTestId('card-accept')).toBeInViewport();
  await expect(jump).toBeHidden();
  await expect(page.getByTestId('button-sign-accept')).toBeDisabled();
  await expect(page.getByTestId('button-sign-accept')).toBeInViewport();
  await page.locator('.proposal-reader').evaluate(reader => reader.scrollTo({ top: 0, behavior: 'instant' }));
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
    await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
    const phone = page.viewportSize()!.width < 768;
    if (phone) await page.getByTestId('section-picker').click();
    const sections = phone ? page.getByRole('menu') : page.locator('.pilot-sections');
    for (const name of ['Overview', 'Opportunities', 'Projects']) {
      await expect(sections.getByText(name, { exact: true })).toBeVisible();
    }
    await expect(sections.getByText('Today')).toHaveCount(0);
    if (phone) await page.keyboard.press('Escape');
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
    await expect(page.getByRole('status', {name: 'Loading Timeclock'})).toBeVisible();
    await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
    await expect(page.getByTestId('section-picker')).toBeHidden();
    await expect(page.locator('.pilot-sections a:visible')).toHaveCount(0);
    await expect(page.getByTestId('text-timeclock-no-access')).toHaveCount(0);
  } finally { resolve(); }
});

test('calculator keeps Save accessible and secondary choices dismissible', async ({page}) => {
  await page.route("**/api/kgear/application-types", r => r.fulfill({json: {types:{},order:[]}}));
  await page.goto('/calculator/kgear');
  await expect(page.getByTestId('button-save')).toBeVisible();
  const more = page.getByTestId('button-design-options');
  await more.click();
  await expect(page.getByTestId('button-save-as')).toBeVisible();
  await expect(page.getByTestId('button-new-project')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
});

test('client filter survives visiting a folder and returning', async ({page}) => {
  const id = '11111111-1111-4111-8111-111111111111';
  await page.route('**/api/drive/list?*', r => {
    const at = new URL(r.request().url()).searchParams.get('at');
    return r.fulfill({json: {at, kind: at === 'customers' ? 'customers' : 'customer',
      breadcrumbs: [{at:'customers', label:'Customers'}, ...at === 'customers' ? [] : [{at, label:'Alpha'}]],
      folders: at === 'customers' ? [{at:'customer:' + id, name:'Alpha',kind:'customer'}] : [], files:[], linked:[]}});
  });
  await page.goto('/files/customers');
  await page.getByTestId('input-drive-filter').fill('Al');
  await page.getByText('Alpha',{exact:true}).click();
  await expect(page.getByTestId('drive-empty')).toBeVisible();
  await page.getByTestId('crumb-0').click();
  await expect(page.getByTestId('input-drive-filter')).toHaveValue('Al');
  await expect(page.getByText('Alpha',{exact:true})).toBeVisible();
});

test('Files exposes document origin and scoped access without creating a folder', async ({page}) => {
  await page.route('**/api/drive/list?*', r => r.fulfill({json: {
    at:'root', kind:'root', canUpload:true, canSetAdminsOnly:true, adminsOnly:false, breadcrumbs:[{at:'root',label:'Files'}],
    folders:[], files:[], linked:[{id:'1',name:'Work order',source:'Sign',contentType:'application/pdf',url:'/sample.pdf',size:512}],
  }}));
  await page.goto('/files');
  await page.getByRole('button',{name:/Linked documents/}).click();
  await expect(page.getByTestId('drive-linked')).toBeFocused();
  await page.getByTestId('button-drive-new-folder').click();
  const toggle = page.getByTestId('checkbox-admins-only');
  await expect(toggle).not.toBeChecked();
  await page.getByText(/Anyone with access/).click();
  await expect(toggle).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('input-drive-name')).toBeHidden();
});

test('service plan preview handles month ends and annual pricing without enrollment', async ({page}) => {
  await page.route('**/api/service/plans?*', r => r.fulfill({json: {
    plans:[], permissions:{runs:true}, stripe:{label:'Not connected'},
    tiers:[{key:'priority', name:'Priority',monthlyCents:10000,annualCents:108000}],
  }}));
  await page.goto('/service/plans');
  await page.getByTestId('button-new-plan').click();
  await page.locator('#pl-start').fill('2028-01-31');
  await expect(page.getByRole('dialog')).toContainText('Jan 31, 2029');
  await page.locator('#pl-period').selectOption('monthly');
  await expect(page.getByRole('dialog')).toContainText('Feb 29, 2028');
  await expect(page.getByTestId('button-save-new-plan')).toBeDisabled();
});

test('parking filters and reports remain available on small screens', async ({page}) => {
  await page.route('**/api/parking-tickets?*', r => r.fulfill({json: {tickets:[],totals:{byPerson:[],byMonth:[],byVehicle:[]}}}));
  await page.goto('/parking-tickets');
  const status = page.getByLabel('Ticket status', { exact: true });
  const ready = page.getByTestId('filter-parking-ready_to_pay');
  await expect(status).toBeAttached();
  if (await status.isVisible()) {
    await expect(ready).toBeHidden();
    await status.selectOption('needs_review');
    await expect(status).toHaveValue('needs_review');
  } else {
    await ready.click();
    await expect(ready).toHaveAttribute('aria-pressed', 'true');
  }
  await expect(page.getByTestId('parking-totals')).toBeHidden();
  await page.locator('summary').filter({hasText:/^Reports$/}).click();
  await expect(page.getByTestId('parking-totals')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('password confirmation describes a mismatch before submission', async ({page}) => {
  await page.route('**/api/auth/link/*', r => r.fulfill({json:{purpose:'reset',email:'qa@example.invalid',name:'Sample'}}));
  await page.goto('/account/' + 'a'.repeat(43));
  await page.getByTestId('input-new-password').fill('sample entry');
  const confirm = page.getByLabel('Confirm password');
  await confirm.fill('different entry');
  await expect(confirm).toHaveAttribute('aria-invalid','true');
  await expect(confirm).toHaveAccessibleDescription('The two passwords do not match.');
  await confirm.fill('sample entry');
  await expect(confirm).toHaveAttribute('aria-invalid','false');
});

test('app directory stays accessible from the header and keyboard', async ({page}) => {
  await page.goto('/more');
  const toggle = page.getByTestId('button-sidebar-toggle');
  if (page.viewportSize()!.width < 768) {
    await expect(toggle).toHaveAttribute('aria-expanded','false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded','true');
    const search = page.getByTestId('button-crm-search');
    await search.click();
    const dialog = page.getByRole('dialog', { name: 'Search CRM' });
    const clients = dialog.getByTestId('input-crm-search');
    await expect(clients).toBeFocused();
    await clients.fill('missing');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded','true');
    await page.keyboard.press('/');
    await expect(clients).toHaveValue('');
    await expect(clients).toBeFocused();
    return;
  }
  const box = page.getByTestId('input-search').filter({visible:true}).first();
  await box.fill('missing');
  await page.getByRole('button',{name:'Clear search'}).click();
  await expect(box).toHaveValue('');
  await expect(box).toBeFocused();
});
