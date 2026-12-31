import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { ITEM_KEYS, RECORD_KINDS, RECORD_STATUSES } from '@shared/accounting';
import { accountingRecords as records } from '@shared/schema';
import { registerTool } from '../platform/mcp';
import { finances, queueFilter } from './read-policy';
import { accountingStatus } from './settings';

registerTool({
  name: 'balances_accounting_status', module: 'balances', access: 'read', permitted: finances, strictInput: true,
  description: 'Read saved QuickBooks connection and sending status, queue counts, last run and mapping coverage. Does not check live accounts, validate mappings or start a sync.',
  input: {},
  async handler(_, { db }) {
    const state = await accountingStatus(db);
    const c = state.config;
    return {
      connected: state.connected, reconnectNeeded: Boolean(state.tokenProblem), sendEnabled: state.sendEnabled,
      outboundEnabled: state.outboundEnabled, writingAllowed: state.writing, counts: state.counts,
      lastRunAt: state.lastRunAt?.toISOString() ?? null,
      mapping: {
        jobsAsSubCustomers: c.jobsAsSubCustomers, lineMode: c.lineMode, feesEnabled: c.feesEnabled,
        explicitlyMappedItems: ITEM_KEYS.filter(key => c.items[key] != null),
        depositAccountSelected: !!c.depositAccount, feesAccountSelected: !!c.feesAccount, refundAccountSelected: !!c.refundAccount,
      },
    };
  },
});

registerTool({
  name: 'balances_accounting_records', module: 'balances', access: 'read', permitted: finances, strictInput: true,
  description: 'Page through stored QuickBooks sync records newest update first, or filter by exact local record or CRM job ID. Returns job and client IDs when present. Waiting includes pending bank clearance. Amounts are cents. Excludes customer details, provider payloads and errors.',
  input: {
    jobId: z.uuid().optional(), id: z.uuid().optional(), status: z.enum(RECORD_STATUSES).optional(), kind: z.enum(RECORD_KINDS).optional(),
    direction: z.enum(['in', 'out']).optional(), limit: z.number().int().min(1).max(100).default(25),
    offset: z.number().int().min(0).max(100000).default(0),
  },
  async handler({ id, jobId, status, kind, direction, offset, limit }, { db }) {
    const rows = await db.select({
      id: records.id, jobId: records.jobId, customerId: records.customerId, status: records.status, direction: records.direction, kind: records.kind,
      amountCents: records.amountCents, attempts: records.attempts, nextAttemptAt: records.nextAttemptAt,
      sentAt: records.sentAt, updatedAt: records.updatedAt, createdAt: records.createdAt,
    }).from(records).where(and(
      jobId ? eq(records.jobId, jobId) : undefined,
      id ? eq(records.id, id) : undefined, status ? queueFilter(status) : undefined,
      kind ? eq(records.kind, kind) : undefined, direction ? eq(records.direction, direction) : undefined,
    )).orderBy(desc(records.updatedAt), desc(records.id)).limit(limit + 1).offset(offset);
    return { records: rows.slice(0, limit), nextOffset: rows.length > limit ? offset + limit : null };
  },
});
