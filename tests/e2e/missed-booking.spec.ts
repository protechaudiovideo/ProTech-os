import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { easternDate } from '../../shared/today';
import { login } from './login';

test('a booking after No answer needs review, while a promised call stays callable', async ({ page, isMobile }, info) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 950 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const headers = { Origin: new URL(page.url()).origin };
  const today = easternDate();
  const lead = async (displayName: string, phone: string, promised = false) => {
    const res = await page.request.post('/api/crm/leads', { headers, data: {
      title: promised ? 'Outdoor audio' : 'Media room', newCustomer: { displayName, phone },
      source: promised ? 'Website' : 'Missed call',
      followUp: promised ? { dueOn: today, note: 'Promised a call before lunch.' } : undefined,
    } });
    expect(res.status()).toBe(201);
    return await res.json() as { id: string; customerId: string };
  };
  const missed = await lead('Jordan Reed', '2675550164');
  const promised = await lead('Avery Lane', '2675550165', true);
  const call = async () => (await (await page.request.get('/api/crm/calls?leadId=' + missed.id)).json()).items[0].call;
  const saved = await page.request.post(`/api/crm/leads/${missed.id}/call`, {
    headers, data: { requestId: randomUUID(), outcome: 'no_answer', expectedVersion: (await call()).version },
  });
  expect(saved.status()).toBe(200);
  expect((await saved.json()).retryOn).toBe(today);

  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const clients = [missed.customerId, promised.customerId];
  try {
    await db.query(`insert into core.calendar_bookings(customer_id,event_type,title,description,starts_at,ends_at,status)
      select id,'consultation','Consultation','',now()+interval '2 days',now()+interval '49 hours','synced'
      from unnest($1::uuid[]) as ids(id)`, [clients]);
    expect(await call()).toMatchObject({ dueOn: today, lastOutcome: { outcome: 'no_answer' } });
    const card = page.getByTestId('card-today-calls-to-make');
    async function find(id: string) {
      await page.goto('/');
      const row = card.getByTestId('today-item-calls-to-make-' + id);
      const next = card.getByRole('button', { name: 'Next', exact: true });
      const first = card.locator('li[data-testid]').first();
      await expect(first).toBeVisible();
      while (!(await row.count()) && await next.isEnabled({ timeout: 500 }).catch(() => false)) {
        const prior = await first.getAttribute('data-testid');
        await next.click();
        await expect(first).not.toHaveAttribute('data-testid', prior!);
        await expect(first).toBeVisible();
      }
      await expect(row).toBeVisible();
      return row;
    }
    const shot = async (name: string) => {
      if (process.env.CALLBACK_PROOF) await page.screenshot({
        path: `${process.env.CALLBACK_PROOF}-${info.project.name}-${name}.png`, animations: 'disabled', scale: 'css',
      });
    };
    const promise = await find(promised.id);
    await expect(promise).toContainText('Due today');
    await expect(promise.locator('a[href^="justcall:"]')).toHaveAttribute('href', 'justcall://+12675550165');
    const row = await find(missed.id);
    await expect(row).toContainText('Due today');
    await card.evaluate(el => el.scrollIntoView({ block: 'start' }));
    await shot('calls');
    await row.getByRole('button', { name: /Open request/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Media room');
    await shot('request');
    await expect(row).toContainText('Review booking');
    await expect(row.locator('a[href^="justcall:"]')).toHaveCount(0);
    await expect(dialog.locator('a[href^="justcall:"]')).toHaveCount(0);
    const outcome = dialog.getByRole('button', { name: 'Record outcome' });
    await expect(outcome).toBeDisabled();
    await dialog.getByRole('checkbox', { name: 'I checked the booking details.' }).click();
    await expect(dialog.locator('a[href^="justcall:"]')).toHaveAttribute('href', 'justcall://+12675550164');
    await expect(outcome).toBeEnabled();
  } finally {
    await db.query('delete from core.calendar_bookings where customer_id=any($1::uuid[])', [clients]);
    await db.query('delete from core.leads where id=any($1::uuid[])', [[missed.id, promised.id]]);
    await db.query('delete from core.customers where id=any($1::uuid[])', [clients]);
    await db.end();
  }
});
