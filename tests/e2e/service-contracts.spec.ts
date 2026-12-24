import { openSection } from './nav';
import { test, expect } from '@playwright/test';
import { login } from './login';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';

test('service contract navigation, responsive layout and keyboard search', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'All three widths exercised in one run');
  test.setTimeout(100000);
  await login(page, 'admin@e2e.test');
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const { id } = (await db.query("select id from core.customers where number='C-1001'")).rows[0];
  const site = (
    await db.query(
      "insert into core.service_sites(customer_id,name,address) values($1,'Garden House','800 Example Avenue, West Building, Suite 520, Philadelphia') returning id",
      [id],
    )
  ).rows[0];
  await db.query(
    `insert into core.service_contracts(customer_id,site_id,family,tier,cadence,amount_cents,terms,acceptance,coverage,starts,ends,paid_through,next_bill,billing_owner)
 values($1,$2,'support','priority','annual',182520,'{"benefits":["Remote support"],"responseMinutes":60,"hours":"Weekdays","noticeDays":0,"cancellation":"By written request"}','accepted','active',current_date-10,current_date+354,current_date+354,current_date+355,'manual'),
 ($1,$2,'monitoring','intrusion_fire','monthly',6000,'{}','pending','pending',null,null,null,null,'external')`,
    [id, site.id],
  );
  await db.end();
  for (const [name, width, height] of [
    ['desktop', 1440, 960],
    ['tablet', 820, 1180],
    ['phone', 390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const theme of ['light', 'dark']) {
      const capture = async (label: string) => {
        await page.evaluate((theme) => document.documentElement.classList.toggle('dark', theme === 'dark'), theme);
        await page.evaluate(() => document.fonts.ready);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          name + ' ' + label,
        ).toBeLessThanOrEqual(1);
        if (process.env.SERVICE_PROOF)
          await page.screenshot({ path: process.env.SERVICE_PROOF + '/after-' + label + name + '-' + theme + '.png' });
      };
      await page.goto('/service');
      await expect(page.getByTestId('stat-open')).toBeVisible();
      await capture('');
      await openSection(page, 'tab-service-contracts');
      const search = page.getByRole('searchbox', { name: 'Search agreements' });
      await expect(search).toHaveCount(1);
      await expect(page.getByRole('button', { name: 'Go back' })).toHaveCount(1);
      await search.focus();
      await page.keyboard.type('Example Avenue');
      await expect(
        page
          .getByRole('link', { name: /Example Avenue.*Priority/ })
          .filter({ visible: true })
          .first(),
      ).toBeVisible();
      await capture('contracts-');
      await page
        .getByRole('link', { name: /Example Avenue.*Priority/ })
        .filter({ visible: true })
        .first()
        .click();
      await expect(page.getByText('Billing and activation')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Go back' })).toHaveCount(1);
      await expect(page.getByRole('link', { name: /← Contracts/ })).toHaveCount(0);
      await capture('detail-');
      await page.goto('/service/overview');
      await expect(page.getByText('Needs attention')).toBeVisible();
      await capture('overview-');
    }
  }
});
