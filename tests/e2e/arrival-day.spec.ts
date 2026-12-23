import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('Today shows one Eastern delivery day, outstanding ETAs and no returns', async ({ page }, info) => {
  const db = new pg.Client({ connectionString: E2E_DB });
  const id = randomUUID();
  await db.connect();
  // The same test database serves both profiles. Keep earlier specs' parcels out of this preview.
  const previous = (await db.query(`update protrack.packages set is_archived = true
    where is_archived = false and is_return = false and status not in ('processed', 'canceled') returning id`)).rows;
  try {
    await db.query('insert into protrack.users(id) values ($1)', [id]);
    await db.query(`
      with business as (select (now() at time zone 'America/New_York')::date as day)
      insert into protrack.packages(user_id, tracking_number, carrier, name, status, estimated_delivery, actual_delivery, is_return)
      select $1::varchar, $1::varchar || code, 'ups', label, state, estimated, delivered, outbound
      from business, lateral (values
        ('a','Theater amplifier','delivered',day - 1,day - 1 + time '20:36:35',false),
        ('b','Camera mounts','delivered',day,day + time '02:00',false),
        ('c','Rack shelf','delivered',day - 1,day + time '05:00',false),
        ('d','Patch cables','in_transit',day,null,false),
        ('e','Return carton','delivered',day,day + time '05:00',true)
      ) as sample(code,label,state,estimated,delivered,outbound)
    `, [id]);
    await login(page, 'pm@e2e.test');
    await page.goto('/');
    const card = page.getByTestId('card-today-packages');
    await expect(card).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await card.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    if (process.env.JOURNEY_PROOF) {
      await card.screenshot({ path: process.env.JOURNEY_PROOF + '-' + info.project.name + '.png', animations: 'disabled' });
    }
    await expect(card.getByTestId('text-today-count-packages')).toHaveText('2', { timeout: 2000 });
    await expect(card).toContainText('Rack shelf');
    await expect(card).toContainText('Patch cables');
    await expect(card).not.toContainText(/Theater amplifier|Camera mounts|Return carton/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    await card.getByText('Rack shelf').click();
    await expect(page).toHaveURL('/protrack?q=' + id + 'c');
  } finally {
    await db.query('delete from protrack.packages where user_id = $1', [id]);
    await db.query('delete from protrack.users where id = $1', [id]);
    await db.query('update protrack.packages set is_archived = false where id = any($1::varchar[])', [previous.map(p => p.id)]);
    await db.end();
  }
});
