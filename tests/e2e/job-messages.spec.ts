import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

async function newJob() {
  const db = new pg.Client({connectionString:E2E_DB});
  await db.connect();
  try {
    const result = await db.query(`with customer as (
      insert into core.customers (display_name,email) values ('Taylor Example','taylor@example.test') returning id
    ), builder as (
      insert into core.contacts (customer_id,name,email,role) select id,'Pat Example','pat@example.test','Builder' from customer returning id
    )
    insert into core.projects (customer_id,name,dtools_stage) select id,'Patio speakers','Install' from customer returning id`);
    return result.rows[0].id;
  } finally {
    await db.end();
  }
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
}

test('a project manager drafts a builder update, checks the exact recipient and cannot approve delivery', async ({page,isMobile}) => {
  await login(page,'pm@e2e.test');
  await page.setViewportSize(isMobile ? {width:320,height:700} : {width:820,height:1180});
  await page.emulateMedia({reducedMotion:'reduce',colorScheme:isMobile?'light':'dark'});
  await page.goto('/projects/'+await newJob());
  const card = page.getByTestId('card-comms');
  await card.getByRole('button',{name:'Draft email'}).click();
  await page.locator('#comm-recipient').selectOption({label:'Builder · Pat Example'});
  await page.locator('#comm-template').selectOption('construction');
  await expect(page.getByRole('dialog')).toContainText('pat@example.test');
  await page.locator('#comm-content').fill('Text me the password.');
  await expect(page.getByRole('button',{name:'Save for review'})).toBeDisabled();
  await page.locator('#comm-content').fill('Can we get in on Friday to measure the wall?');
  await fits(page);
  await page.getByRole('button',{name:'Save for review'}).click();
  const update = page.getByTestId('comm-construction');
  await expect(update).toContainText('Needs review');
  await expect(update).toContainText('Off in settings');
  await update.getByRole('button',{name:'Review message'}).click();
  await expect(page.getByRole('dialog')).toContainText('Builder · pat@example.test');
  await expect(page.getByRole('dialog')).toContainText('Can we get in on Friday');
  await expect(page.getByRole('button',{name:'Approve for delivery'})).toHaveCount(0);
  await fits(page);
  await page.keyboard.press('Escape');
  await update.getByRole('button',{name:'Skip'}).click();
  await expect(update).toHaveCount(0);
  await card.getByRole('button',{name:/Show history/}).click();
  await expect(update).toContainText('Skipped');
});

test('a private form can be submitted only once and the manager can revoke temporary access', async ({page,browser,isMobile}) => {
  await login(page,'pm@e2e.test');
  await page.goto('/projects/'+await newJob()+'?tab=logins');
  await page.getByRole('button',{name:'Create private form'}).click();
  await page.locator('#temporary-expiry').selectOption('4');
  await page.getByRole('button',{name:'Create link'}).click();
  await expect(page.getByText('Private form ready')).toBeVisible();
  await fits(page);
  const link = await page.locator('#private-form').inputValue();
  await page.getByRole('button',{name:'Done'}).click();
  await expect(page.locator('#private-form')).toHaveCount(0);
  const client = await browser.newPage({viewport:isMobile?{width:320,height:700}:page.viewportSize()});
  try {
    await client.goto(link);
    await expect(client.locator('#temporary-user')).toBeVisible();
    expect(new URL(client.url()).hash).toBe('');
    await fits(client);
    await client.locator('#temporary-user').fill('temporary network');
    await client.locator('#temporary-secret').fill('synthetic');
    await client.getByRole('button',{name:'Share with the project team'}).click();
    await expect(client.getByRole('heading',{name:'Temporary access received'})).toBeVisible();
    await client.goto('about:blank');
    await client.goto(link);
    await expect(client.getByRole('alert')).toContainText('unavailable');
  } finally {
    await client.close();
  }
  await page.reload();
  await expect(page.getByTestId('list-logins')).toContainText('Temporary Wi-Fi');
  await expect(page.getByText('Wi-Fi · received')).toBeVisible();
  await page.getByRole('button',{name:'Revoke'}).click();
  await page.getByRole('button',{name:'Revoke access'}).click();
  await expect(page.getByText('Wi-Fi · revoked')).toBeVisible();
  await expect(page.getByText('No logins saved for this job.')).toBeVisible();
});

test('a previously delivered reminder needs explicit approval for another copy', async ({page,isMobile}) => {
  await login(page,'admin@e2e.test');
  await page.setViewportSize(isMobile ? {width:393,height:852} : {width:1440,height:960});
  await page.emulateMedia({reducedMotion:'reduce',colorScheme:'light'});
  const job = await newJob();
  const db = new pg.Client({connectionString:E2E_DB});
  await db.connect();
  const before = (await db.query("select value from core.lifecycle_settings where key='comms'")).rows[0];
  try {
    const settings = (await (await page.request.get('/api/lifecycle/settings')).json()).comms;
    settings.fromEmail = 'team@example.test';
    settings.kinds.reminder.enabled = true;
    await db.query("insert into core.lifecycle_settings(key,value) values('comms',$1) on conflict(key) do update set value=excluded.value", [settings]);
    const path = '/api/lifecycle/jobs/'+job+'/comms';
    const {templates} = await (await page.request.get(path)).json();
    const reminder = templates.find((t:{kind:string;contactId:string|null}) => t.kind === 'reminder' && !t.contactId);
    const body = 'Hi Taylor, is Friday morning still a good time for our visit?';
    await db.query(`insert into core.client_comms (job_id,kind,channel,due_at,recipient,subject,body,dedupe_key,status,context_version,provider_id,acted_at,delivered_at)
      values ($1,'reminder','email',current_date-1,'taylor@example.test',$2,$3,$4,'delivered',$5,'synthetic-receipt',current_date-1,current_date-1)`,
      [job,reminder.subject,body,'prior-'+job,reminder.contextVersion]);
    await page.goto('/projects/'+job);
    const card = page.getByTestId('card-comms');
    await card.getByRole('button',{name:'Draft email'}).click();
    await page.locator('#comm-template').selectOption('reminder');
    await page.locator('#comm-content').fill(body);
    await page.locator('#comm-due').fill(new Date(Date.now()+86400_000).toISOString().slice(0,10)+'T12:00');
    await page.getByRole('button',{name:'Save for review'}).click();
    await card.getByRole('button',{name:'Review message'}).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(body);
    await fits(page);
    await expect(dialog).toContainText('A matching email was delivered');
    await expect(dialog.getByRole('button',{name:'Approve for delivery'})).toHaveCount(0);
    await dialog.getByRole('button',{name:'Approve another copy'}).click();
    await expect(card.getByTestId('comm-reminder')).toContainText('Reviewed');
    expect((await db.query("select count(*)::int as n from core.client_comms where job_id=$1 and status='prepared' and reviewed_at is not null", [job])).rows[0].n).toBe(1);
  } finally {
    if (before) await db.query("update core.lifecycle_settings set value=$1 where key='comms'",[before.value]);
    else await db.query("delete from core.lifecycle_settings where key='comms'");
    await db.end();
  }
});
