import { mayDeliver } from '../platform/delivery-controls';
// Client messages on the job's schedule (plan 5.3 "client communication on a schedule", LIF-050..055).
//
//  - prepareComms(): for every job with an install date, a final invoice or a completion, prepares one item per
//    kind (app-accounts + Wi-Fi email at T-4, confirmation text 24 hours before, morning-of ETA text, review
//    request 7 days after the final invoice, a check-in 2 months after completion). One item per kind per job;
//    a moved install date moves the prepared items.
//  - dispatchComms(): items that are due go out ONLY when their kind is switched on in Job settings (every kind
//    is off by default), and only through the existing sending paths:
//      texts  → Auto SMS (its templates, opt-outs, send mode and ClickSend; held unless OUTBOUND_ENABLED=true)
//      emails → the platform email sender (null, so held, unless OUTBOUND_ENABLED=true and RESEND_API_KEY)
//    Nothing new here talks to the outside world.
import { and, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import { clientComms, smsOptOuts, smsTemplates, type ClientComm } from '@shared/schema';
import { COMM_KINDS, renderComm, type CommKind } from '@shared/lifecycle';
import type { Db } from '../db';
import { emailSender } from '../platform/email';
import { getSettings as getSmsSettings } from '../autosms/core';
import { claimAndSend, insertOnce } from '../autosms/outbound';
import { normalizePhone, renderTemplate } from '../autosms/parser';
import { addDays, getCommSettings, localTime, prettyDate, TIME_ZONE } from './store';

type Row = Record<string, unknown>;
const kindDef = (k: string) => COMM_KINDS.find((c) => c.key === k)!;
/** An item more than this late is skipped instead of sent ("missed its time"). */
const STALE_MS = 36 * 3600_000;

interface JobFacts {
  jobId: string; jobName: string; firstName: string | null; email: string | null; phone: string | null; customerId: string | null;
  installStart: string | null; finalInvoiceAt: string | null; completeAt: string | null;
}

async function jobFacts(db: Db): Promise<JobFacts[]> {
  const rows = (await db.execute(sql`select p.id, p.name, p.customer_id, p.completed_at, c.first_name, c.display_name, c.email, coalesce(c.mobile, c.phone) as phone,
      l.install_start, l.stage_confirmations
    from core.projects p left join core.job_lifecycle l on l.job_id = p.id left join core.customers c on c.id = p.customer_id
    where l.job_id is not null or p.completed_at > now() - interval '75 days'`)).rows as Row[];
  return rows.map((r) => {
    const conf = (r.stage_confirmations ?? {}) as Record<string, { at: string }>;
    const first = (r.first_name as string | null) || String(r.display_name ?? '').split(/\s+/)[0] || null;
    return {
      jobId: String(r.id), jobName: String(r.name), firstName: first, email: (r.email as string | null) ?? null, phone: (r.phone as string | null) ?? null,
      customerId: (r.customer_id as string | null) ?? null, installStart: r.install_start ? String(r.install_start) : null,
      finalInvoiceAt: conf.final_invoice?.at ?? null,
      completeAt: conf.complete?.at ?? (r.completed_at ? new Date(String(r.completed_at)).toISOString() : null),
    };
  });
}

async function smsTexts(db: Db) {
  const s = await getSmsSettings(db);
  return { senderName: s?.senderName ?? 'Ben', companyName: s?.companyName ?? 'ProTech Audio & Video' };
}

/** The Auto SMS project confirmation template (the approved text), when one is active. */
async function projectTemplate(db: Db) {
  const [t] = await db.select().from(smsTemplates)
    .where(and(eq(smsTemplates.eventType, 'project'), eq(smsTemplates.isActive, true), eq(smsTemplates.isReplyTemplate, false)))
    .orderBy(desc(smsTemplates.priority), smsTemplates.createdAt).limit(1);
  return t ?? null;
}

interface Planned { kind: CommKind; dueAt: Date; recipient: string | null; subject: string | null; body: string }

export async function planFor(db: Db, f: JobFacts): Promise<Planned[]> {
  const settings = await getCommSettings(db);
  const names = await smsTexts(db);
  const vars = { firstName: f.firstName, jobName: f.jobName, installDate: prettyDate(f.installStart), ...names };
  const out: Planned[] = [];
  const add = (kind: CommKind, dueAt: Date, body?: string) => {
    const k = settings.kinds[kind];
    const def = kindDef(kind);
    out.push({
      kind, dueAt, recipient: def.channel === 'sms' ? (f.phone ? normalizePhone(f.phone) : null) : f.email,
      subject: def.channel === 'email' ? renderComm(k.subject || def.label, vars) : null, body: body ?? renderComm(k.body, vars),
    });
  };
  if (f.installStart) {
    add('accounts_wifi_email', localTime(addDays(f.installStart, -4), 10));
    const start = localTime(f.installStart, 9);
    const tpl = await projectTemplate(db);
    const confirm = tpl
      ? renderTemplate(tpl.body, { firstName: f.firstName ?? undefined, eventType: 'project', eventStart: start, timezone: TIME_ZONE, ...names })
      : undefined;
    add('confirm_24h', new Date(start.getTime() - 24 * 3600_000), confirm);
    add('morning_eta', localTime(f.installStart, 7, 30));
  }
  if (f.finalInvoiceAt) add('review_request', new Date(new Date(f.finalInvoiceAt).getTime() + 7 * 86400_000));
  if (f.completeAt) add('checkin_2mo', new Date(new Date(f.completeAt).getTime() + 60 * 86400_000));
  return out;
}

/** Prepares (or moves) each job's scheduled client messages. Idempotent. */
export async function prepareComms(db: Db, now = new Date()): Promise<{ prepared: number; moved: number; dropped: number }> {
  let prepared = 0, moved = 0, dropped = 0;
  for (const f of await jobFacts(db)) {
    const planned = await planFor(db, f);
    const existing = await db.select().from(clientComms).where(eq(clientComms.jobId, f.jobId));
    for (const p of planned) {
      const key = `${f.jobId}:${p.kind}`;
      const row = existing.find((e) => e.dedupeKey === key);
      if (!row) {
        if (p.dueAt.getTime() < now.getTime() - STALE_MS) continue; // already long past: never prepared
        await db.insert(clientComms).values({ jobId: f.jobId, kind: p.kind, channel: kindDef(p.kind).channel, dueAt: p.dueAt, recipient: p.recipient, subject: p.subject, body: p.body, dedupeKey: key })
          .onConflictDoNothing();
        prepared++;
      } else if (row.status === 'prepared' && (row.dueAt.getTime() !== p.dueAt.getTime() || row.body !== p.body || row.recipient !== p.recipient || row.subject !== p.subject)) {
        await db.update(clientComms).set({ dueAt: p.dueAt, body: p.body, recipient: p.recipient, subject: p.subject, updatedAt: new Date() }).where(eq(clientComms.id, row.id));
        moved++;
      }
    }
    // Install date removed: the install messages that were only prepared are dropped (skipped, kept).
    for (const row of existing) {
      if (row.status === 'prepared' && !planned.some((p) => p.kind === row.kind)) {
        await db.update(clientComms).set({ status: 'skipped', detail: 'No longer scheduled (the date was removed).', updatedAt: new Date() }).where(eq(clientComms.id, row.id));
        dropped++;
      }
    }
  }
  return { prepared, moved, dropped };
}

async function finish(db: Db, id: string, status: string, detail: string | null, smsMessageId?: string | null) {
  await db.update(clientComms).set({ status, detail, smsMessageId: smsMessageId ?? null, actedAt: new Date(), updatedAt: new Date() }).where(eq(clientComms.id, id));
}

async function sendText(db: Db, c: ClientComm): Promise<void> {
  if (!c.recipient) return finish(db, c.id, 'skipped', 'The customer has no mobile number.');
  const [optOut] = await db.select().from(smsOptOuts).where(eq(smsOptOuts.phone, c.recipient));
  if (optOut) return finish(db, c.id, 'skipped', 'The customer opted out of texts.');
  if (c.kind === 'confirm_24h') {
    // Auto SMS confirms calendar "project" events itself; never send a second confirmation.
    const [recent] = (await db.execute(sql`select id from autosms.messages where phone = ${c.recipient} and direction = 'outbound'
      and status in ('sent', 'delivered', 'sending', 'queued', 'held', 'dry_run') and created_at > ${new Date(c.dueAt.getTime() - 48 * 3600_000)}
      and coalesce(dedupe_key, '') not like 'lifecycle:%' limit 1`)).rows as Row[];
    if (recent) return finish(db, c.id, 'skipped', 'Auto SMS already sent a confirmation for this appointment.');
  }
  const settings = await getSmsSettings(db);
  const base = { phone: c.recipient, body: c.body, dedupeKey: `lifecycle:${c.id}`, sendOffset: c.kind, scheduledAt: c.dueAt };
  if (!settings?.globalSendEnabled || settings.sendMode === 'dry_run') {
    const row = await insertOnce(db, { ...base, direction: 'outbound', status: 'dry_run' });
    return finish(db, c.id, 'held', 'Auto SMS is in dry run or switched off: the text is in Auto SMS history, not sent.', row?.id);
  }
  if (settings.sendMode === 'manual_approval') {
    const row = await insertOnce(db, { ...base, direction: 'outbound', status: 'queued' });
    return finish(db, c.id, 'queued', 'Waiting in Auto SMS for someone to approve it.', row?.id);
  }
  const outcome = await claimAndSend(db, base, null);
  if (!outcome) return finish(db, c.id, 'skipped', 'Already handed to Auto SMS.');
  const r = outcome.result;
  return finish(db, c.id, r.status === 'sent' ? 'sent' : r.status === 'failed' ? 'failed' : 'held', r.status === 'sent' ? null : r.status === 'failed' ? r.error : r.reason, outcome.message.id);
}

async function sendEmail(db: Db, c: ClientComm, fromEmail: string): Promise<void> {
  if (!c.recipient) return finish(db, c.id, 'skipped', 'The customer has no email address.');
  const sender = await mayDeliver(db, 'project', c.recipient) ? emailSender() : null;
  if (!sender) return finish(db, c.id, 'held', 'Email is switched off in ProTech OS (OUTBOUND_ENABLED). Nothing was sent.');
  if (!fromEmail) return finish(db, c.id, 'held', 'Set the “send from” address in Job settings. Nothing was sent.');
  const html = c.body.split(/\n{2,}/).map((p) => `<p>${p.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]!).replace(/\n/g, '<br>')}</p>`).join('');
  const result = await sender.send({ from: fromEmail, to: c.recipient, subject: c.subject ?? kindDef(c.kind).label, html, text: c.body }, `lifecycle-comm-${c.id}`);
  return finish(db, c.id, result.ok ? 'sent' : 'failed', result.ok ? null : `Email provider answered ${result.status}.`);
}

/** Sends what is due, for the kinds that are switched on. Held emails are retried once sending is on. */
export async function dispatchComms(db: Db, now = new Date()): Promise<{ handled: number; off: number }> {
  const settings = await getCommSettings(db);
  const due = await db.select().from(clientComms).where(and(inArray(clientComms.status, ['prepared', 'held']), lte(clientComms.dueAt, now)));
  let handled = 0, off = 0;
  for (const c of due) {
    const kind = settings.kinds[c.kind as CommKind];
    if (c.status === 'held' && c.channel !== 'email') continue; // texts held in Auto SMS are released there
    if (!kind?.enabled) { off++; continue; }
    if (c.status === 'prepared' && c.dueAt.getTime() < now.getTime() - STALE_MS) {
      await finish(db, c.id, 'skipped', 'Missed its time (it was switched off or the job was late).');
      handled++;
      continue;
    }
    if (c.kind === 'checkin_2mo' && c.status === 'prepared') {
      const [recent] = (await db.execute(sql`select 1 from core.timeline_events t join core.projects p on p.customer_id = t.customer_id
        where p.id = ${c.jobId} and t.kind in ('text', 'email', 'call') and t.occurred_at > ${new Date(now.getTime() - 60 * 86400_000)} limit 1`)).rows as Row[];
      if (recent) { await finish(db, c.id, 'skipped', 'We have been in touch in the last two months.'); handled++; continue; }
    }
    if (c.channel === 'sms') await sendText(db, c);
    else await sendEmail(db, c, settings.fromEmail);
    handled++;
  }
  return { handled, off };
}

export async function jobComms(db: Db, jobId: string) {
  const settings = await getCommSettings(db);
  const rows = await db.select().from(clientComms).where(eq(clientComms.jobId, jobId)).orderBy(clientComms.dueAt);
  return rows.map((c) => ({
    id: c.id, kind: c.kind, label: kindDef(c.kind)?.label ?? c.kind, channel: c.channel, dueAt: c.dueAt.toISOString(), status: c.status,
    recipient: c.recipient, subject: c.subject, body: c.body, detail: c.detail, kindOn: settings.kinds[c.kind as CommKind]?.enabled ?? false,
  }));
}

/** A person skips one prepared message. */
export async function skipComm(db: Db, jobId: string, id: string, userId: string) {
  const [row] = await db.update(clientComms).set({ status: 'skipped', detail: 'Skipped by a person.', actedById: userId, actedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(clientComms.id, id), eq(clientComms.jobId, jobId), eq(clientComms.status, 'prepared'))).returning();
  return row ?? null;
}

