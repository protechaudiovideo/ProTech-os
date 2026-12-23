import { test, expect } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('review a private personal draft and pause a progress invoice', async ({ page, isMobile }, info) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 1000 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  let id: string;
  try {
    const { rows } = await db.query<{ id: string }>(`
      with customer as (insert into core.customers(display_name, first_name, email, mobile)
        values ('Example Residence', 'Taylor', 'owner@example.test', '(215) 555-0118') returning id)
      insert into core.projects(customer_id, name, price_cents) select id, 'Media room', 1200000 from customer returning id
    `);
    const issued = await page.request.post('/api/money/invoices', {
      headers: { Origin: new URL(page.url()).origin },
      data: { jobId: rows[0]!.id, kind: 'progress', label: 'Equipment installation', amountCents: 480000, send: 'none' },
    });
    expect(issued.status()).toBe(201);
    id = (await issued.json()).id;
    await db.query(`update core.invoices set status='sent', send_state='sent',
      issued_at=now()-interval '7 days', sent_at=now()-interval '7 days', sent_via='marked',
      due_date=(now() at time zone 'America/New_York')::date-7 where id=$1`, [id]);
  } finally {
    await db.end();
  }
  const shot = async (name: string, target: string) => {
    const el = page.getByTestId(target);
    await expect(el).toBeVisible();
    await el.evaluate(n => n.scrollIntoView({ block: 'center' }));
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.COLLECTION_SHOTS) {
      await page.screenshot({ path: process.env.COLLECTION_SHOTS + '/' + info.project.name + '-' + name + '.png', animations: 'disabled' });
    }
  };
  await page.goto('/invoices');
  await shot('queue', 'collection-queue');
  await shot('settings', 'card-reminder-settings');
  await page.goto('/invoices/' + id);
  const plan = page.getByTestId('collection-plan');
  await expect(plan).toContainText('Personal note for Ben');
  await expect(plan).toContainText('Hi Taylor,');
  await shot('personal', 'collection-plan');
  await page.getByTestId('button-review-follow-up').click();
  await page.getByTestId('input-review-note').fill('Review payment with the project manager.');
  await page.getByTestId('button-save-collection-review').click();
  await expect(plan).toContainText('Follow-up reviewed');
  await page.reload();
  await expect(plan).not.toContainText('Hi Taylor,');
  await page.getByRole('button', { name: 'Pause reminders' }).click();
  await page.locator('#reminder-reason').selectOption('reply');
  await page.getByRole('button', { name: 'Save reminders' }).click();
  await expect(page.getByTestId('follow-up')).toContainText('Paused for a client reply');
  await page.reload();
  await expect(plan).toContainText('Reminders paused');
  await expect(plan).not.toContainText('Hi Taylor,');
});
