// Auto SMS → autosms schema (docs/features/auto-sms.md, "ProTech OS status"). Same table and column names.
// Source schema: the app's Drizzle schema (shared/schema.ts). Its times are `timestamp without time zone`
// written in UTC; ProTech OS stores timestamptz, so they are copied as UTC (common.ts asUtc).
//
// Not copied:
//  - settings.clicksend_username / clicksend_api_key / clicksend_from_number and slack_webhook_url: the ClickSend
//    keys are Vercel settings in ProTech OS (A-SMS-03, A-SMS-04) and Slack is replaced by notifications (D-16).
//    They are never read: `ignore` keeps them out of the SELECT.
//  - the five demonstration events the Replit seed made on a new database (SMS-067, A-SMS-28), and any message or
//    reply that belongs to them (planned exclusions, shown in the count check).
// Opt-outs are stored as +1XXXXXXXXXX in ProTech OS (A-SMS-05), so the scheduler finds them: each phone is
// normalized on copy; two source rows for the same number become one.
//
// ProTech OS seeds default settings, templates and rules the first time Auto SMS is used. The settings table
// has one row, so production's row takes over the seeded one (`seeded`). Seeded templates and rules are not the
// same rows as production's: once production's are copied, the unused defaults are switched off (never deleted),
// so the scheduler can't pick a default instead of production's wording (retireSeededDefaults). The "extra" check
// still lists them.
import { and, eq, inArray, notInArray, or, sql } from 'drizzle-orm';
import { smsEvents, smsInboundMessages, smsMessages, smsOptOuts, smsRules, smsSettings, smsTemplates } from '@shared/schema';
import { getDb } from '../../db';
import type { SourceDb } from '../source';
import { normalizePhone } from '../../autosms/parser';
import { pick, skip, type Copier, type CopyStep, type Row } from '../types';
import { asUtc, utcColumns } from './common';

/**
 * SMS-067: the Replit seed's demonstration events (John Smith consultation, Sarah Johnson meeting, Williams
 * Residence project, Mike Davis consultation, Thompson Home Theater), made by hand (no calendar event) by the
 * first seed, i.e. within an hour of the oldest template. SQL on the events table's columns.
 */
export const DEMO_EVENT = `coalesce(calendar_event_id is null
  and raw_title ~* '(john smith|sarah johnson|williams residence|mike davis|thompson home theater)'
  and created_at <= (select min(t.created_at) from public.templates t) + interval '1 hour', false)`;
const DEMO_LABEL = 'Replit demonstration events (SMS-067)';
// Unqualified names in the subquery resolve to events (the innermost table), also inside the messages step.
const DEMO_IDS = `(select id from public.events where ${DEMO_EVENT})`;

export const DUPLICATE_OPT_OUT = 'same number as another opt-out (copied once)';

const SETTINGS_COLUMNS = [
  'id', 'company_name', 'sender_name', 'default_timezone', 'global_send_enabled', 'send_mode', 'quiet_hours_start', 'quiet_hours_end',
  'calendar_sync_enabled', 'calendar_ids', 'calendar_filters', 'calendar_filter_mode', 'sync_window_days', 'job_interval_minutes', 'last_sync_at',
];
const TEMPLATE_COLUMNS = ['id', 'name', 'event_type', 'body', 'is_active', 'is_reply_template', 'reply_type', 'priority', 'created_at'];
const RULE_COLUMNS = ['id', 'event_type', 'offset_hours', 'offset_minutes', 'is_active', 'template_id'];
const EVENT_COLUMNS = [
  'id', 'calendar_event_id', 'raw_title', 'raw_description', 'raw_location', 'first_name', 'last_name', 'full_name', 'phone', 'phone_normalized',
  'event_type', 'event_start', 'event_end', 'status', 'template_override_id', 'notes', 'address', 'created_at', 'updated_at',
];
const MESSAGE_COLUMNS = [
  'id', 'event_id', 'template_id', 'phone', 'direction', 'body', 'status', 'provider_message_id', 'error_details', 'send_offset', 'dedupe_key',
  'scheduled_at', 'sent_at', 'created_at',
];
const INBOUND_COLUMNS = ['id', 'phone', 'body', 'reply_type', 'matched_event_id', 'matched_message_id', 'processed', 'created_at'];

/** The names of the templates ProTech OS seeds on first use (server/autosms/core.ts seedData, ensureServiceCallDefaults). */
const SEEDED_TEMPLATE_NAMES = [
  'Consultation Confirmation', 'Meeting Confirmation', 'Project Confirmation', 'Reschedule Follow-Up', 'Confirmation Received',
  'Service Call Confirmation',
];

/**
 * Production's templates and rules are the real configuration. Once they are copied (this runs before the rules
 * step, after the templates step), every default ProTech OS seeded that production doesn't have is switched off:
 * a seeded-name template that isn't one of production's rows and that no appointment or text uses, and every rule
 * that isn't production's and points at such a template or at nothing. Switched off, never deleted; idempotent.
 */
async function retireSeededDefaults(source: SourceDb) {
  const db = getDb();
  const srcTemplates = (await source.query<{ id: string }>('select id::text as id from templates')).map((r) => r.id);
  if (!srcTemplates.length) return; // nothing from production to replace the defaults with
  const srcRules = (await source.query<{ id: string }>('select id::text as id from scheduling_rules')).map((r) => r.id);
  const used = sql`(select template_id from autosms.messages where template_id is not null
                    union select template_override_id from autosms.events where template_override_id is not null)`;
  const retired = await db.update(smsTemplates).set({ isActive: false }).where(and(
    eq(smsTemplates.isActive, true),
    inArray(smsTemplates.name, SEEDED_TEMPLATE_NAMES),
    notInArray(smsTemplates.id, srcTemplates),
    sql`${smsTemplates.id} not in ${used}`,
  )).returning({ id: smsTemplates.id });
  const seededIds = (await db.select({ id: smsTemplates.id }).from(smsTemplates).where(and(
    eq(smsTemplates.isActive, false), inArray(smsTemplates.name, SEEDED_TEMPLATE_NAMES), notInArray(smsTemplates.id, srcTemplates),
  ))).map((r) => r.id);
  const ruleFilter = [eq(smsRules.isActive, true), or(sql`${smsRules.templateId} is null`, seededIds.length ? inArray(smsRules.templateId, seededIds) : sql`false`)];
  if (srcRules.length) ruleFilter.push(notInArray(smsRules.id, srcRules));
  const rules = await db.update(smsRules).set({ isActive: false }).where(and(...ruleFilter)).returning({ id: smsRules.id });
  if (retired.length || rules.length) {
    console.log(`[datamove] autosms: switched off ${retired.length} seeded template(s) and ${rules.length} seeded rule(s); production's replace them`);
  }
}

/** A step that copies its columns unchanged, times marked as UTC. */
function plain(step: Omit<CopyStep, 'transform' | 'prepare'>): CopyStep {
  const cols = step.source.columns;
  return {
    ...step,
    async prepare(ctx) {
      ctx.state.utc = await utcColumns(ctx, step.source.table);
    },
    transform: (row: Row, ctx) => pick(asUtc(row, ctx.state.utc as Set<string>), cols),
  };
}

export const autosmsCopier: Copier = {
  key: 'autosms',
  label: 'Auto SMS',
  envVar: 'SRC_AUTOSMS_DATABASE_URL',
  steps: [
    plain({
      key: 'settings',
      label: 'Settings',
      source: {
        table: 'settings',
        key: 'id',
        columns: SETTINGS_COLUMNS,
        ignore: {
          clicksend_username: 'ClickSend keys are Vercel settings in ProTech OS (A-SMS-04); never copied.',
          clicksend_api_key: 'ClickSend keys are Vercel settings in ProTech OS (A-SMS-03/04); never copied.',
          clicksend_from_number: 'ClickSend keys are Vercel settings in ProTech OS (A-SMS-04); never copied.',
          slack_webhook_url: 'Slack is replaced by ProTech OS notifications (D-16); never copied.',
        },
      },
      target: smsSettings,
      // One settings row: production's replaces the defaults ProTech OS seeded on first use.
      seeded: { match: [], where: 'true' },
    }),
    plain({ key: 'templates', label: 'Templates', source: { table: 'templates', key: 'id', columns: TEMPLATE_COLUMNS }, target: smsTemplates }),
    {
      ...plain({ key: 'scheduling_rules', label: 'Scheduling rules', source: { table: 'scheduling_rules', key: 'id', columns: RULE_COLUMNS }, target: smsRules }),
      async prepare(ctx) {
        ctx.state.utc = await utcColumns(ctx, 'scheduling_rules');
        await retireSeededDefaults(ctx.source);
      },
    },
    plain({
      key: 'events',
      label: 'Appointments',
      source: { table: 'events', key: 'id', columns: EVENT_COLUMNS, where: { sql: `not ${DEMO_EVENT}`, label: DEMO_LABEL } },
      target: smsEvents,
    }),
    plain({
      key: 'messages',
      label: 'Messages',
      source: { table: 'messages', key: 'id', columns: MESSAGE_COLUMNS, where: { sql: `event_id is null or event_id not in ${DEMO_IDS}`, label: DEMO_LABEL } },
      target: smsMessages,
    }),
    plain({
      key: 'inbound_messages',
      label: 'Replies',
      source: {
        table: 'inbound_messages',
        key: 'id',
        columns: INBOUND_COLUMNS,
        where: {
          sql: `(matched_event_id is null or matched_event_id not in ${DEMO_IDS})
            and (matched_message_id is null or matched_message_id not in (select m.id from public.messages m where m.event_id in ${DEMO_IDS}))`,
          label: DEMO_LABEL,
        },
      },
      target: smsInboundMessages,
    }),
    {
      key: 'opt_outs',
      label: 'Opt-outs',
      source: { table: 'opt_outs', key: 'id', columns: ['id', 'phone', 'reason', 'created_at'] },
      target: smsOptOuts,
      async prepare(ctx) {
        ctx.state.utc = await utcColumns(ctx, 'opt_outs');
        // The first opt-out (in key order, as the copy reads them) for each normalized number is the one copied.
        const keep = new Map<string, string>();
        for (const r of await ctx.source.query<{ id: string; phone: string }>('select id, phone from public.opt_outs order by id')) {
          const phone = normalizePhone(r.phone) ?? r.phone;
          if (!keep.has(phone)) keep.set(phone, r.id);
        }
        ctx.state.keep = keep;
      },
      transform(row, ctx) {
        const r = asUtc(row, ctx.state.utc as Set<string>);
        // A number too short to normalize is kept as it was (it can never match a text, and dropping an
        // opt-out is never the safe side).
        const phone = normalizePhone(String(r.phone)) ?? r.phone;
        if ((ctx.state.keep as Map<unknown, string>).get(phone) !== r.id) return skip(DUPLICATE_OPT_OUT);
        return { ...pick(r, ['id', 'reason', 'created_at']), phone };
      },
    },
  ],
};
