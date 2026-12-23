import { test, expect } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('an owner keeps a documented equipment fix separate from a company standard', async ({ page }, info) => {
  await page.setViewportSize(
    info.project.name === 'phone' ? { width: 393, height: 852 } : { width: 1440, height: 980 },
  );
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const model = 'A-70' + (info.project.name === 'phone' ? 'B' : 'A');
  try {
    await db.query(
      "insert into core.engineering_settings(environment,approver_id) select 'test',id from core.users where email='admin@e2e.test' on conflict do nothing",
    );
    await db.query("insert into core.engineering_observations(incident,issue,parts) values ($1,'fit',$2)", [
      'review-' + model,
      JSON.stringify([{ brand: 'Vista', model }]),
    ]);
  } finally {
    await db.end();
  }
  await page.goto('/proposals/engineering');
  const lessons = page.locator('.eng-observations');
  await lessons.locator('summary').first().click();
  const target = lessons.locator('.eng-observation').filter({ hasText: model });
  await target.locator('summary').click();
  await target.getByLabel('Technical document URL').fill('https://example.test/hardware');
  await target.getByLabel('Supporting passage').fill('The original plate covers the recessed power outlet.');
  await target.getByLabel('Fix or next test').fill('Retest the alternate plate with the recessed outlet.');
  await page.evaluate(() => document.fonts.ready);
  await lessons.evaluate((e) => e.scrollIntoView({ block: 'start' }));
  if (process.env.DESIGN_PROOF)
    await page.screenshot({
      path: process.env.DESIGN_PROOF + '/' + info.project.name + '-lesson-after.png',
      animations: 'disabled',
    });
  await target.getByLabel('Approved standard in Notion').fill('https://www.notion.so/tools/Mount-examples');
  await target.getByLabel('I verified this evidence').check();
  await target.getByRole('button', { name: 'Confirm check' }).click();
  await expect(target.getByLabel('I verified the company standard')).not.toBeChecked();
  await target.getByLabel('I verified the company standard').check();
  await target.getByRole('button', { name: 'Confirm check' }).click();
  await expect(target).toHaveCount(0);
  await lessons.getByRole('button', { name: 'Confirmed' }).click();
  await expect(target).toContainText('Standard linked');
  await target.locator('summary').click();
  await expect(target).toContainText('Reviewed by');
  await expect(target.getByLabel('Fix or next test')).toHaveValue(
    'Retest the alternate plate with the recessed outlet.',
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});
