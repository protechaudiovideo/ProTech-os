import { test, expect, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

async function fixture(serials = ['TEST-10']) {
  const client = new pg.Client({ connectionString: E2E_DB });
  await client.connect();
  try {
    const {
      rows: [job],
    } = await client.query(`with fixture as (
      insert into core.customers(display_name,phone) values('Maple Residence','(215) 555-0143') returning id
    ), home as (
      insert into core.properties(customer_id,address1,label) select id,'Example Lane','Primary home' from fixture
      returning id,customer_id
    ) insert into core.projects(name,customer_id,property_id) select 'Media room',customer_id,id from home returning id`);
    await client.query(
      `with list as (insert into projects.projects(name,core_project_id) values ('Media room',$1) returning id)
      insert into projects.items(project_id,item_name,brand,model_part_sku,location,installed,qty_installed,qty_required,serial_mac_ip)
      select id,'Music player','Sample','M-10','Media room','Yes',$2,$2,$3 from list`,
      [job.id, serials.length, serials.map((serial) => 'SN ' + serial).join(';')],
    );
    await client.query(
      `insert into core.job_handovers(job_id,trained_on,training_summary,programmed_on,programming_summary,
      handover_on,demonstration,accepted_by,support_owner,support_on)
      values($1,current_date-200,'INTERNAL ONLY',current_date-200,'Staff only',current_date-200,'Private proof',
      'Sample client','Service team',current_date-200)`,
      [job.id],
    );
    await client.query(
      `insert into core.job_handover_events(job_id,revision,operation_id,fingerprint,actor_id,actor_name,via,event,detail)
    select j.id,ev.n,gen_random_uuid(),'test',gen_random_uuid(),'Test','session',ev.kind,
      jsonb_build_object('site',jsonb_build_object('customerId',j.customer_id,'propertyId',j.property_id))
    from core.projects j cross join (values (1,'programming'),(2,'training'),(3,'handover'),(4,'support')) ev(n,kind)
    where j.id=$1`,
      [job.id],
    );
    return job.id as string;
  } finally {
    await client.end();
  }
}

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
}

function fixtureApi(page: Page) {
  const origin = new URL(page.url()).origin;
  return async (url: string, data: object = {}) => {
    const res = await page.request.post('/api/' + url, { headers: { Origin: origin }, data });
    expect(res.ok(), await res.text()).toBeTruthy();
    return res.json();
  };
}

async function replacePlayer(page: Page, room: string, serial: string) {
  const dialog = page.getByRole('dialog');
  await page.getByTestId('select-ticket-assignee').selectOption({ label: 'Terry Tech' });
  await page.getByRole('button', { name: 'Track a replacement' }).click();
  await dialog.getByLabel('Installed unit').selectOption({ label: `Music player · ${room} · ${serial}` });
  await dialog.getByRole('button', { name: 'Track a replacement' }).click();
  await page.getByRole('button', { name: 'Record delivery' }).click();
  await dialog.getByRole('button', { name: 'Record delivery' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('text-ticket-status')).toHaveText('New');
  await page.getByRole('button', { name: 'Confirm installation' }).click();
  await dialog.getByLabel('New device').fill('Updated music player');
  await dialog.getByLabel('Model').fill('M-20');
  await dialog.getByLabel('New serial').fill('TEST-20');
  await dialog.getByLabel('Installation location').fill(room);
  await dialog.getByRole('button', { name: 'Confirm installation' }).click();
  await expect(dialog).toBeHidden();
}

test('review the installed guide, publish only that version to a fixture portal, and keep a missed personal call', async ({
  page,
}, info) => {
  const diagnostics: string[] = [];
  page.on('pageerror', (e) => diagnostics.push(e.message));
  const phone = info.project.name === 'phone';
  await page.setViewportSize(phone ? { width: 393, height: 852 } : { width: 1440, height: 940 });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  const jobId = await fixture();
  const snapshot = async (name: string) => {
    if (process.env.SERVICE_GUIDE_PROOF)
      await page.screenshot({ path: `../proof/guide/${name}-${info.project.name}.png` });
  };
  await login(page, 'admin@e2e.test');
  const send = fixtureApi(page);
  const { site } = await send('money/jobs/' + jobId + '/closeout/register');
  const { link } = await send('client-portal/jobs/' + jobId + '/new-link');
  const portal = new URL(link).pathname;
  await page.goto(portal);
  await expect(page.getByTestId('text-portal-job')).toHaveText('Media room');
  await expect(page.getByTestId('card-portal-guide')).toHaveCount(0);
  await snapshot('portal-before');
  await page.goto('/service/sites/' + site.id);
  const edit = page.getByRole('button', { name: /Edit Music player/ });
  await edit.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Owner’s guide instructions').selectOption('music');
  await dialog.getByLabel('Public manufacturer guide').fill('https://example.com/music');
  await dialog.getByLabel('Private configuration reference').fill('Support-123');
  await dialog.getByLabel('Warranty through').fill('2030-01-01');
  await noOverflow(page);
  await page.getByTestId('button-save-equipment').click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Configuration · Support-123')).toBeVisible();
  const warranty = page.getByLabel(/Warranty for Music player/);
  await expect(warranty).toHaveValue('2030-01-01');
  const saving = page.waitForResponse((r) => r.url().includes('/equipment/') && r.request().method() === 'PATCH');
  await warranty.fill('2030-09-15');
  await warranty.blur();
  const saved = await saving;
  expect(saved.ok()).toBeTruthy();
  expect(saved.request().postDataJSON()).toEqual({
    warrantyUntil: '2030-09-15',
    expectedUpdatedAt: expect.any(String),
  });
  await page.reload();
  await expect(warranty).toHaveValue('2030-09-15');
  await expect(page.getByText('Configuration · Support-123')).toBeVisible();
  await page.goto(`/projects/${jobId}?tab=closeout`);
  await page.getByText('Review support and delivery').click();
  await expect(page.getByTestId('link-client-guide-secrets')).toHaveCount(0);
  await page.getByRole('button', { name: 'Verify ProVision' }).click();
  await dialog.getByLabel('ProVision 24/7 number').fill('215-555-0133');
  await dialog.getByLabel('Public service request').fill('https://example.com/request');
  await dialog.getByLabel('Provider document').fill('Provider case 512');
  await dialog.getByLabel('Verified through').fill('2030-01-01');
  await dialog.getByLabel('I confirmed').check();
  await dialog.getByRole('button', { name: 'Verify ProVision' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Record demonstration' }).click();
  await dialog.getByLabel('Play music').check();
  await dialog.getByRole('button', { name: 'Record demonstration' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Show on client portal' }).click();
  await dialog.getByLabel('I reviewed').check();
  await dialog.getByRole('button', { name: 'Show on client portal' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('On client portal', { exact: true })).toBeVisible();
  await page.goto(portal);
  await expect(page.getByTestId('card-portal-guide')).toBeVisible();
  await snapshot('portal-after');
  await page.getByRole('link', { name: 'Open guide' }).click();
  await expect(page.getByRole('heading', { name: 'Your system guide' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Play music' })).toBeVisible();
  await expect(page.getByText('Warranty through Sep 15, 2030')).toBeVisible();
  await expect(page.getByText(/Support-123|INTERNAL ONLY|TEST-10|Private proof/)).toHaveCount(0);
  await expect(page.getByRole('link', { name: '(215) 555-0133' })).toHaveAttribute('href', 'tel:+12155550133');
  await noOverflow(page);
  await snapshot('guide-web');
  for (const width of phone ? [320, 393] : [820, 1440]) {
    await page.setViewportSize({ width, height: 852 });
    await noOverflow(page);
  }
  await page.goto('/');
  const card = page.getByTestId('today-item-service-check-ins-' + jobId);
  await expect(card).toHaveCount(1);
  await card.scrollIntoViewIfNeeded();
  await snapshot('today-due');
  await card.getByRole('link').click();
  await expect(page.getByRole('link', { name: /Call \(215\)/ })).toHaveAttribute('href', 'justcall://+12155550143');
  await noOverflow(page);
  await snapshot('call');
  const ticket = await send('service/tickets', { siteId: site.id, jobId, title: 'Music player replacement' });
  await page.reload();
  await expect(page.getByText('Service follow-up', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /Music player replacement/ })).toHaveAttribute(
    'href',
    '/service/tickets/' + ticket.id,
  );
  await noOverflow(page);
  await page.getByLabel('What happened?').selectOption('no_answer');
  await page.getByLabel('Call back on').fill(new Date(Date.now() + 864e5 * 3).toISOString().slice(0, 10));
  await page.getByRole('button', { name: 'Save outcome' }).click();
  await expect(page.getByText('No check-in due here.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('No check-in due here.')).toBeVisible();
  await page.goto('/service/tickets/' + ticket.id);
  await replacePlayer(page, 'Media room', 'TEST-10');
  await page.getByRole('button', { name: 'Confirm retest' }).click();
  await dialog.getByLabel('What did you test').fill('Played a song and adjusted the volume');
  await dialog.getByRole('button', { name: 'Confirm retest' }).click();
  await page.getByRole('button', { name: 'Review credit' }).click();
  await dialog.getByLabel('Credit status').selectOption('not_required');
  await dialog.getByRole('button', { name: 'Review credit' }).click();
  await expect(page.getByText('No credit needed')).toBeVisible();
  await send('service/tickets', { siteId: site.id, jobId, title: 'Appliance check' });
  const clock = new pg.Client({ connectionString: E2E_DB });
  await clock.connect();
  try {
    await clock.query(
      `with list as (
      insert into timeclock.projects(name,core_project_id) values('Media room',$1) returning id
    ), worker as (
      insert into timeclock.users(first_name,last_name,username) values('Taylor','Test',gen_random_uuid()::text) returning id
    ) insert into timeclock.time_entries(user_id,project_id,clock_in_time,clock_out_time,location_type)
      select worker.id,list.id,(now() at time zone 'UTC')-interval '30 minutes',
        (now() at time zone 'UTC')-interval '10 minutes','service-call' from list,worker`,
      [jobId],
    );
  } finally {
    await clock.end();
  }
  await send('service/tickets/' + ticket.id + '/logs', {
    kind: 'remote_fix',
    minutes: 20,
    free: true,
    workedOn: new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' }).format(
      new Date(Date.now() - 1800_000),
    ),
  });
  await page.reload();
  await page.getByRole('button', { name: 'Assign time to this ticket' }).click();
  await page.getByRole('button', { name: 'Same work' }).click();
  await expect(page.getByText('Matched with Time Clock. Counted once.')).toBeVisible();
  await page
    .getByText('Matched with Time Clock. Counted once.')
    .evaluate((el) => el.scrollIntoView({ block: 'center' }));
  if (process.env.SERVICE_GUIDE_PROOF)
    await expect(page.getByText('Time reviewed', { exact: true })).toHaveCount(0, { timeout: 8000 });
  await snapshot('review');
  await noOverflow(page);
  await page.goto(portal);
  await expect(page.getByTestId('text-portal-job')).toHaveText('Media room');
  await expect(page.getByTestId('card-portal-guide')).toHaveCount(0);
  expect(diagnostics).toEqual([]);
});

test('a read-only equipment register presents warranty dates without edit controls', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.route('**/api/service/sites/readonly', (route) =>
    route.fulfill({
      json: {
        site: { id: 'readonly', name: 'Example' },
        customerName: 'Test client',
        jobs: [],
        tickets: [],
        equipment: [
          { id: 'long', name: 'Media player', quantity: 1, serial: 'X'.repeat(140), warrantyUntil: '2030-09-15' },
        ],
        unifi: { state: 'no_host', label: 'No host' },
        plan: null,
        permissions: { works: false, runs: false },
      },
    }),
  );
  await page.goto('/service/sites/readonly');
  const row = page.getByTestId('row-equipment-long');
  await expect(row.getByText('Sep 15, 2030')).toBeVisible();
  await expect(row.locator('input,button')).toHaveCount(0);
  await expect(page.getByTestId('button-add-equipment')).toHaveCount(0);
  await noOverflow(page);
});

test('three installed players on one line keep their rooms and the replaced serial stays on the same ticket', async ({ page }) => {
  const jobId = await fixture(['UNIT-1001', 'UNIT-1002', 'UNIT-1003']);
  await login(page, 'admin@e2e.test');
  const send = fixtureApi(page);
  const { site } = await send(`money/jobs/${jobId}/closeout/register`);
  await page.goto('/service/sites/' + site.id);
  const units = page.getByTestId('table-site-equipment').getByTestId(/^row-equipment-/);
  const player = (serial: string) => units.filter({ hasText: serial });
  await expect(units).toHaveCount(3);
  const unchanged = ['UNIT-1001', 'UNIT-1003'];
  const unitIds = () => Promise.all(unchanged.map((id) => player(id).getAttribute('data-testid')));
  const originals = await unitIds();
  for (const [serial, room] of [['UNIT-1002', 'Library'], ['UNIT-1003', 'Loft']]) {
    await player(serial).getByRole('button', { name: /Edit Music player/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('Serial')).toHaveValue(serial);
    await dialog.getByLabel('Where').fill(room);
    await dialog.getByTestId('button-save-equipment').click();
    await expect(dialog).toBeHidden();
    await expect(player(serial)).toContainText(room);
  }
  const title = 'Replace the library player';
  const ticket = await send('service/tickets', { siteId: site.id, jobId, title });
  await page.goto('/service/tickets/' + ticket.id);
  await replacePlayer(page, 'Library', 'UNIT-1002');
  const history = page.getByText('Music player · UNIT-1002 → Updated music player · TEST-20', { exact: true });
  await expect(history).toBeVisible();

  // Refresh the original line again after installation. The retired unit must not come back.
  await send(`money/jobs/${jobId}/closeout/register`);
  await page.goto('/service/sites/' + site.id);
  await expect(units).toHaveCount(3);
  await expect(player('UNIT-1002')).toHaveCount(0);
  expect(await unitIds()).toEqual(originals);
  for (const [serial, room] of [['UNIT-1001', 'Media room'], ['TEST-20', 'Library'], ['UNIT-1003', 'Loft']]) {
    const unit = player(serial);
    await expect(unit).toContainText(room);
    if (page.viewportSize()!.width < 640) await unit.getByText('Device identifiers').click();
    await expect(unit.locator('span:visible').filter({ hasText: serial })).toBeVisible();
  }
  await expect(player('TEST-20').getByText('Replacement')).toBeVisible();
  await noOverflow(page);
  await page.getByRole('link', { name: new RegExp(title) }).click();
  await expect(page).toHaveURL(new RegExp('/service/tickets/' + ticket.id + '$'));
  await expect(history).toBeVisible();
  await noOverflow(page);
});

test('an agreement at a different property and a declined plan leave support and service history intact', async ({ page }) => {
  const jobId = await fixture();
  await login(page, 'admin@e2e.test');
  const send = fixtureApi(page);
  const { site } = await send(`money/jobs/${jobId}/closeout/register`);
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const agreement = (id: string) => db.query(
    `insert into core.service_contracts(customer_id,site_id,family,tier,cadence,amount_cents,terms,acceptance,coverage,starts,ends)
      select customer_id,id,'support','priority','monthly',25000,'{}','accepted','active',current_date-1,current_date+30
      from core.service_sites where id=$1`, [id],
  );
  const guide = page.getByTestId('owner-guide');
  const verifyGuide = async (decision: string) => {
    await expect(guide).toContainText('1 installed unit · Coverage unconfirmed');
    await guide.getByText('Review support and delivery').click();
    await expect(guide.getByText(decision, { exact: true })).toBeVisible();
    await expect(guide.getByText(/Support accepted by Service team/)).toBeVisible();
    const opened = page.waitForEvent('popup');
    await guide.getByTestId('link-client-web-guide').click();
    const preview = await opened;
    await expect(preview.getByText('Please confirm what is included before scheduling work.')).toBeVisible();
    await expect(preview.getByText(/Priority|coverage through|INTERNAL ONLY|TEST-10/)).toHaveCount(0);
    await expect(preview.getByText(/Music player/)).toBeVisible();
    await noOverflow(preview);
    await preview.close();
  };
  try {
    const { rows: [other] } = await db.query(`with other as (
      insert into core.properties(customer_id,address1) select customer_id,'Another Street' from core.projects
      where id=$1 returning id,customer_id
    ) insert into core.service_sites(customer_id,property_id,name)
      select customer_id,id,'Other home' from other returning id`, [jobId]);
    expect((await agreement(other.id)).rowCount).toBe(1);
    const ticket = await send('service/tickets', { siteId: site.id, jobId, title: 'Primary home audio check' });
    await page.goto('/service/tickets/' + ticket.id);
    await expect(page.getByTestId('text-ticket-plan')).toHaveText('Verify coverage');
    await expect(page.getByTestId('select-ticket-coverage')).toHaveValue('review');
    await page.goto(`/projects/${jobId}?tab=closeout`);
    await verifyGuide('No confirmed enrollment');

    // First establish that a real agreement for this property is recognized.
    expect((await agreement(site.id)).rowCount).toBe(1);
    await page.reload();
    await expect(guide).toContainText('Priority through');
    await page.getByTestId('button-closeout-plan-declined').click();
    const declinePlan = page.getByRole('dialog', { name: /Client declined the service plan/ });
    await declinePlan.getByRole('textbox').fill('Declined at handover');
    await declinePlan.getByRole('button', { name: 'Record decline' }).click();
    await expect(page.getByTestId('text-closeout-plan')).toHaveText('Service plan declined');
    await verifyGuide('Plan declined');
    await guide.getByRole('link', { name: 'Review units, warranties and equipment guides' }).click();
    await expect(page.getByText('Plan declined', { exact: true })).toBeVisible();
    await expect(page.getByText(/Service team · accepted/)).toBeVisible();
    await expect(page.getByTestId('table-site-equipment')).toContainText('Music player');
    await page.getByRole('link', { name: /Primary home audio check/ }).click();
    await expect(page).toHaveURL(new RegExp('/service/tickets/' + ticket.id + '$'));
    await expect(page.getByTestId('select-ticket-coverage')).toHaveValue('review');
    const followUp = await send('service/tickets', { siteId: site.id, jobId, title: 'Check after handover' });
    await page.goto('/service/tickets/' + followUp.id);
    await expect(page.getByTestId('select-ticket-coverage')).toHaveValue('review');
    await noOverflow(page);
  } finally {
    await db.end();
  }
});
