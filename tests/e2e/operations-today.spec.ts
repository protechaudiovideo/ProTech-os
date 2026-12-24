import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

async function withReview(run: (quote: string) => Promise<void>) {
  const c = new pg.Client({ connectionString: E2E_DB });
  const quote = randomUUID();
  const now = new Date().toISOString();
  await c.connect();
  try {
    await c.query("insert into proposals.clients(id,tenant_id,name,rev,created_at,updated_at) values($1,'protech','Cedar Hill',1,$2,$2)",[quote,now]);
    await c.query("insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at) values($1,'protech',$1,'Cedar Hill theater','proposal',1,$2,$2)",[quote,now]);
    await c.query("insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at) values($1,'protech',$1,$1,1,'presented','2030-01-01','{}',1,$2,$2)",[quote,now]);
    await run(quote);
  } finally {
    await c.query('delete from proposals.quotes where id=$1',[quote]);
    await c.query('delete from proposals.opportunities where id=$1',[quote]);
    await c.query('delete from proposals.clients where id=$1',[quote]);
    await c.query("delete from core.field_standard_examples where example='A rack with labeled ports' and actor_id=(select id from core.users where email='pm@e2e.test')");
    await c.end();
  }
}

async function capture(page:Page, name:string) {
  await expect(page.getByTestId('grid-today')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  if (process.env.JOURNEY_PROOF) {
    await page.screenshot({path: process.env.JOURNEY_PROOF + '-' + name + '.png', animations:'disabled'});
  }
}
test('sales and quality each have an accountable next step on Today', async ({page}, info)=>{
  await login(page, 'admin@e2e.test');
  expect((await page.request.get('/api/proposals/workspace')).ok()).toBe(true);
  await withReview(async () => {
    await page.goto('/');
    await capture(page,info.project.name+'-admin');
    const row=page.getByTestId('card-today-proposal-calls').getByRole('button',{name:/Cedar Hill theater/});
    await row.click();
    const dialog=page.getByRole('dialog');
    await expect(dialog.getByText('What happened?')).toBeVisible();
    await capture(page,info.project.name+'-next');
    await dialog.getByRole('combobox').click();
    await page.getByRole('option',{name:'Missed or canceled'}).click();
    await dialog.getByRole('button',{name:'Record outcome'}).click();
    await expect(row).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('grid-today')).toBeVisible();
    await expect(row).toHaveCount(0);
    await page.request.post('/api/auth/logout', { headers: { Origin: new URL(page.url()).origin } });
    await page.context().clearCookies();
    await login(page, 'pm@e2e.test');
    await page.goto('/');
    const quality=page.getByTestId('card-today-quality-examples');
    await expect(quality).toBeVisible();
    await capture(page,info.project.name+'-pm');
    await quality.getByRole('button').click();
    await dialog.getByLabel('What does a good install look like?').fill('A rack with labeled ports');
    await dialog.getByLabel('What do you check?').fill('Follow labels from one end to the other.');
    await dialog.getByLabel('When should the crew redo it?').fill('Labels are missing at either end.');
    await capture(page,info.project.name+'-example');
    await dialog.getByRole('button',{name:'Save example'}).click();
    await expect(quality).toContainText('Review examples');
    await expect(page.getByTestId('card-today-proposal-calls')).toHaveCount(0);
    await expect(page.request.get('/api/today/conversations').then(r=>r.status())).resolves.toBe(403);
  });
});

test('portal settings clarify that follow-ups are reviewed privately', async ({page}, info) => {
  await login(page,'admin@e2e.test');
  await page.goto('/admin/integrations');
  await page.getByRole('link', {name: /^Client portal/}).click();
  const timing = page.getByTestId('input-client-remind');
  await expect(timing).toBeVisible();
  await expect(page.getByTestId('card-client-portal')).toContainText('No messages are sent automatically.');
  await page.evaluate(() => document.fonts.ready);
  await timing.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  if (process.env.JOURNEY_PROOF) await page.screenshot({path: process.env.JOURNEY_PROOF + '-' + info.project.name + '-timing.png',animations:'disabled'});
});
