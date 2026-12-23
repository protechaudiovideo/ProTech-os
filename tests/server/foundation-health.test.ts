import { beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { getFoundationHealth } from '../../server/platform/foundation-health';
import type { Db } from '../../server/db';
import { db, resetDb } from './helpers';

describe('Integration Health foundation counters', () => {
  beforeEach(resetDb);

  it('counts accounts and files safely without exposing identity data or touching private objects', async () => {
    await db.execute(sql`
      insert into core.users (name, email, role_id, auth_method, google_sub, is_active)
        select 'private-fixture', 'private-fixture-' || x || '@example.invalid', id,
          case when x = 2 then 'google' end, 'private-fixture-' || x, x <> 3
        from core.roles cross join generate_series(1, 4) x
        where key = case when x = 4 then 'project_manager' else 'admin' end;
      insert into core.account_links (user_id, purpose, expires_at, token_hash)
        select id, 'invite', now() + interval '2 days', google_sub from core.users where google_sub in ('private-fixture-2', 'private-fixture-3');
      insert into core.account_links (user_id, purpose, expires_at, token_hash)
        select id, 'invite', now() - interval '1 day', 'expired' from core.users where auth_method = 'google';
      insert into core.user_permission_overrides (user_id, module, level)
        select id, m, 'view' from core.users cross join unnest(array['projects','crm']) m where google_sub = 'private-fixture-4';
      insert into core.drive_items (name, content_type, size, storage_key, status, updated_at)
        select 'private-fixture', 'image/png', 120, 'private-fixture-' || x, 'uploading', now() - x * interval '14 hours'
        from generate_series(1, 2) x;
      insert into core.push_subscriptions (user_id, endpoint, p256dh, auth)
        select id, google_sub, 'private-fixture', 'private-fixture' from core.users;
      insert into core.notifications (user_id, module, kind, title)
        select id, 'crm', 'test', 'private-fixture' from core.users;
    `);
    const rows = await db.transaction(tx => getFoundationHealth(tx), { accessMode: 'read only' });
    expect(Object.fromEntries(rows.map(r => [r.id, r.value]))).toMatchObject({
      admins: 1, invites: 1, overrides: 1, files: 1, push: 3, unread: 3,
    });
    expect(rows.filter(r => r.attention).map(r => r.id)).toEqual(['overrides', 'files']);
    expect(JSON.stringify(rows)).not.toContain('private-fixture');
  });

  it('distinguishes backlog from settled work and stays read-only across refreshes', async () => {
    await db.execute(sql`
      insert into projects.inventory_deduction_outbox (project_item_id, project_id, from_status, to_status, payload, result)
        values ('a', 'project', 'new', 'used', '{}', null), ('b', 'project', 'new', 'used', '{}', 'failed');
      insert into sign.email_jobs (document_id, kind, recipient, status)
        select gen_random_uuid(), 'invitation', 'private-fixture@example.invalid', s from unnest(array['Queued','Sent']) s;
      insert into autosms.messages (phone, direction, body, status)
        values ('0', 'outbound', 'private-fixture', 'queued'), ('0', 'outbound', 'private-fixture', 'held'),
          ('0', 'inbound', 'private-fixture', 'queued'), ('0', 'outbound', 'private-fixture', 'sent');
      insert into core.invoice_reminders (level, status) values (7, 'prepared'), (14, 'held'), (30, 'sent');
      insert into core.accounting_records (dedupe_key, kind, summary, request_id, status)
        select s, 'invoice', 'private-fixture', s, s from unnest(array['failed','review','sent','skipped']) s;
      insert into core.inbox_items (type, dedupe_key, title, remind_at)
        select 'decision', x, 'private-fixture', now() + x * interval '1 day' from generate_series(-1, 1, 2) x;
      insert into missioncontrol.answer_attempts (question_id, client, name, answer, text, attempt_no, status)
        values ('1', 'private-fixture', 'private-fixture', 'y', 'test', 1, 'held');
    `);
    const rows = await db.transaction(tx => getFoundationHealth(tx), { accessMode: 'read only' });
    expect(await getFoundationHealth(db)).toEqual(rows);
    expect(Object.fromEntries(rows.filter(r => r.job).map(r => [r.job, r.value]))).toEqual({
      'projects-inventory-sync': 1, 'sign-worker': 1, 'autosms-scheduler': 2, 'money-daily': 2,
      'accounting-qbo-sync': 2, 'inbox-reminders': 1, 'missioncontrol-outbox': 1,
    });
    expect(rows.filter(r => r.job || r.id === 'admins').every(r => r.attention)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('private-fixture');
  });

  it('counts uncertainty and active claims, excluding private drafts and completed attempts', async () => {
    await db.execute(sql`
      insert into core.invoices (number, source_key, kind, label, amount_cents, pay_token, send_state, status)
        select s, s, 'service', 'Synthetic service', 20000, gen_random_uuid()::text, s,
          case when s = 'held' then 'void' else 'issued' end
        from unnest(array['sending','uncertain','sent','held']) s;
      insert into core.invoice_reminders (level, status) values (7, 'uncertain'), (4, 'draft'), (10, 'reviewed');
    `);
    const count = async () => (await getFoundationHealth(db)).find(r => r.id === 'invoice');
    expect(await count()).toMatchObject({ attention: true, value: 3 });
    await db.execute(sql`update core.invoices set send_state='sent';
      update core.invoice_reminders set status='reviewed' where status='uncertain'`);
    expect(await count()).toMatchObject({ attention: false, value: 0 });
  });

  it('reports unavailable counts instead of a clean bill of health on failure', async () => {
    const unavailable = { execute: async () => { throw Error('private-fixture'); } } as unknown as Db;
    const rows = await getFoundationHealth(unavailable);
    expect(rows.every(r => r.attention && r.value === null)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('private-fixture');
  });
});
