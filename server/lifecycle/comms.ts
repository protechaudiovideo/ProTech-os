// Job communications are drafts until a person reviews the exact recipient, wording,
// schedule and equipment. Existing sender switches still gate every delivery attempt.
import { and, desc, eq, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { clientComms, smsMessages, smsOptOuts, smsTemplates, type ClientComm } from '@shared/schema';
import { isManualDraft, unsafeJobMessage, type JobDraft } from '@shared/job-messages';
import { isCommKind, renderComm, type CommKind } from '@shared/lifecycle';
import type { Db } from '../db';
import { mayDeliver } from '../platform/delivery-controls';
import { deliveryReceipt, emailSender } from '../platform/email';
import { getSettings as getSmsSettings } from '../autosms/core';
import { claimAndSend, insertOnce } from '../autosms/outbound';
import { normalizePhone, renderTemplate } from '../autosms/parser';
import { addDays, getCommSettings, localDate, localTime, prettyDate, TIME_ZONE } from './store';
import { contentBlock, digest, kindDef, messageContext, messageVersion, outreachBlock, type MessageContext } from './message-context';
import { audit } from '../core/audit';
import { currentPrincipal } from '../access/middleware';
import { loadPrincipal } from '../access/permissions';
import { badRequest, conflict, forbidden } from '../lib/http';

type Row = Record<string, unknown>;
const STALE_MS = 36 * 3600_000;
const pending = ['prepared', 'queued', 'held'];
const resetReview = { reviewedAt: null, reviewedById: null, reviewedVersion: null };
type JobFacts = MessageContext['facts'];

// Creation, review and dispatch must agree on one job history, even when two
// runtimes have distinct request IDs. Commit the claim before calling the sender.
async function lockComms(db: Db, jobId: string) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'job-comms:' + jobId.toLowerCase()}))`);
}

type DraftOrder = Pick<ClientComm,'createdAt'|'id'>;
const earlier = (a: DraftOrder, b: DraftOrder) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
const normalize = (s: string) => s.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/gu, '').replace(/\s+/gu, ' ').trim().toLowerCase();
const duplicate = 'A matching email is already waiting. Review or skip the existing draft first.';
const unresolved = 'A previous email may already have gone out. Check the provider record before sending another copy.';

type EmailEvent = Pick<ClientComm, 'channel'|'kind'|'body'|'recipient'|'contextVersion'> & Partial<DraftOrder>;

function emailHistory(row: EmailEvent, rows: ClientComm[]) {
  // Retry time, request ID, contact alias and subject edits do not make a new delivery.
  // An unresolved submission also holds reworded attempts at the same event.
  const to = row.recipient?.trim().toLowerCase();
  if (row.channel !== 'email' || !to) return {};
  const body = normalize(row.body);
  const copies: ClientComm[] = [];
  for (const c of rows) {
    if (c.id === row.id || c.channel !== 'email' || c.recipient?.trim().toLowerCase() !== to) continue;
    const sameText = normalize(c.body) === body;
    if (['sending','unknown'].includes(c.status) && (sameText || (c.kind === row.kind && c.contextVersion === row.contextVersion))) {
      return { reason: unresolved };
    }
    if (sameText) copies.push(c);
  }
  // A deterministic winner protects duplicate rows created before this check.
  const waiting = copies.filter(c => pending.includes(c.status)).sort(earlier)[0];
  if (waiting && (!row.id || !row.createdAt || earlier(waiting, {id:row.id, createdAt:row.createdAt}) < 0)) return { waiting, reason: duplicate };
  const prior = copies.filter(c => ['sent','delivered','failed'].includes(c.status))
    .sort((a,b) => (b.actedAt ?? b.createdAt).getTime() - (a.actedAt ?? a.createdAt).getTime() || earlier(b,a))[0];
  if (!prior) return {};
  return { repeat: { id: prior.id, status: prior.status, at: (prior.deliveredAt ?? prior.actedAt ?? prior.createdAt).toISOString() } };
}

function approval(row: ClientComm, rows: ClientComm[]) {
  const { repeat, reason } = emailHistory(row, rows);
  const version = messageVersion(row);
  // Existing approvals cannot authorize a later attempt, even on legacy duplicate rows.
  return { version: repeat ? digest([version, repeat]) : version, repeat, reason };
}

async function mailFor(db: Db, jobId: string) {
  // Keep provider receipts stable through the transaction that checks them.
  return db.select().from(clientComms).where(and(eq(clientComms.jobId,jobId),eq(clientComms.channel,'email'))).for('share');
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
    const def = kindDef(kind)!;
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

type Plan = Awaited<ReturnType<typeof planFor>>[number];
function current(plan: Plan, context: MessageContext) {
  const channel = kindDef(plan.kind)!.channel;
  const contextVersion = digest([context.versionFor(plan.kind), plan]);
  return { ...plan, channel, contextVersion };
}

function matches(row: ClientComm, context: MessageContext, planned: Plan[]) {
  if (!isCommKind(row.kind) || !context.facts.customerId || !row.contextVersion || !row.recipient) return false;
  if (isManualDraft(row.kind)) {
    const person = context.audiences.find(p => p.id === row.contactId);
    return person && person.email === row.recipient && person.audience === row.audience && row.channel === 'email'
      && context.versionFor(row.kind, person) === row.contextVersion;
  }
  const plan = planned.find(p => p.kind === row.kind);
  if (!plan || row.audience !== 'client' || row.contactId !== null) return false;
  const fresh = current(plan, context);
  return fresh.contextVersion === row.contextVersion && fresh.channel === row.channel && fresh.recipient === row.recipient
    && fresh.subject === row.subject && fresh.body === row.body && fresh.dueAt.getTime() === row.dueAt.getTime();
}

const outdated = 'Job details, recipient or wording changed. Prepare a new draft and check it again.';
const unknown = 'Delivery is uncertain. Check provider history before taking any further action.';

function missed(row: ClientComm, now: Date) {
  if (now.getTime() - row.dueAt.getTime() > STALE_MS) return true;
  if (['confirm_24h','morning_eta'].includes(row.kind) && localDate(now) > localDate(row.dueAt)) return true;
  return false;
}

async function cancelQueued(db: Db, row: ClientComm) {
  if (!row.smsMessageId) return;
  const [sms] = await db.select().from(smsMessages).where(eq(smsMessages.id, row.smsMessageId)).for('update');
  if (!sms || !sms.dedupeKey?.startsWith('lifecycle:' + row.id) || !['queued','held','dry_run','missed'].includes(sms.status ?? '')) {
    throw conflict('Check the text delivery history before replacing this message.');
  }
  await db.update(smsMessages).set({ status: 'missed', errorDetails: 'Job message cancelled or superseded.' }).where(eq(smsMessages.id, sms.id));
}

async function supersede(db: Db, row: ClientComm, detail = outdated, removed = false) {
  await cancelQueued(db, row);
  await db.update(clientComms).set({ ...resetReview, ...(removed && { contextVersion: null }), status: 'superseded', detail, updatedAt: new Date() }).where(eq(clientComms.id, row.id));
}

/** No stale draft inherits its approval, including held mail and pending Auto SMS handoffs. */
export async function prepareComms(db: Db, now = new Date(), onlyJobId?: string) {
  let prepared = 0, moved = 0, dropped = 0;
  const jobs = onlyJobId ? [{id: onlyJobId}] : (await db.execute<{id:string}>(sql`select p.id from core.projects p
    left join core.job_lifecycle l on l.job_id=p.id
    where l.install_start >= ${addDays(localDate(now), -2)} or p.completed_at > ${new Date(now.getTime()-75*86400_000)}
      or l.stage_confirmations->'final_invoice'->>'at' >= ${addDays(localDate(now), -10)}
      or l.stage_confirmations->'complete'->>'at' >= ${addDays(localDate(now), -64)}
      or exists(select 1 from core.client_comms c where c.job_id=p.id and c.status in ('prepared','queued','held'))`)).rows;
  for (const job of jobs) {
    await db.transaction(async tx => {
      await lockComms(tx,job.id);
      const context = await messageContext(tx, job.id);
      const planned = context.facts.customerId ? await planFor(tx, context.facts) : [];
      const existing = await tx.select().from(clientComms).where(eq(clientComms.jobId, job.id)).for('update');
      for (const p of planned) {
        const fresh = current(p, context);
        const key = job.id + ':' + p.kind;
        const row = existing.find(e => e.dedupeKey === key);
        if (!row) {
          if (now.getTime() - p.dueAt.getTime() > STALE_MS || contentBlock(p.subject, p.body)) continue;
          const [added] = await tx.insert(clientComms).values({ ...fresh, jobId: job.id, dedupeKey: key }).onConflictDoNothing().returning();
          if (added) prepared++;
        } else if (pending.includes(row.status) || row.status === 'superseded') {
          if (contentBlock(p.subject, p.body)) {
            if (row.status !== 'superseded') { await supersede(tx, row, 'Replace the unsafe template before using it.'); dropped++; }
          } else if (row.contextVersion !== fresh.contextVersion || row.recipient !== fresh.recipient || row.body !== fresh.body || row.subject !== fresh.subject || row.dueAt.getTime() !== fresh.dueAt.getTime()) {
            await cancelQueued(tx, row);
            await tx.update(clientComms).set({ ...fresh, ...resetReview, smsMessageId: null, audience: 'client', contactId: null,
              status: 'prepared', detail: 'Updated for the latest job details. Review again.', updatedAt: new Date() })
              .where(eq(clientComms.id, row.id));
            moved++;
          }
        }
      }
      for (const row of existing) {
        if (!pending.includes(row.status)) continue;
        const manual = isManualDraft(row.kind);
        if (manual ? !matches(row, context, planned) : !planned.some(p => p.kind === row.kind)) {
          await supersede(tx, row, manual ? outdated : 'The visit or recipient is no longer available.', !manual);
          dropped++;
        }
      }
    });
  }
  return { prepared, moved, dropped };
}

export async function createJobDraft(db: Db, req: Request, jobId: string, input: JobDraft, now = new Date()) {
  const actor = currentPrincipal(req);
  return db.transaction(async tx => {
    await lockComms(tx,jobId);
    const context = await messageContext(tx, jobId);
    const person = context.audiences.find(p => p.id === input.contactId);
    if (!person || context.versionFor(input.kind, person) !== input.contextVersion) throw conflict(outdated);
    const hold = contentBlock(input.subject, input.body);
    if (hold) throw badRequest(hold);
    const dueAt = new Date(input.dueAt);
    const dedupeKey = jobId + ':draft:' + input.requestId;
    const draft = { jobId, dedupeKey, kind: input.kind, audience: person.audience, contactId: person.id, recipient: person.email,
      contextVersion: input.contextVersion, channel: 'email', dueAt, subject: input.subject, body: input.body };
    const history = await mailFor(tx,jobId);
    const original = history.find(c => c.dedupeKey === dedupeKey);
    const identical = (c: ClientComm) => messageVersion(c) === messageVersion({ ...c, ...draft });
    if (original) {
      if (!identical(original)) throw conflict('This draft has already been used. Refresh the job.');
      return { id: original.id, repeated: true };
    }
    const { waiting, reason } = emailHistory(draft, history);
    if (waiting && identical(waiting)) return { id: waiting.id, repeated: true };
    if (reason) throw conflict(reason);
    const completed = history.find(c => ['sent','delivered','failed'].includes(c.status) && identical(c));
    if (completed) return { id: completed.id, repeated: true };
    if (dueAt.getTime() < now.getTime()-60_000) throw badRequest('Choose a future time for this message.');
    const [created] = await tx.insert(clientComms).values(draft).returning();
    await audit(tx, req, { module: 'crm', action: 'client_message.drafted', entity: 'client_comm', entityId: created.id,
      after: { jobId, kind: input.kind, audience: person.audience, byId: actor.userId } });
    return { id: created.id, repeated: false };
  });
}

async function check(db: Db, row: ClientComm, now: Date) {
  const context = await messageContext(db, row.jobId);
  const planned = await planFor(db, context.facts);
  const review = approval(row, row.channel === 'email' ? await mailFor(db,row.jobId) : []);
  const reason = !matches(row, context, planned) ? outdated :
    missed(row, now) ? 'This message missed its time. Review the current schedule.' :
    contentBlock(row.subject, row.body) ?? review.reason ?? await outreachBlock(db, row, now);
  return { context, reason, review };
}

export async function reviewComm(db: Db, req: Request, jobId: string, id: string, version: string, resendOf?: string, now = new Date()) {
  const p = currentPrincipal(req);
  if (!p.isAdmin || p.via !== 'session') throw forbidden('Only a signed-in administrator may approve delivery.');
  await db.transaction(async tx => {
    await lockComms(tx,jobId);
    const [row] = await tx.select().from(clientComms).where(and(eq(clientComms.id,id), eq(clientComms.jobId,jobId))).for('update');
    if (!row || row.status !== 'prepared') throw conflict(outdated);
    const { reason, context, review } = await check(tx, row, now);
    if (reason) throw conflict(reason);
    if (version !== review.version) throw conflict(outdated);
    if (review.repeat?.id !== resendOf) throw conflict('Review the previous delivery before approving this email.');
    if (!context.settings.kinds[row.kind as CommKind]?.enabled) throw conflict('Sending this type of message is off in Job settings.');
    if (row.reviewedVersion === version && row.reviewedById === p.userId) return;
    await tx.update(clientComms).set({ reviewedById: p.userId, reviewedAt: now, reviewedVersion: version, detail: null, updatedAt: now })
      .where(eq(clientComms.id, row.id));
    await audit(tx, req, { module: 'crm', action: 'client_message.reviewed', entity: 'client_comm', entityId: id,
      after: { jobId, kind: row.kind, audience: row.audience, version, ...(resendOf && { resendOf }) } });
  });
}

async function finish(db: Db, id: string, status: string, detail: string | null, smsMessageId?: string | null, providerId?: string) {
  await db.update(clientComms).set({ status, detail, smsMessageId: smsMessageId ?? null, providerId, actedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(clientComms.id, id), eq(clientComms.status, 'sending')));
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
    if (recent) return finish(db, c.id, 'skipped', 'Another text is already recorded in Auto SMS. Check its delivery status.');
  }
  const settings = await getSmsSettings(db);
  const base = { phone: c.recipient, body: c.body, dedupeKey: `lifecycle:${c.id}:${c.reviewedVersion}`, sendOffset: c.kind, scheduledAt: c.dueAt };
  if (!settings?.globalSendEnabled || settings.sendMode === 'dry_run') {
    const row = await insertOnce(db, { ...base, direction: 'outbound', status: 'dry_run' });
    return finish(db, c.id, 'held', 'Auto SMS is paused or in dry run. No text went out.', row?.id);
  }
  if (settings.sendMode === 'manual_approval') {
    const row = await insertOnce(db, { ...base, direction: 'outbound', status: 'queued' });
    return finish(db, c.id, 'queued', 'Auto SMS needs manual approval. Check its history before following up.', row?.id);
  }
  const outcome = await claimAndSend(db, base, null);
  if (!outcome) return finish(db, c.id, 'unknown', unknown);
  const r = outcome.result;
  if ((r.status === 'sent' && !r.messageId) || (r.status === 'failed' && r.uncertain)) {
    return finish(db, c.id, 'unknown', unknown, outcome.message.id);
  }
  return finish(db, c.id, r.status === 'sent' ? 'sent' : r.status === 'failed' ? 'failed' : 'held', r.status === 'sent' ? null : r.status === 'failed' ? 'The text provider rejected this message.' : r.reason, outcome.message.id, r.status === 'sent' ? r.messageId : undefined);
}

async function sendEmail(db: Db, c: ClientComm, fromEmail: string): Promise<void> {
  if (!c.recipient) return finish(db, c.id, 'skipped', 'The customer has no email address.');
  const sender = await mayDeliver(db, 'project', c.recipient) ? emailSender() : null;
  if (!sender) return finish(db, c.id, 'held', 'Email is switched off in ProTech OS (OUTBOUND_ENABLED). Nothing was sent.');
  if (!fromEmail) return finish(db, c.id, 'held', 'Set the “send from” address in Job settings. Nothing was sent.');
  const html = c.body.split(/\n{2,}/).map((p) => `<p>${p.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]!).replace(/\n/g, '<br>')}</p>`).join('');
  const result = await sender.send({ from: fromEmail, to: c.recipient, subject: c.subject ?? kindDef(c.kind)!.label, html, text: c.body }, `lifecycle-comm-${c.id}`);
  const receipt = deliveryReceipt(result);
  if (receipt.state === 'uncertain') {
    return finish(db, c.id, 'unknown', unknown, null, receipt.providerId ?? undefined);
  }
  return finish(db, c.id, receipt.state === 'sent' ? 'sent' : 'failed', receipt.state === 'sent' ? 'Accepted by the email provider. Delivery is unconfirmed.' :
    `Email provider answered ${result.status}.`, null, receipt.providerId ?? undefined);
}

/** Commit a single dispatch claim before calling either provider. Unknown outcomes
 * and abandoned claims are never released by another worker. */
async function claim(db: Db, jobId: string, id: string, now: Date) {
  return db.transaction(async tx => {
    await lockComms(tx,jobId);
    const [row] = await tx.select().from(clientComms)
      .where(and(eq(clientComms.id, id), eq(clientComms.jobId,jobId), inArray(clientComms.status, pending), lte(clientComms.dueAt, now)))
      .for('update', { skipLocked: true });
    if (!row) return null;
    if (!row.reviewedAt || !row.reviewedVersion || !row.reviewedById) return null;
    const { context, reason, review } = await check(tx, row, now);
    const reviewer = await loadPrincipal(tx, row.reviewedById);
    if (reason || !reviewer?.isAdmin || row.reviewedVersion !== review.version) {
      await supersede(tx, row, reason || 'The message or reviewer changed. Review again.');
      return { skipped: true } as const;
    }
    if (!context.settings.kinds[row.kind as CommKind]?.enabled) return null;
    if (row.status === 'queued' || (row.status === 'held' && row.channel !== 'email')) return null;
    const [claimed] = await tx.update(clientComms).set({ status: 'sending', updatedAt: new Date() })
      .where(eq(clientComms.id,row.id)).returning();
    return { row: claimed, from: context.settings.fromEmail } as const;
  });
}

export async function dispatchComms(db: Db, now = new Date()) {
  const settings = await getCommSettings(db);
  const due = await db.select().from(clientComms).where(and(inArray(clientComms.status, pending), lte(clientComms.dueAt, now)));
  let handled = 0, off = 0, needsReview = 0;
  for (const row of due) {
    if (!settings.kinds[row.kind as CommKind]?.enabled) { off++; continue; }
    if (!row.reviewedAt || !row.reviewedVersion) { needsReview++; continue; }
    const result = await claim(db, row.jobId, row.id, now);
    if (!result) continue;
    handled++;
    if ('skipped' in result) continue;
    const c = result.row;
    try {
      if (c.channel === 'sms') await sendText(db, c);
      else await sendEmail(db, c, result.from);
    } catch {
      await finish(db, c.id, 'unknown', unknown);
    }
  }
  return { handled, off, needsReview };
}

/** Provider acceptance does not prove delivery. Only the provider can confirm it. */
export async function reconcileComms(db: Db, now = new Date()) {
  await db.update(clientComms).set({ status: 'unknown', detail: unknown, updatedAt: now })
    .where(and(eq(clientComms.status, 'sending'), lte(clientComms.updatedAt,new Date(now.getTime()-15*60_000))));
  // Only count an explicit delivery receipt for the exact outgoing text.
  await db.execute(sql`update core.client_comms c set status='delivered',delivered_at=${now},updated_at=${now},
      detail='Delivery confirmed by the text provider.' from autosms.messages m
    where c.channel='sms' and c.status='sent' and c.sms_message_id=m.id and c.provider_id is not null
      and m.direction='outbound' and m.status='delivered' and m.phone=c.recipient and m.body=c.body`);
  const sender = emailSender();
  if (!sender) return;
  // A timeout may still return a provider ID. Only a positive status lookup
  // can resolve that attempt. Without a reference or evidence it stays unknown.
  const pendingMail = await db.select().from(clientComms).where(and(eq(clientComms.channel,'email'),
    isNotNull(clientComms.providerId), sql`(${clientComms.status} = 'unknown' or
      (${clientComms.status} = 'sent' and ${clientComms.actedAt} > ${new Date(now.getTime()-7*86400_000)}))`))
    .orderBy(clientComms.updatedAt).limit(8);
  for (const row of pendingMail) {
    const status = await sender.status(row.providerId!).catch(() => null);
    const event = status?.ok ? status.lastEvent?.toLowerCase() : null;
    const delivered = !!event && ['delivered','opened','clicked'].includes(event);
    const failed = !!event && ['bounced','failed','suppressed','complained'].includes(event);
    const accepted = event === 'sent';
    await db.update(clientComms).set({
      status: delivered ? 'delivered' : failed ? 'failed' : accepted ? 'sent' : row.status,
      detail: delivered ? 'Delivery confirmed by the email provider.' : failed ? 'Email delivery failed. Check the recipient.' :
        accepted ? 'Accepted by the email provider. Delivery is unconfirmed.' : row.detail,
      deliveredAt: delivered ? now : null, updatedAt: now,
    }).where(and(eq(clientComms.id,row.id), eq(clientComms.status,row.status), eq(clientComms.providerId,row.providerId!)));
  }
}

export async function jobComms(db: Db, jobId: string, preparedContext?: MessageContext) {
  const rows = await db.select().from(clientComms).where(eq(clientComms.jobId, jobId)).orderBy(clientComms.dueAt);
  const context = preparedContext ?? (rows.some(row => isCommKind(row.kind) && pending.includes(row.status)) ? await messageContext(db, jobId) : undefined);
  const settings = context?.settings ?? await getCommSettings(db);
  const planned = context ? await planFor(db, context.facts) : [];
  return Promise.all(rows.map(async c => {
    const open = pending.includes(c.status);
    const unsafe = unsafeJobMessage((c.subject ?? '') + ' ' + c.body);
    const stale = !!(open && context && !matches(c, context, planned));
    const review = approval(c, open ? rows : []);
    const reason = !open ? null : stale ? outdated : contentBlock(c.subject, c.body) ?? review.reason ??
      (missed(c, new Date()) ? 'This message missed its time.' : await outreachBlock(db, c, new Date()));
    const { version, repeat } = review;
    return {
      id: c.id, kind: c.kind, label: kindDef(c.kind)?.label ?? c.kind, channel: c.channel, dueAt: c.dueAt.toISOString(), status: c.status,
      audience: c.audience ?? 'client', stale, version, repeat, reviewed: !!(c.reviewedAt && c.reviewedById && (!open || c.reviewedVersion === version) && !reason),
      reviewedAt: c.reviewedAt?.toISOString() ?? null, deliveredAt: c.deliveredAt?.toISOString() ?? null, reason,
      recipient: stale ? null : c.recipient, subject: unsafe ? null : c.subject, body: unsafe ? 'Hidden. Use the private form for temporary access.' : c.body,
      detail: c.detail, kindOn: settings.kinds[c.kind as CommKind]?.enabled ?? false,
    };
  }));
}

export async function skipComm(db: Db, jobId: string, id: string, userId: string) {
  return db.transaction(async tx => {
    const [row] = await tx.select().from(clientComms).where(and(eq(clientComms.id,id),eq(clientComms.jobId,jobId))).for('update');
    if (!row || !pending.includes(row.status)) return null;
    await cancelQueued(tx, row);
    await tx.update(clientComms).set({ status: 'skipped', detail: 'Skipped by a person.', actedById: userId, actedAt: new Date(), updatedAt: new Date() })
      .where(eq(clientComms.id, id));
    return row;
  });
}
