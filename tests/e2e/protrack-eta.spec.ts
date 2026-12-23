import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

// Seed exact carrier times without running any notification or carrier code.
async function withEstimates(page: Page, run: () => Promise<void>) {
  await login(page, 'tech@e2e.test');
  const user = await (await page.request.get('/api/protrack/auth/user')).json();
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  try {
    await db.query(`insert into protrack.packages
      (id, user_id, tracking_number, name, carrier, status, estimated_delivery, actual_delivery, last_updated) values
      ('eta-midnight', $1, 'PKG-87815', 'Receiver', 'ups', 'in_transit', '2026-12-16 00:00', null, '2026-12-08 22:00'),
      ('eta-noon', $1, 'PKG-87816', 'Mounting kit', 'ups', 'in_transit', '2026-12-17 12:00', null, '2026-12-08 21:00'),
      ('eta-timed', $1, 'PKG-87817', 'Speaker cable', 'ups', 'in_transit', '2026-12-19 02:00', null, '2026-12-08 20:00'),
      ('eta-actual', $1, 'PKG-87818', 'Speakers', 'ups', 'delivered', '2026-12-16 12:00', '2026-12-08 00:00', '2026-12-08 19:00'),
      ('eta-missing', $1, 'PKG-87819', 'Wall plate', 'ups', 'delivered', '2026-12-16 12:00', null, '2026-12-08 18:00')`, [user.id]);
    await page.clock.setFixedTime(new Date('2026-12-08T23:30:00Z'));
    await page.goto('/protrack');
    await run();
  } finally {
    await db.query("delete from protrack.packages where user_id = $1 and id in ('eta-midnight', 'eta-noon', 'eta-timed', 'eta-actual', 'eta-missing')", [user.id]);
    await db.end();
  }
}

async function capture(page: Page, name: string) {
  if (process.env.ETA_PROOF) {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: process.env.ETA_PROOF + '/' + name + '.png', scale: 'css', animations: 'disabled' });
  }
}

for (const timezoneId of ['America/New_York', 'Pacific/Kiritimati']) {
  test.describe(timezoneId, () => {
    test.use({ timezoneId });

    test('calendar days, timed estimates and delivery scans agree in the list, cards and CSV', async ({ page, isMobile }) => {
      await page.setViewportSize({ width: isMobile ? 393 : 1440, height: isMobile ? 852 : 960 });
      await withEstimates(page, async () => {
        if (!isMobile) {
          const row = (id: string) => page.getByTestId('list-row-package-eta-' + id);
          await expect(row('actual')).toBeVisible();
          if (timezoneId === 'America/New_York') await capture(page, 'desktop-list');
          expect.soft(await row('actual').innerText()).toContain('Dec 7, 7:00 PM');
          expect.soft(await row('missing').innerText()).toContain('Time unavailable');
          expect.soft(await row('midnight').innerText()).toContain('Wed, Dec 16');
          expect.soft(await row('timed').innerText()).toContain('Fri, Dec 18');
          const download = page.waitForEvent('download');
          await page.getByTestId('button-export-csv').click();
          const file = await download;
          const csv = await readFile((await file.path())!, 'utf8');
          expect.soft(csv).toContain('"Receiver","in_transit","12/16/2026"');
          expect.soft(csv).toContain('"Mounting kit","in_transit","12/17/2026"');
          expect.soft(csv).toContain('"Speaker cable","in_transit","12/18/2026"');
          await page.getByTestId('button-view-grid').click();
        }
        await expect(page.getByTestId('text-eta-eta-midnight')).toHaveText('Wed, Dec 16');
        await expect(page.getByTestId('text-eta-eta-noon')).toHaveText('Thu, Dec 17');
        await expect(page.getByTestId('text-delivery-time-eta-actual')).toHaveText('Dec 7, 7:00 PM');
        await expect(page.getByTestId('text-delivery-time-eta-missing')).toHaveText('Time unavailable');
        await page.getByTestId('text-eta-eta-timed').scrollIntoViewIfNeeded();
        if (timezoneId === 'America/New_York') await capture(page, isMobile ? 'phone-card' : 'desktop-card');
        await expect(page.getByTestId('text-eta-eta-timed')).toHaveText('Fri, Dec 18');
      });
    });

    test('a technician can open, select, reopen and clear a carrier day without shifting it', async ({ page, isMobile }) => {
      await page.setViewportSize({ width: isMobile ? 393 : 1440, height: isMobile ? 852 : 960 });
      await page.addInitScript(() => localStorage.setItem('protrack-view-choice', 'grid'));
      await withEstimates(page, async () => {
        const name = page.getByTestId('text-package-name-eta-midnight');
        const edit = page.getByTestId('button-edit-delivery');
        const selected = page.locator('[role="gridcell"][aria-selected="true"]');
        await name.click();
        await expect(edit).toHaveText('Wednesday, December 16');
        await edit.click();
        await expect(selected).toBeVisible();
        if (timezoneId === 'America/New_York') await capture(page, isMobile ? 'phone-calendar' : 'desktop-calendar');
        expect.soft(await selected.getAttribute('data-day')).toBe('2026-12-16');
        expect.soft(await page.locator('[data-day="2026-12-08"] button').isEnabled()).toBe(true);
        await page.getByRole('button', { name: /next month/i }).click();
        const saved = page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().endsWith('/packages/eta-midnight'));
        await page.locator('[data-day="2027-01-11"] button').click();
        expect.soft((await (await saved).json()).estimatedDelivery).toBe('2027-01-11T12:00:00.000Z');
        await expect(edit).toHaveText('Monday, January 11');
        await page.reload();
        await expect(page.getByTestId('text-eta-eta-midnight')).toHaveText('Mon, Jan 11');
        await name.click();
        await edit.click();
        await expect(selected).toHaveAttribute('data-day', '2027-01-11');
        await page.getByTestId('button-clear-delivery').click();
        await expect(edit).toHaveText('Not set');
        await edit.click();
        await expect(page.getByRole('grid')).toBeVisible();
        await expect(selected).toHaveCount(0);
        await expect(page.getByTestId('button-clear-delivery')).toHaveCount(0);
        await page.reload();
        await expect(page.getByTestId('text-eta-eta-midnight')).toHaveText('Pending');
      });
    });
  });
}
