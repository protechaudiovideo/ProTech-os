// Phase 6: the Sign copier against the schema rebuilt from the app's SQL (fixtures/sign-schema.sql) and
// fictional rows whose audit events are hashed exactly as the app does.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asc, sql } from 'drizzle-orm';
import { customers, signAudit, signContacts, signDocuments, signEmailAttempts, signEmailJobs, signFields, signSettings, signTemplates } from '@shared/schema';
import { createUser, db, loggedIn, resetDb } from '../helpers';
import { loadPeople } from '../../../server/datamove/matching';
import { verifyChain } from '../../../server/sign/core';
import { QUEUED_NOTE } from '../../../server/datamove/copiers/sign';
import { createSourceDb, dropSourceDb, onSource } from './source-db';
import { checksOf, copyApp, failures, stepsOf, unmatchedOf } from './run-helpers';

const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const D1 = u(101), D2 = u(102), D3 = u(103), DGONE = u(104);
let url: string;

beforeAll(async () => {
  url = await createSourceDb('sign', ['sign-schema.sql', 'sign-seed.sql']);
});
afterAll(() => dropSourceDb('sign'));

beforeEach(async () => {
  await resetDb();
  process.env.SRC_SIGN_DATABASE_URL = url;
  await createUser({ email: 'ben@protech.example', name: 'Ben', role: 'admin' });
});

describe('Sign copier', () => {
  it('copies agreements, recipients, fields, the audit chain, templates, contacts, settings and the email log', async () => {
    const [lakeside] = await db.insert(customers).values({ displayName: 'Lakeside Residence', email: 'owner@lakeside.example' }).returning();
    const runId = await copyApp('sign', { batchSize: 2 });
    expect(await failures(runId)).toEqual([]);
    const ben = (await loadPeople(db)).get('ben@protech.example');

    const docs = await db.execute<Record<string, unknown>>(sql`select id, status, original_key, prepared_key, final_key, certificate_key, certificate_hash, customer_id,
      created_by_id, completed_at::text, final_hash from sign.documents order by id`);
    expect(docs.rows.map((d) => [d.id, d.status])).toEqual([[D1, 'Completed'], [D2, 'Viewed'], [D3, 'Draft']]);
    expect(docs.rows[0]).toMatchObject({
      original_key: `sign/agreements/${u(901)}.docx`, prepared_key: `sign/agreements/${u(902)}.pdf`, final_key: `sign/agreements/${u(903)}.pdf`,
      certificate_key: `sign/agreements/${u(904)}.pdf`, certificate_hash: null, customer_id: lakeside!.id, created_by_id: ben, completed_at: '2026-03-03 16:30:00.123+00',
    });
    // D2's client matches no customer and its maker is not a ProTech OS user; D3 is a draft (linked when sent).
    expect(docs.rows[1]).toMatchObject({ customer_id: null, created_by_id: null });
    expect(docs.rows[2]).toMatchObject({ customer_id: null, created_by_id: ben });
    expect((await unmatchedOf(runId, 'customer')).map((c) => [c.key, c.rows])).toEqual([['sign client client@hilltop.example', 1]]);
    expect((await unmatchedOf(runId, 'person')).map((p) => [p.key, p.details])).toEqual([
      ['former.staff@protech.example', expect.objectContaining({ what: { 'Sign agreements (who made them)': 1 } })],
    ]);

    // The hash chains verify in ProTech OS, including the deleted draft's (A-SGN-08 keeps its events).
    for (const d of [D1, D2, D3, DGONE]) expect(await verifyChain(db, d), d).toBe(true);
    expect(await db.$count(signAudit)).toBe(10);
    const [{ next }] = (await db.execute<{ next: string }>(sql`select nextval(pg_get_serial_sequence('sign.audit', 'sequence'))::text as next`)).rows as [{ next: string }];
    expect(Number(next)).toBeGreaterThan(10);

    const fields = await db.select().from(signFields).orderBy(asc(signFields.id));
    expect(fields.map((f) => f.value)).toEqual([`sign/agreements/${u(907)}.png`, 'Use the side gate', '2026-03-03', null]);
    expect(fields[0]!.data).toMatchObject({ type: 'signature', page: 2, recipientId: u(201) });

    const [tpl] = await db.select().from(signTemplates);
    expect(tpl!.data).toMatchObject({ originalKey: `sign/agreements/${u(902)}.pdf`, preparedKey: `sign/agreements/${u(902)}.pdf`, pageCount: 2 });
    expect(tpl!.data).not.toHaveProperty('originalPath');
    expect(await db.$count(signContacts)).toBe(2);
    expect((await db.select().from(signSettings))[0]!.data).toMatchObject({ senderEmail: 'sign@protech.example', reminderDays: 2 });

    // The email log is kept; the queued invitation is cancelled (its encrypted message is not readable here).
    const jobs = await db.select().from(signEmailJobs).orderBy(asc(signEmailJobs.id));
    expect(jobs.map((j) => [j.status, j.payload, j.lastError])).toEqual([
      ['Delivered', null, null],
      ['Cancelled', null, QUEUED_NOTE],
    ]);
    expect(await db.$count(signEmailAttempts)).toBe(3);
    const all = JSON.stringify((await db.execute(sql`select to_jsonb(j) from sign.email_jobs j`)).rows);
    expect(all).not.toContain('fixture-ciphertext');

    const checks = await checksOf(runId);
    expect(checks['run.tables']!.status).toBe('pass');
    for (const step of ['documents', 'recipients', 'fields', 'audit', 'templates', 'contacts', 'settings', 'email_jobs', 'email_attempts']) {
      expect(checks[`${step}.columns`]!.status, step).toBe('pass');
      expect(checks[`${step}.count`]!.status, step).toBe('pass');
      expect(checks[`${step}.sample`]!.status, step).toBe('pass');
    }
    const steps = await stepsOf(runId);
    expect(Object.values(steps).map((s) => [s.key, s.rowsWritten])).toEqual([
      ['documents', 3], ['recipients', 4], ['fields', 4], ['audit', 10], ['templates', 1], ['contacts', 2], ['settings', 1], ['email_jobs', 2], ['email_attempts', 3],
    ]);

    // The Sign pages read the copied agreements.
    const a = await loggedIn('ben@protech.example');
    const list = await a.get('/api/sign/documents');
    expect(list.status).toBe(200);
    expect(list.body.map((d: { id: string }) => d.id).sort()).toEqual([D1, D2, D3]);
  });

  it('a rerun updates instead of duplicating', async () => {
    await copyApp('sign');
    const before = await db.execute(sql`select * from sign.documents order by id`);
    await onSource(url, (c) => c.query(`update sign_documents set title = 'Hilltop install (v2)' where id = '${D2}'`));
    try {
      const runId = await copyApp('sign');
      expect(await failures(runId)).toEqual([]);
      const rows = await db.select().from(signDocuments).orderBy(asc(signDocuments.id));
      expect(rows.map((d) => d.title)).toEqual(['Lakeside service agreement', 'Hilltop install (v2)', 'Standard rack quote']);
      expect(await db.$count(signAudit)).toBe(10);
      await onSource(url, (c) => c.query(`update sign_documents set title = 'Hilltop install' where id = '${D2}'`));
      await copyApp('sign');
      expect((await db.execute(sql`select * from sign.documents order by id`)).rows).toEqual(before.rows);
    } finally {
      await onSource(url, (c) => c.query(`update sign_documents set title = 'Hilltop install' where id = '${D2}'`));
    }
  });

  it('warns about a column it does not know and never overwrites settings saved in ProTech OS', async () => {
    await db.insert(signSettings).values({ id: 1, data: { senderEmail: 'made-in-os@protech.example' } });
    await onSource(url, (c) => c.query('alter table sign_recipients add column phone text'));
    try {
      const runId = await copyApp('sign');
      const checks = await checksOf(runId);
      expect(checks['recipients.columns']).toMatchObject({ status: 'warn', message: 'public.sign_recipients has 1 column the copy does not know (not copied): phone.' });
      expect(checks['settings.conflicts']!.status).toBe('fail');
      expect((await db.select().from(signSettings))[0]!.data).toEqual({ senderEmail: 'made-in-os@protech.example' });
      expect(await db.$count(signDocuments)).toBe(3);
    } finally {
      await onSource(url, (c) => c.query('alter table sign_recipients drop column if exists phone'));
    }
  });

  it('copies email attempt times when production has them (a column the app code lacks)', async () => {
    await onSource(url, (c) =>
      c.query(`alter table sign_email_attempts add column created_at timestamp not null default now();
               update sign_email_attempts set created_at = '2025-03-04 05:06:07'`),
    );
    try {
      const runId = await copyApp('sign');
      expect((await checksOf(runId))['email_attempts.columns']!.status).toBe('pass');
      const rows = await db.select().from(signEmailAttempts);
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) expect(r.createdAt.toISOString()).toBe('2025-03-04T05:06:07.000Z');
    } finally {
      await onSource(url, (c) => c.query('alter table sign_email_attempts drop column if exists created_at'));
    }
  });
});
