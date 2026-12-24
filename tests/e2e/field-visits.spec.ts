import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

async function fixture() {
  const client = new pg.Client({ connectionString: E2E_DB });
  await client.connect();
  try {
    const jobId = (
      await client.query(
        "insert into core.projects(name, status, dtools_stage) values ('Maple House', 'active', 'Accepted') returning id",
      )
    ).rows[0].id as string;
    const listId = (
      await client.query(
        "insert into projects.projects(name, core_project_id) values ('Maple House materials', $1) returning id",
        [jobId],
      )
    ).rows[0].id;
    await client.query(
      `insert into projects.items(project_id, item_name, location, system, qty_required, qty_staged, qty_ordered, last_updated_status_1, estimated_arrival_date)
      values ($1,'Network switch','Utility room','Network',1,1,1,'NextFab',null),
             ($1,'Theater amplifier','Theater','Audio',1,0,1,'In Transit',(now() at time zone 'America/New_York')::date+5)`,
      [listId],
    );
    return jobId;
  } finally {
    await client.end();
  }
}

async function courier(page: Page, jobId: string, action: 'plan' | 'receive') {
  const client = new pg.Client({ connectionString: E2E_DB });
  await client.connect();
  const [previous] = (await client.query("select enabled from projects.feature_settings where id='inventory_app'"))
    .rows;
  try {
    await client.query(
      "insert into projects.feature_settings(id,enabled) values('inventory_app',true) on conflict(id) do update set enabled=true",
    );
    const [part] = (
      await client.query(
        `
      select i.id, i.estimated_arrival_date::date::text eta, r.id as requirement, r.revision from projects.items i
      join projects.projects p on i.project_id=p.id
      left join purchasing.room_requirements r on r.item_id=i.id and r.archived_at is null
      where p.core_project_id=$1 and i.location='Theater'`,
        [jobId],
      )
    ).rows;
    const response = await page.request.post('/api/inventory/staging', {
      headers: { Origin: new URL(page.url()).origin },
      data: {
        eventId: randomUUID(),
        change:
          action === 'receive'
            ? {
                action,
                requirementId: part.requirement,
                revision: part.revision,
                quantity: 1,
                proof: 'Package handed to the receiver at the site.',
                holder: 'Receiving lead',
                keepBox: true,
              }
            : {
                action,
                itemId: part.id,
                existing: part.requirement ? { requirementId: part.requirement, revision: part.revision } : undefined,
                room: 'Theater',
                quantity: 1,
                phase: 'commissioning',
                benchRequired: false,
                leadDays: 3,
                shippingDays: 1,
                testDays: 0,
                stagingDays: 1,
                returnDays: 30,
                eta: part.eta,
                courier: { eta: part.eta, receiver: 'Receiving lead', fallback: 'Collect from the local depot' },
              },
      },
    });
    expect(response.status(), await response.text()).toBe(200);
  } finally {
    if (previous)
      await client.query("update projects.feature_settings set enabled=$1 where id='inventory_app'", [
        previous.enabled,
      ]);
    else await client.query("delete from projects.feature_settings where id='inventory_app'");
    await client.end();
  }
}

async function inspect(page: Page, label: string) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(1);
  if (process.env.VISIT_PROOF) {
    await page.screenshot({ path: process.env.VISIT_PROOF + '/' + label + '.png', animations: 'disabled' });
  }
}

test('project managers plan a room visit and preserve reasons to return', async ({ page }, info) => {
  const phone = info.project.name === 'phone';
  await page.setViewportSize(phone ? { width: 393, height: 852 } : { width: 1440, height: 950 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const jobId = await fixture();
  await login(page, 'pm@e2e.test');
  await page.goto('/projects/' + jobId + '?tab=readiness');
  await expect(page.getByTestId('card-readiness')).toContainText('Theater amplifier');
  const area = page.getByTestId('field-visits');
  await expect(area).toContainText('Room visits');
  const dialog = page.getByRole('dialog');
  const last = page.getByTestId('visit-submit');
  await page.getByTestId('visit-add').click();
  await expect(dialog).toBeVisible();
  await page.getByTestId('visit-room').selectOption({ label: 'Utility room' });
  await page.getByTestId('visit-goal').fill('Connect the network switch');
  await page.getByTestId('visit-leave').fill('Check the uplink and label the patch cords.');
  await dialog.getByRole('checkbox', { name: 'Terry Tech' }).check();
  await dialog.getByRole('checkbox', { name: /Network switch/ }).check();
  await expect(dialog).toContainText('Tentative only');
  await last.click();
  await expect(dialog).toBeHidden();
  await expect(area).toContainText('Network switch');
  await expect(area).toContainText('On hold');
  await page.getByTestId('visit-check-site').click();
  await page.getByTestId('visit-outcome').selectOption('pending');
  await page.getByTestId('visit-note').fill('Confirm utility room access with the builder.');
  await last.click();
  await expect(dialog).toBeHidden();
  const utility = area.locator('[data-testid^="visit-row-"]').filter({ hasText: 'Utility room' });
  await expect(utility).toContainText('Follow up');
  await utility.click();
  await page.getByTestId('visit-add').click();
  await page.getByTestId('visit-room').selectOption({ label: 'Theater' });
  await page.getByTestId('visit-phase').selectOption('commissioning');
  await page.getByTestId('visit-goal').fill('Verify movie and game audio');
  await page.getByTestId('visit-leave').fill('Verify playback from each source.');
  await dialog.getByPlaceholder('One expected result per line').fill('Switch between movie and game audio');
  await dialog.getByRole('checkbox', { name: 'Terry Tech' }).check();
  await last.click();
  await expect(dialog).toBeHidden();
  await expect(area).toContainText('Theater amplifier');
  await expect(area).toContainText('Switch between movie and game audio');
  const theater = area.locator('[data-testid^="visit-row-"]').filter({ hasText: 'Theater' });
  await theater.click();
  await courier(page, jobId, 'plan');
  await page.reload();
  await expect(utility).toContainText('Confirm utility room access with the builder.');
  await expect(theater).toContainText('On hold');
  await page.getByTestId('card-readiness').evaluate((el) => el.closest('div.grid')?.scrollIntoView({ block: 'start' }));
  await inspect(page, 'after-' + info.project.name);
  await theater.click();
  await area.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await inspect(page, 'detail-' + info.project.name);
  const gear = area.locator('section').filter({ hasText: 'Gear for this visit' });
  await expect(gear).toContainText('0 received · 0 usable · 0 staged');
  await expect(gear).toContainText('Courier due on site');
  await expect(gear).toContainText('Receiving lead');
  await expect(gear).toContainText('Collect from the local depot');
  await expect(gear).toContainText('Waiting');
  if (process.env.VISIT_PROOF)
    await gear.screenshot({
      path: process.env.VISIT_PROOF + '/courier-' + info.project.name + '.png',
      animations: 'disabled',
    });
  await courier(page, jobId, 'receive');
  await page.reload();
  await theater.click();
  await expect(gear).toContainText('1 received · 0 usable · 0 staged');
  await expect(gear).not.toContainText('Courier due');
  await expect(gear).toContainText('Waiting');
  await page.setViewportSize({ width: phone ? 320 : 820, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.getByTestId('visit-edit').click();
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await inspect(page, 'edit-' + info.project.name);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.getByTestId('visit-cancel').click();
  await page.getByTestId('visit-note').fill('Postpone until the job is approved.');
  await last.click();
  await expect(dialog).toBeHidden();
  await expect(theater).toHaveCount(0);
  await page.getByRole('button', { name: 'Show cancelled visits' }).click();
  await expect(theater).toContainText('Cancelled');

  await page.request.post('/api/auth/logout', { headers: { Origin: new URL(page.url()).origin } });
  await page.context().clearCookies();
  await login(page, 'tech@e2e.test');
  await page.goto('/projects/' + jobId + '?tab=readiness');
  await expect(utility).toContainText('Follow up');
  await expect(page.getByTestId('visit-add')).toHaveCount(0);
  await utility.click();
  await expect(page.getByTestId('visit-check-site')).toHaveCount(0);
  await expect(page.getByTestId('visit-check-dispatch')).toHaveCount(0);
  await page.getByTestId('visit-check-work').click();
  await expect(page.getByTestId('visit-outcome').locator('[value="passed"]')).toBeDisabled();
  await page.getByTestId('visit-outcome').selectOption('pending');
  await page.getByTestId('visit-owner').selectOption({ label: 'Terry Tech' });
  await page.getByTestId('visit-note').fill('Return to verify the connection after access clears.');
  await last.click();
  await expect(dialog).toBeHidden();
  await expect(area).toContainText('Return to verify the connection after access clears.');
  await inspect(page, 'crew-' + info.project.name);
});
