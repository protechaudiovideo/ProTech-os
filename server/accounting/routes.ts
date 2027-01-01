// REST for Finance → Accounting (docs/features/accounting.md ACC-080..ACC-086), mounted at /api/accounting.
//   view    admins and Account Balances users (seesFinances, D-39): status, counts, sync log, review list, mapping
//   change  admins in a signed-in session: "Send to QuickBooks", the mapping, Retry, Sync now, review picks, backfill
// Every change is audited.
import { Router, type Request } from 'express';
import { z } from 'zod';
import { and, desc, eq, ilike, lt, type SQL } from 'drizzle-orm';
import { accountingRecords, type AccountingRecord } from '@shared/schema';
import { accountingSettingsSchema, qboWebUrl, type AccountingRecordView } from '@shared/accounting';
import { finances, queueFilter } from './read-policy';
import type { Db } from '../db';
import { env } from '../env';
import { badRequest, conflict, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { currentPrincipal } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import { QboAuthError } from '../money/qbo';
import { qboClient } from './client';
import { backfillPreview, runBackfill } from './backfill';
import { applyInbound } from './inbound';
import { mappingView } from './mapping';
import { accountingStatus, getAccountingSettings, saveAccountingSettings, sendBlocker } from './settings';
import { loadRecord, updateRecord } from './store';
import { runAccountingSync } from './sync';

const admin = (p: Principal) => p.isAdmin && p.via === 'session';
function need(ok: boolean, message?: string) {
  if (!ok) throw forbidden(message);
}

export function recordView(r: AccountingRecord): AccountingRecordView {
  return {
    id: r.id, jobId: r.jobId, customerId: r.customerId, kind: r.kind as AccountingRecordView['kind'], direction: r.direction as 'out' | 'in', summary: r.summary, amountCents: r.amountCents,
    status: r.status as AccountingRecordView['status'], waitingFor: r.waitingFor, qboType: r.qboType, qboId: r.qboId,
    qboUrl: qboWebUrl(r.qboType, r.qboId, env().QBO_ENVIRONMENT === 'sandbox'), attempts: r.attempts, nextAttemptAt: r.nextAttemptAt?.toISOString() ?? null,
    lastError: r.lastError, detail: r.detail, sentAt: r.sentAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(), candidates: r.candidates ?? null,
  };
}

const recordParam = async (db: Db, req: Request) => {
  const r = await loadRecord(db, uuidParam.parse(req.params.id));
  if (!r) throw notFound('That sync record is gone.');
  return r;
};

export function accountingRoutes(db: Db) {
  const r = Router();

  // @mcp balances_accounting_status
  r.get('/', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p), 'Accounting is office only.');
    res.json({ ...(await accountingStatus(db)), permissions: { change: admin(p) } });
  });

  r.put('/settings', async (req, res) => {
    const p = currentPrincipal(req);
    need(admin(p), 'Only an admin changes accounting settings.');
    const body = parseBody(accountingSettingsSchema, req);
    const before = await getAccountingSettings(db);
    await saveAccountingSettings(db, { sendEnabled: body.sendEnabled, config: body.config as never }, p.userId);
    if (body.sendEnabled !== undefined && body.sendEnabled !== before.sendEnabled) {
      await audit(db, req, { module: 'accounting', action: body.sendEnabled ? 'accounting.send_on' : 'accounting.send_off', before: { sendEnabled: before.sendEnabled }, after: { sendEnabled: body.sendEnabled } });
    }
    if (body.config) await audit(db, req, { module: 'accounting', action: 'accounting.settings_updated', before: before.config, after: body.config });
    res.json({ ...(await accountingStatus(db)), permissions: { change: true } });
  });

  // @mcp balances_accounting_records
  r.get('/records', async (req, res) => {
    need(finances(currentPrincipal(req)), 'Accounting is office only.');
    const parsed = z.object({
      status: z.enum(['all', 'waiting', 'failed', 'sent', 'review', 'skipped']).default('all'),
      jobId: z.uuid().optional(),
      q: z.string().trim().max(100).optional(),
      before: z.string().datetime().optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50),
    }).safeParse(req.query);
    if (!parsed.success) throw badRequest('Check the project ID and accounting filters.');
    const q = parsed.data;
    const where: SQL[] = [];
    if (q.status !== 'all') where.push(queueFilter(q.status));
    if (q.jobId) where.push(eq(accountingRecords.jobId, q.jobId));
    if (q.q) where.push(ilike(accountingRecords.summary, `%${q.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`));
    if (q.before) where.push(lt(accountingRecords.updatedAt, new Date(q.before)));
    const rows = await db.select().from(accountingRecords).where(where.length ? and(...where) : undefined).orderBy(desc(accountingRecords.updatedAt)).limit(q.limit + 1);
    res.json({ records: rows.slice(0, q.limit).map(recordView), more: rows.length > q.limit });
  });

  r.post('/records/:id/retry', async (req, res) => {
    const p = currentPrincipal(req);
    need(admin(p), 'Only an admin retries.');
    const rec = await recordParam(db, req);
    if (!['failed', 'waiting'].includes(rec.status)) throw conflict('Only failed or waiting records can be retried.', 'not_retryable');
    await updateRecord(db, rec.id, { status: 'waiting', nextAttemptAt: null, attempts: 0, lastError: null });
    await audit(db, req, { module: 'accounting', action: 'accounting.retry', entity: 'accounting_record', entityId: rec.id });
    if (rec.direction === 'in') {
      res.json({ record: recordView(await applyInbound(db, (await loadRecord(db, rec.id))!)) });
      return;
    }
    const s = await accountingStatus(db);
    if (s.writing) await runAccountingSync(db, { recordIds: [rec.id], inbound: false });
    const after = (await loadRecord(db, rec.id))!;
    res.json({ record: recordView(after), held: s.writing ? null : s.blocker });
  });

  // Review list: Ben picks the QuickBooks customer (or "create a new one").
  r.post('/records/:id/pick', async (req, res) => {
    const p = currentPrincipal(req);
    need(admin(p), 'Only an admin picks the QuickBooks customer.');
    const rec = await recordParam(db, req);
    if (rec.kind !== 'customer' || rec.status !== 'review') throw conflict('This record is not waiting for a pick.', 'not_review');
    const body = parseBody(z.union([z.object({ qboCustomerId: z.string().trim().min(1).max(40) }), z.object({ createNew: z.literal(true) })]), req);
    if ('qboCustomerId' in body && !(rec.candidates ?? []).some((c) => c.qboId === body.qboCustomerId)) throw badRequest('Pick one of the listed QuickBooks customers.');
    await updateRecord(db, rec.id, {
      status: 'waiting', waitingFor: null, attempts: 0, nextAttemptAt: null,
      payload: { ...rec.payload, ...('qboCustomerId' in body ? { pickedQboId: body.qboCustomerId, createNew: false } : { createNew: true, pickedQboId: null }) },
    });
    await audit(db, req, { module: 'accounting', action: 'accounting.customer_picked', entity: 'customer', entityId: rec.customerId ?? undefined, after: body });
    const s = await accountingStatus(db);
    if (s.writing) await runAccountingSync(db, { inbound: false });
    res.json({ record: recordView((await loadRecord(db, rec.id))!), held: s.writing ? null : s.blocker });
  });

  r.post('/run', async (req, res) => {
    const p = currentPrincipal(req);
    need(admin(p), 'Only an admin runs the sync.');
    const out = await runAccountingSync(db);
    await audit(db, req, { module: 'accounting', action: 'accounting.run', after: { status: out.status, sent: out.sent, failed: out.failed } });
    res.json(out);
  });

  // @mcp balances_accounting_status
  r.get('/mapping', async (req, res) => {
    need(finances(currentPrincipal(req)), 'Accounting is office only.');
    const s = await accountingStatus(db);
    if (!s.connected) {
      res.json({ connected: false, config: s.config });
      return;
    }
    try {
      const client = await qboClient(db);
      if (!client) {
        res.json({ connected: false, config: s.config });
        return;
      }
      res.json({ connected: true, config: s.config, ...(await mappingView({ db, client, now: new Date(), cache: {} })) });
    } catch (err) {
      if (err instanceof QboAuthError) throw conflict(err.message, 'qbo_reconnect');
      throw err;
    }
  });

  r.get('/backfill', async (req, res) => {
    need(admin(currentPrincipal(req)), 'Only an admin backfills.');
    res.json(await backfillPreview(db));
  });

  r.post('/backfill', async (req, res) => {
    const p = currentPrincipal(req);
    need(admin(p), 'Only an admin backfills.');
    const body = parseBody(z.object({ ids: z.array(z.string().min(1).max(100)).max(5000).optional() }), req);
    const out = await runBackfill(db, body.ids);
    await audit(db, req, { module: 'accounting', action: 'accounting.backfill', after: out });
    const s = await getAccountingSettings(db);
    res.json({ ...out, held: sendBlocker(s, (await accountingStatus(db)).connected) });
  });

  return r;
}
