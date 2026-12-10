// Phase 6: the Auto SMS copier against the app's real schema (its drizzle-kit push) and fictional rows.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asc, eq, sql } from 'drizzle-orm';
import { smsEvents, smsInboundMessages, smsMessages, smsOptOuts, smsRules, smsSettings, smsTemplates } from '@shared/schema';
import { createUser, db, resetDb } from '../helpers';
import { getSettings, resetAutosmsSeed, seedData } from '../../../server/autosms/core';
import { DUPLICATE_OPT_OUT } from '../../../server/datamove/copiers/autosms';
import { createSourceDb, dropSourceDb, onSource } from './source-db';
import { checksOf, copyApp, failures, stepsOf } from './run-helpers';

let url: string;
const SECRETS = ['FIXTURE-NOT-A-REAL-KEY', 'fixture-clicksend-user', 'hooks.example.invalid'];

beforeAll(async () => {
  url = await createSourceDb('autosms', ['autosms-schema.sql', 'autosms-seed.sql']);
});
afterAll(() => dropSourceDb('autosms'));

beforeEach(async () => {
  await resetDb();
  resetAutosmsSeed();
  process.env.SRC_AUTOSMS_DATABASE_URL = url;
  await createUser({ email: 'ben@protech.example', name: 'Ben', role: 'admin' });
});

describe('Auto SMS copier', () => {
  it('copies settings without keys, templates, rules, appointments, texts, replies and opt-outs; leaves out the demo events', async () => {
    await seedData(db); // what ProTech OS does on first use: default settings, templates and rules
    const seededTemplates = await db.$count(smsTemplates);
    const runId = await copyApp('autosms', { batchSize: 2 });
    expect(await failures(runId)).toEqual([]);

    // Production's settings row replaced the seeded one (one row; ProTech OS reads it).
    const settings = await db.select().from(smsSettings);
    expect(settings).toHaveLength(1);
    expect(settings[0]).toMatchObject({ id: 'set-0001', sendMode: 'manual_approval', globalSendEnabled: true, quietHoursStart: 20, calendarIds: ['cal-main@example.invalid'], calendarFilters: ['Consult', 'Service Call'] });
    expect((await getSettings(db))!.id).toBe('set-0001');
    const lastSync = await db.execute<{ t: string }>(sql`select (last_sync_at at time zone 'UTC')::text as t from autosms.settings`);
    expect(lastSync.rows[0]!.t).toBe('2026-04-01 13:45:00');

    // A-SMS-03/04, D-16: the ClickSend keys and the Slack webhook are nowhere in ProTech OS, not even in the checks.
    const dump = JSON.stringify([
      (await db.execute(sql`select to_jsonb(s) from autosms.settings s`)).rows,
      (await db.execute(sql`select to_jsonb(c) from datamove.checks c`)).rows,
      (await db.execute(sql`select to_jsonb(u) from datamove.unmatched u`)).rows,
      (await db.execute(sql`select to_jsonb(s) from datamove.steps s`)).rows,
    ]);
    for (const s of SECRETS) expect(dump).not.toContain(s);

    // Production's templates and rules are copied with their ids; the seeded ones stay and are listed as extra.
    const templates = await db.select().from(smsTemplates);
    expect(templates.filter((t) => t.id.startsWith('tpl-')).map((t) => t.id).sort()).toEqual(['tpl-0001', 'tpl-0002', 'tpl-0003']);
    expect(templates).toHaveLength(seededTemplates + 3);
    expect((await db.select().from(smsRules).orderBy(asc(smsRules.id))).filter((r) => r.id.startsWith('rule-')).map((r) => [r.id, r.templateId, r.offsetMinutes, r.isActive])).toEqual([
      ['rule-0001', 'tpl-0001', 0, true],
      ['rule-0002', 'tpl-0003', 30, false],
    ]);
    // Production's configuration replaces the defaults: every seeded template and rule is switched off (kept, not
    // deleted), so the scheduler can only use production's. Production's own inactive rule stays inactive.
    const active = (await db.select().from(smsTemplates).where(eq(smsTemplates.isActive, true))).map((t) => t.id).sort();
    expect(active).toEqual(['tpl-0001', 'tpl-0002', 'tpl-0003']);
    const activeRules = (await db.select().from(smsRules).where(eq(smsRules.isActive, true))).map((r) => r.id);
    expect(activeRules).toEqual(['rule-0001']);
    const checks = await checksOf(runId);
    expect(checks['templates.extra']).toMatchObject({ status: 'warn' });
    expect(checks['scheduling_rules.extra']).toMatchObject({ status: 'warn' });
    expect(checks['settings.extra']).toBeUndefined();

    // SMS-067: the demonstration events, their text and the reply to it are left out as planned. A later
    // hand-made appointment for a client who happens to be called John Smith is copied.
    const events = await db.select().from(smsEvents).orderBy(asc(smsEvents.id));
    expect(events.map((e) => e.id)).toEqual(['evt-0001', 'evt-0002']);
    expect(events[1]).toMatchObject({ fullName: 'John Smith', templateOverrideId: 'tpl-0003', status: 'scheduled' });
    const start = await db.execute<{ t: string }>(sql`select (event_start at time zone 'UTC')::text as t from autosms.events where id = 'evt-0001'`);
    expect(start.rows[0]!.t).toBe('2026-04-03 18:00:00');
    expect(checks['events.count']!.details).toMatchObject({ sourceTotal: 4, excluded: 2, expected: 2, present: 2 });
    expect(checks['events.count']!.message).toContain('2 left out as planned (Replit demonstration events (SMS-067))');
    expect((await db.select().from(smsMessages).orderBy(asc(smsMessages.id))).map((m) => m.id)).toEqual(['msg-0001', 'msg-0002', 'msg-0003']);
    expect(checks['messages.count']!.details).toMatchObject({ excluded: 1 });
    expect((await db.select().from(smsInboundMessages).orderBy(asc(smsInboundMessages.id))).map((m) => [m.id, m.messageId])).toEqual([
      ['in-0001', null],
      ['in-0002', null],
    ]);
    expect(checks['inbound_messages.count']!.details).toMatchObject({ excluded: 1 });

    // A-SMS-05: opt-outs in +1XXXXXXXXXX form, one per number.
    const optOuts = await db.select().from(smsOptOuts).orderBy(asc(smsOptOuts.id));
    expect(optOuts.map((o) => [o.id, o.phone, o.reason])).toEqual([
      ['opt-0001', '+15550100199', 'Asked by phone'],
      ['opt-0003', '+15550100188', null],
    ]);
    expect(checks['opt_outs.count']).toMatchObject({ status: 'warn' });
    const steps = await stepsOf(runId);
    expect(steps.opt_outs!.skipped).toEqual({ [DUPLICATE_OPT_OUT]: 1 });
    expect(steps.settings!.rowsReplaced).toBe(1);

    expect(checks['run.tables']!.status).toBe('pass');
    for (const step of ['settings', 'templates', 'scheduling_rules', 'events', 'messages', 'inbound_messages', 'opt_outs']) {
      expect(checks[`${step}.columns`]!.status, step).toBe('pass');
      expect(checks[`${step}.sample`]!.status, step).toBe('pass');
    }
  });

  it('a rerun updates instead of duplicating', async () => {
    await copyApp('autosms');
    const snapshot = async () => (await db.execute(sql`select 'e' k, to_jsonb(e) j from autosms.events e union all select 'm', to_jsonb(m) from autosms.messages m
      union all select 'o', to_jsonb(o) from autosms.opt_outs o union all select 's', to_jsonb(s) from autosms.settings s order by 1, 2`)).rows;
    const before = await snapshot();
    await onSource(url, (c) => c.query("update events set status = 'sent' where id = 'evt-0002'"));
    try {
      const runId = await copyApp('autosms');
      expect(await failures(runId)).toEqual([]);
      expect((await db.select().from(smsEvents).orderBy(asc(smsEvents.id))).map((e) => e.status)).toEqual(['confirmed', 'sent']);
      expect(await db.$count(smsSettings)).toBe(1);
    } finally {
      await onSource(url, (c) => c.query("update events set status = 'scheduled' where id = 'evt-0002'"));
    }
    await copyApp('autosms');
    expect(await snapshot()).toEqual(before);
  });

  it('warns about a column it does not know', async () => {
    await onSource(url, (c) => c.query('alter table events add column color text'));
    try {
      const runId = await copyApp('autosms');
      expect((await checksOf(runId))['events.columns']).toMatchObject({ status: 'warn', message: 'public.events has 1 column the copy does not know (not copied): color.' });
    } finally {
      await onSource(url, (c) => c.query('alter table events drop column if exists color'));
    }
  });
});
