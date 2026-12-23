import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

async function assignment(name = 'Garden studio') {
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  try {
    const { rows: [job] } = await db.query<{id: string}>('insert into core.projects(name) values ($1) returning id', [name]);
    await db.query(`insert into core.job_lifecycle(job_id, install_start, crew_user_ids)
      select $1, (now() at time zone 'America/New_York')::date, array_agg(id) from core.users where email in ('tech@e2e.test', 'pm@e2e.test')`, [job.id]);
    return job.id;
  } finally { await db.end(); }
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
}

test('one on-site lead reviews a crew note, resumes an interrupted report, corrects the same part and closes work', async ({ page, browser, isMobile }) => {
  test.setTimeout(70000);
  if (isMobile) await page.setViewportSize({ width: 360, height: 780 });
  const id = await assignment();
  const path = '/api/lifecycle/jobs/' + id + '/daily-reports';
  const job = page.getByTestId('my-day-job-' + id);
  await login(page, 'pm@e2e.test');
  await page.goto('/my-day');
  await job.getByTestId('button-day-report').click();
  await expect(job.getByTestId('report-lead')).toContainText('Pat Manager');
  await job.getByTestId('confirm-lead').click();
  await expect(job.getByTestId('input-report-done')).toBeVisible();
  await fits(page);
  const helper = await browser.newPage({ viewport: page.viewportSize(), isMobile, hasTouch: isMobile });
  try {
    await login(helper, 'tech@e2e.test');
    await helper.goto('/my-day');
    const crew = helper.getByTestId('my-day-job-' + id);
    await crew.getByTestId('button-day-report').click();
    await crew.getByTestId('crew-note').fill('Need the wall mount.');
    await crew.getByTestId('save-crew-note').click();
    await expect(crew.getByText('Need the wall mount.')).toBeVisible();
    await expect(crew.getByTestId('button-submit-report')).toHaveCount(0);
    await fits(helper);
  } finally { await helper.close(); }
  await page.goto('/');
  await expect(page.getByTestId('card-today-daily-reports')).toContainText('Garden studio');
  await page.goto('/my-day');
  await job.getByTestId('button-day-report').click();
  await expect(job.getByText('Need the wall mount.')).toBeVisible();
  await job.getByTestId('input-report-done').fill('Ran cable.');
  await job.getByTestId('input-report-left').fill('Clean the wall.');
  await job.getByTestId('button-add-to-order').click();
  await job.getByTestId('input-to-order-0').fill('Wall mount');
  await expect(job.getByTestId('button-submit-report')).toBeDisabled();
  await job.getByTestId('report-changeOrders-none').click();
  await job.getByTestId('report-scopeChanges-unsure').click();
  await fits(page);
  await page.route('**' + path, route => route.abort('internetdisconnected'));
  await job.getByTestId('button-submit-report').click();
  await expect(job.getByRole('alert')).toContainText('connection');
  await page.unroute('**' + path);
  await page.reload();
  await job.getByTestId('button-day-report').click();
  await expect(job.getByTestId('input-to-order-0')).toHaveValue('Wall mount');
  await job.getByTestId('button-submit-report').click();
  await expect(job.getByTestId('button-day-report')).toContainText('Report filed');
  const saved = (await (await page.request.get(path+'/day')).json()).report;
  await job.getByTestId('button-day-report').click();
  await job.getByTestId('input-to-order-0').fill('Low profile wall mount');
  await job.getByTestId('button-submit-report').click();
  await expect(job.getByTestId('button-day-report')).toContainText('Report filed');
  const corrected = (await (await page.request.get(path+'/day')).json()).report;
  expect(corrected.id).toBe(saved.id);
  expect(corrected.toOrder).toEqual([{ item:'Low profile wall mount', quantity:1, issueId:saved.toOrder[0].issueId }]);
  const action = page.locator('[data-testid^="report-issue-"]').filter({ hasText: 'Clean the wall.' }).first();
  await action.getByRole('button', { name:'Mark follow-up done' }).click();
  await expect(action).toHaveCount(0);
  await fits(page);
  await page.goto('/projects/' + id + '?tab=reports');
  await expect(page.getByTestId('card-report-' + saved.id)).toContainText('Low profile wall mount');
  await fits(page);
});

test('a simulated formatter keeps the lead’s two stops separate and waits for a personal review of each', async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 720 });
  await login(page, 'pm@e2e.test');
  const ids = [await assignment('Loft visit'), await assignment('Studio visit')];
  const manager = (await (await page.request.get('/api/lifecycle/people')).json()).find((p: { name: string }) => p.name === 'Pat Manager');
  const date = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const base = (id: string) => '/api/lifecycle/jobs/' + id + '/daily-reports';
  const recorded: string[][] = [];
  const texts = ['Check the receiver.', 'Complete the trim.'];
  for (const [index, id] of ids.entries()) {
    const lead = await page.request.put(base(id) + '/lead', {
      data: { date, revision: 0, leadId: manager.id, attendeeIds: [manager.id] },
    });
    expect(lead.status()).toBe(200);
    await page.route('**' + base(id) + '/day*', async route => {
      const data = await (await route.fetch()).json();
      if (recorded.length) data.draft = {
        id: '295c16d9-e142-4a03-8444-d8a096da7f0d', jobId: id, date, toOrder: [], scopeChanges: [],
        sections: { done: '', left: texts[index], wentWell: '', didntGoWell: '', notes: '', changeOrders: '' },
      };
      await route.fulfill({ json: data });
    });
  }
  await page.route('**/api/lifecycle/my-day', async route => {
    const day = await (await route.fetch()).json();
    day.jobs = day.jobs.filter((j: { id: string }) => ids.includes(j.id));
    await route.fulfill({ json: { ...day, dictationEnabled: true } });
  });
  // Intercept before the request can reach the server. No credentials or provider calls.
  await page.route('**/api/lifecycle/daily-reports/organize', async route => {
    recorded.push(route.request().postDataJSON().jobIds);
    await route.fulfill({ json: { reused: false } });
  });
  await page.goto('/my-day');
  await page.getByRole('button', { name: 'Dictate reports' }).click();
  await page.getByLabel('Dictation', { exact: true }).fill('Job one. Check the receiver. Job two. Complete the trim.');
  const organize = page.getByRole('button', { name: 'Organize notes' });
  await expect(organize).toBeDisabled();
  await expect(page.getByRole('checkbox', { name: /Job 1/ })).toBeDisabled();
  await page.getByRole('checkbox', { name: /one paid OpenAI request/ }).click();
  await fits(page);
  await organize.click();
  for (const [index, id] of ids.entries()) {
    const review = index === 0 ? 'Review Loft visit' : 'Review Studio visit';
    await page.getByRole('button', { name: review }).click();
    const job = page.getByTestId('my-day-job-' + id);
    await expect(job.getByTestId('input-report-left')).toHaveValue(texts[index]!);
    await expect(job.getByTestId('button-submit-report')).toBeDisabled();
    await expect(job.getByText('OpenAI draft')).toBeVisible();
    await fits(page);
    expect((await (await page.request.get(base(id) + '/day')).json()).filed).toBe(false);
  }
  expect(recorded).toEqual([ids]);
});

test('a pending copy resumes only for the original sign-in on a shared tablet', async ({ page }) => {
  const id = await assignment('Shared tablet visit');
  const url = '/api/lifecycle/jobs/' + id + '/daily-reports';
  const job = page.getByTestId('my-day-job-' + id);
  await login(page, 'pm@e2e.test');
  await page.goto('/my-day');
  await job.getByTestId('button-day-report').click();
  await job.getByTestId('confirm-lead').click();
  const input = job.getByTestId('input-report-done');
  const privateNote = 'Private pending fixture, keep with this sign-in.';
  await input.fill(privateNote);
  await expect(job.getByText(/Pending copy saved for this sign-in/)).toBeVisible();
  const storage = await page.evaluate(() => JSON.stringify(sessionStorage));
  expect(storage).toContain('report-v2');
  expect(storage).not.toContain(privateNote);
  const leadData = await (await page.request.get(url + '/day')).json();
  expect(leadData.pendingKey).toBeTruthy();
  expect(storage).not.toContain(leadData.pendingKey);
  await page.reload();
  await job.getByTestId('button-day-report').click();
  await expect(input).toHaveValue(privateNote);
  const techId = (await (await page.request.get('/api/lifecycle/people')).json()).find((p:{name:string}) => p.name === 'Terry Tech').id;
  const handoff = await page.request.put(url + '/lead', {
    data: { date: leadData.date, revision: leadData.revision, leadId: techId, attendeeIds: [techId] },
  });
  expect(handoff.status()).toBe(200);
  await page.request.post('/api/auth/logout');
  await login(page, 'tech@e2e.test');
  await page.goto('/my-day');
  await job.getByTestId('button-day-report').click();
  await expect(input).toHaveValue('');
  const next = await (await page.request.get(url + '/day')).json();
  expect(next.pendingKey).not.toBe(leadData.pendingKey);
  expect(JSON.stringify(next)).not.toContain(privateNote);
  expect((await page.locator('body').innerText())).not.toContain(privateNote);
  await fits(page);
});

test('Today opens the missing date and carries an unresolved part until the owner verifies it', async ({ page }) => {
  const id = await assignment('Return trip');
  const list = new pg.Client({connectionString:E2E_DB});
  await list.connect();
  let crowded: string[] = [];
  try {
    await list.query("insert into projects.projects(name,core_project_id) values ('Return trip',$1)", [id]);
    const { rows } = await list.query<{job_id:string}>(`with jobs as (
      insert into core.projects(name) select 'Earlier work ' || i from generate_series(1,7) i returning id
    ) insert into core.daily_report_days(job_id, report_date)
      select id,(now() at time zone 'America/New_York')::date - 3 from jobs returning job_id`);
    crowded = rows.map(row => row.job_id);
  } finally { await list.end(); }
  try {
    const url = '/api/lifecycle/jobs/' + id + '/daily-reports';
    await login(page, 'pm@e2e.test');
    const today = (await (await page.request.get('/api/today')).json()).date;
    const date = new Date(new Date(today + 'T12:00:00Z').valueOf()-86400000).toISOString().slice(0,10);
    const manager = (await (await page.request.get('/api/lifecycle/people')).json()).find((p: {name:string}) => p.name === 'Pat Manager');
    expect((await page.request.put(url + '/lead', {
      data: { date, revision:0, leadId: manager.id, attendeeIds:[manager.id] },
    })).status()).toBe(200);
    const card = page.getByTestId('card-today-report-followups');
    const action = card.locator('a[href="/projects/'+id+'?tab=reports&reportDate='+date+'"]');
    async function showAll() {
      await page.goto('/');
      await expect(card.getByRole('link')).toHaveCount(6);
      await card.getByRole('button',{name:/Show [0-9]+ more/}).click();
      await expect(card.getByRole('button',{name:'Show fewer'})).toBeVisible();
    }
    await showAll();
    await expect(action).toContainText('Overdue');
    await action.click();
    await expect(page.locator('input[type=date]').first()).toHaveValue(date);
    await page.getByTestId('button-new-report').click();
    await page.getByTestId('input-report-done').fill('Reviewed the equipment.');
    await page.getByTestId('button-add-to-order').click();
    await page.getByTestId('input-to-order-0').fill('Speaker bracket');
    await page.getByTestId('report-changeOrders-none').click();
    await page.getByTestId('report-scopeChanges-none').click();
    await page.getByTestId('button-submit-report').click();
    await expect(page.getByTestId('button-new-report')).toContainText('Correct report');
    await showAll();
    await expect(action).toContainText('Speaker bracket');
    await action.click();
    await expect(page.locator('input[type=date]').first()).toHaveValue(date);
    await expect(page.getByText(/Waiting for Purchasing/)).toBeVisible();
    await expect(page.getByTestId('card-purchase-requests')).toContainText('Check Purchasing for order status.');
    await expect(page.getByRole('button', {name:'Mark follow-up done'})).toHaveCount(0);
    await fits(page);
    const read = new pg.Client({connectionString:E2E_DB});
    await read.connect();
    try {
      const {rows:[part]} = await read.query('select id from purchasing.requests where core_project_id=$1',[id]);
      expect((await page.request.post('/api/purchasing/requests/'+part.id+'/cancel', {
        data:{note:'Confirmed the bracket is already in the kit.'}
      })).status()).toBe(200);
    } finally { await read.end(); }
    await page.reload();
    await page.getByRole('button', {name:'Mark follow-up done'}).click();
    await expect(page.getByRole('button', {name:'Reopen follow-up'})).toBeVisible();
    await showAll();
    await expect(page.getByTestId('card-today-report-followups')).toBeVisible();
    await expect(action).toHaveCount(0);
    await fits(page);
  } finally {
    const cleanup = new pg.Client({connectionString:E2E_DB});
    await cleanup.connect();
    try { await cleanup.query('delete from core.projects where id=any($1::uuid[])', [crowded]); }
    finally { await cleanup.end(); }
  }
});

test('a lead reviews an existing request, then marks a second identical part as a distinct need', async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 720 });
  const id = await assignment('Open request fixture');
  const db = new pg.Client({ connectionString:E2E_DB });
  await db.connect();
  try {
    const { rows:[list] } = await db.query("insert into projects.projects(name,core_project_id) values ('Mounts',$1) returning id", [id]);
    await db.query(`insert into purchasing.requests(project_id,core_project_id,source,status,item_name,quantity,note)
      values ($1,$2,'technician','flagged','Wall mount',1,'Office only fixture')`, [list.id,id]);
    await login(page,'pm@e2e.test');
    await page.goto('/my-day');
    const job = page.getByTestId('my-day-job-' + id);
    await job.getByTestId('button-day-report').click();
    await job.getByTestId('confirm-lead').click();
    await job.getByTestId('input-report-done').fill('Checked the wall.');
    await job.getByTestId('button-add-to-order').click();
    await job.getByTestId('input-to-order-0').fill('Wall mount');
    await job.getByTestId('report-changeOrders-none').click();
    await job.getByTestId('report-scopeChanges-none').click();
    const submit = job.getByTestId('button-submit-report');
    await expect(submit).toBeDisabled();
    await expect(job).not.toContainText('Office only fixture');
    const match = job.getByRole('button',{name:'Use this existing item'});
    await expect(match).toBeVisible();
    await fits(page);
    await match.click();
    await expect(submit).toBeDisabled();
    await job.getByLabel(/Why is this the same/).fill('Same mount for the living room screen.');
    await job.getByRole('button',{name:'Link job evidence'}).click();
    await expect(job).toContainText('No eligible sources for this day.');
    await job.getByRole('button',{name:'Hide evidence'}).click();
    // Simulate a source the server no longer recognizes. A stale proof must
    // never block the report once the lead removes that link.
    const path = '**/api/lifecycle/jobs/'+id+'/daily-reports/sources*';
    const href = '/projects/'+id+'?tab=readiness&visit='+id;
    await page.route(path, route => route.fulfill({json:[{
      id:'a'.repeat(64),kind:'test',label:'Loft · Cable performance test · pending',href,visitId:id,
    }]}));
    await job.getByRole('button',{name:'Link job evidence'}).click();
    await expect(job.getByRole('link',{name:/Open Test/})).toHaveAttribute('href',href);
    await job.getByRole('checkbox',{name:/Cable performance test/}).click();
    await expect(job.getByRole('button',{name:/Hide evidence/})).toContainText('1');
    await fits(page);
    await submit.click();
    await expect(job).toContainText('A source changed or is no longer available.');
    await page.unroute(path);
    await job.getByRole('button',{name:'Remove links'}).click();
    await submit.click();
    await expect(job.getByTestId('button-day-report')).toContainText('Report filed');
    const records = async () => (await db.query(
      'select source,status,issue_ref,note from purchasing.requests where core_project_id=$1 order by created_at',[id])).rows;
    expect(await records()).toMatchObject([{ source:'technician',status:'flagged',issue_ref:expect.any(String),note:'Office only fixture' }]);
    await job.getByTestId('button-day-report').click();
    await job.getByTestId('button-add-to-order').click();
    await job.getByTestId('input-to-order-1').fill('Wall mount');
    await job.getByRole('checkbox',{name:/separate request/}).click();
    await expect(submit).toBeDisabled();
    await job.getByLabel(/Why is this separate/).fill('A second mount is needed in the den.');
    await submit.click();
    await expect(job.getByTestId('button-day-report')).toContainText('Report filed');
    await page.goto('/projects/'+id+'?tab=reports');
    await expect(page.getByTestId('report-followups')).toContainText('Same mount for the living room screen.');
    await expect(page.getByTestId('report-followups')).toContainText('A second mount is needed in the den.');
    const all = await records();
    expect(all).toHaveLength(2);
    expect(all[0].issue_ref).not.toBe(all[1].issue_ref);
    expect(all[1]).toMatchObject({ source:'daily_report',status:'open' });
    await fits(page);
  } finally { await db.end(); }
});
