import { expect } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';
import { siteTest } from './schedule-sites';

async function prepareEquipment(jobId: string) {
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  try {
    const { rows: [list] } = await db.query('select id from projects.projects where core_project_id=$1', [jobId]);
    await db.query(`insert into projects.items (project_id, item_name, system, location, last_updated_status_1,
      qty_required, qty_ordered, qty_staged, pickup_location_1, who_supplies_item) values
      ($1, 'Extra Parts & Materials', 'Estimate', null, 'Not Ordered', 1, 0, null, null, null),
      ($1, 'Ceiling speaker', 'Audio', 'Den', 'Staples', 4, 0, null, 'Shelf A4', null),
      ($1, 'TV mount', 'Display', 'Den', 'Not Ordered', 3, 0, 1, null, 'Client'),
      ($1, 'Wall keypad', 'Keypads', 'Den', 'Onsite', 3, 0, 1, null, null),
      ($1, 'Patch cable', 'Network', 'Rack', 'In Transit', 3, 3, 1, null, null),
      ($1, 'Power strip', 'Power', 'Rack', 'Van', 1, 0, 1, null, null)`, [list.id]);
    await db.query(`insert into core.job_lifecycle(job_id, install_start, crew_user_ids)
      select $1, (now() at time zone 'America/New_York')::date, array[id] from core.users where email='tech@e2e.test'`, [jobId]);
  } finally { await db.end(); }
}

for (const role of ['pm', 'tech']) {
  siteTest(`${role} can distinguish quantities to verify from confirmed shortages`, async ({ page, sites, isMobile }, info) => {
    const jobId = sites.confirmed;
    await prepareEquipment(jobId);
    await page.setViewportSize({ width: isMobile ? 393 : 1440, height: isMobile ? 852 : 940 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await login(page, role + '@e2e.test');
    const tech = role === 'tech';
    await page.goto(tech ? '/my-day' : `/projects/${jobId}?tab=readiness`);
    const equipment = tech ? page.getByTestId('my-day-job-' + jobId).locator('section').filter({
      has: page.getByTestId('text-day-equipment'),
    }) : page.getByTestId('card-readiness');
    const rows = equipment.getByTestId('list-readiness-lines').getByRole('listitem');
    await expect(rows).toHaveCount(5);
    await expect(equipment).not.toContainText('Extra Parts & Materials');
    if (process.env.QUANTITY_PROOF) {
      const file = `${process.env.QUANTITY_PROOF}/${role}-${info.project.name}`;
      await page.evaluate(() => document.fonts.ready);
      await equipment.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: file + '.png', animations: 'disabled', scale: 'css' });
      await equipment.screenshot({ path: file + '-equipment.png', animations: 'disabled', scale: 'css' });
    }
    await expect(equipment).toContainText('1 of 5 lines here');
    await expect(equipment.getByTestId('equipment-counts')).toHaveText('2 lines to verify · 1 short · 1 in transit');
    const item = (name: string) => rows.filter({ hasText: name });
    await expect(rows.filter({ hasText: 'short' })).toHaveCount(1);
    await expect(item('Ceiling speaker')).toContainText('NextFab · Den · Shelf A4');
    await expect(item('Ceiling speaker')).toContainText('4 to verify');
    await expect(item('Ceiling speaker')).toContainText('4 required');
    await expect(item('TV mount')).toContainText('Client Supplied');
    await expect(item('TV mount')).toContainText('2 to verify');
    await expect(item('TV mount')).toContainText('1 of 3 here');
    await expect(item('Wall keypad')).toContainText('2 short');
    await expect(item('Wall keypad')).toContainText('1 of 3 here');
    await expect(item('Patch cable')).toContainText('2 in transit');
    await expect(item('Power strip')).toContainText('Here');
    for (const width of isMobile ? [393, 320] : [1440, 820]) {
      await page.setViewportSize({ width, height: 852 });
      await expect.poll(() => equipment.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    }
  });
}
