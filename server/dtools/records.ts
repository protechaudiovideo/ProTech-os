import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  dtoolsRecordKinds, type DToolsRecord, type DToolsRecordKind, type DToolsRecords, type DToolsPaymentOverview,
} from '@shared/dtools-records';
import type { Db } from '../db';
import { conflict } from '../lib/http';
import { seal, unseal } from '../lib/seal';
import { registerTool } from '../platform/mcp';
import { canSync } from './access';

type Fields = Record<string, unknown>;
type Source = { kind: DToolsRecordKind; source_id: string; parent_id: string | null; outcome: string };
type Projection = { row: DToolsRecord; payments: DToolsRecord[] };
const owners = ['project', 'changeOrder', 'service'];
const input = z.strictObject({
  kind: z.enum(dtoolsRecordKinds),
  search: z.string().trim().max(150).optional(),
  parentId: z.string().min(1).max(180).optional(),
  offset: z.number().int().min(0).max(1_000_000).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

// Project only explicit display fields. In particular never index or return payment messages,
// credentials, notes, contact methods, addresses, attachments, payment links or bank details.
function label(x: unknown) {
  const s = typeof x === 'string' || typeof x === 'number' ? String(x).trim() : '';
  return s.length > 240 || /@|\/\/|www\.|[?\x00-\x1f]|\b(?:iban|routing|password|token|acct\.?\s*#)\b|(?:\d[ \-().]*){10}/i.test(s) ? '' : s;
}

function id(x: unknown) {
  return typeof x === 'string' && /^[a-zA-Z0-9:_-]{1,180}$/.test(x) ? x : '';
}

function date(x: unknown) {
  return typeof x === 'string' && /^\d{4}-\d\d-\d\d(?:T[\d:.Z+-]+)?$/.test(x) && Number.isFinite(Date.parse(x)) ? x : null;
}

// Round source dollars once, including negative change orders. Never infer a receipt from status.
function cents(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const n = Math.sign(value) * Math.round((Math.abs(value) + Number.EPSILON) * 100);
  return Number.isSafeInteger(n) ? n : null;
}

function project(source: Source, raw: Fields): Projection {
  const { kind, source_id: key, parent_id: parentId, outcome } = source;
  const amount = kind === 'product' ? raw.unitPrice : kind === 'time' ? raw.totalCost :
    kind === 'order' ? raw.total : kind === 'service' ? raw.fixedPrice :
    kind === 'opportunity' ? raw.price ?? raw.total : raw.price;
  const projectId = id(raw.projectId) || (kind === 'changeOrder' && parentId);
  const row: DToolsRecord = {
    kind, key, parentId, outcome,
    title: label(raw.name) || label(raw.projectName) || label(raw.supplier) || label(raw.model) || label(raw.type),
    number: label(raw.number) || label(raw.partNumber) || label(raw.projectNumber),
    status: label(raw.state) || label(raw.status) || label(raw.systemState) ||
      (typeof raw.isActive === 'boolean' ? (raw.isActive ? 'Active' : 'Inactive') : ''),
    stage: label(raw.stage), stageGroup: label(raw.stageGroup), systemState: label(raw.systemState),
    clientName: label(raw.clientName), version: label(raw.version),
    amountCents: cents(amount), date: date(raw.date) ?? date(raw.modifiedDate) ?? date(raw.createdDate),
    createdDate: date(raw.createdDate), modifiedDate: date(raw.modifiedDate),
    ...(typeof raw.isArchived === 'boolean' && { isArchived: raw.isArchived }),
    ...(kind === 'quote' && { acceptedDate: date(raw.acceptedDate) }),
    ...(kind === 'project' && { completedDate: date(raw.completedDate) }),
    ...(kind === 'service' && { pricePerMonthCents: cents(raw.pricePerMonth) }),
    ...(kind === 'time' && { minutes: typeof raw.hoursWorkedInMinutes === 'number' ? raw.hoursWorkedInMinutes : null }),
    ...(projectId && { projectId }),
  };
  if (!owners.includes(kind) || raw.payments == null) return { row, payments: [] };
  if (!Array.isArray(raw.payments)) throw conflict('Invalid D-Tools payments.');
  const payments = raw.payments.map((item, index): DToolsRecord => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw conflict('Invalid D-Tools payment.');
    const p = item as Fields;
    const paymentId = p.id === '00000000-0000-0000-0000-000000000000' ? '' : id(p.id);
    return {
      kind: 'payment', key: paymentId || 'missing/' + kind + '/' + key + '/' + index,
      parentKind: kind, parentId: key, parentNumber: row.number, parentTitle: row.title,
      projectId: kind === 'project' ? key : row.projectId, clientName: row.clientName,
      title: label(p.name), number: label(p.number), integrationNumber: label(p.integrationNumber),
      status: label(p.status), stage: '', outcome,
      amountCents: cents(p.totalAmount), subtotalCents: cents(p.amount), taxCents: cents(p.taxAmount),
      paidCents: cents(p.paidAmount), feeCents: cents(p.convenienceFee),
      date: date(p.billingDate), dueDate: date(p.dueDate), paidDate: date(p.paidDate),
      ...(!paymentId && { issue: 'unidentified' }),
    };
  });
  return { row, payments };
}

// Keep compact display fields encrypted as well. A list request need not download every
// quote line or attached project document to search ten invoice numbers.
export function recordSummarySeal(kind: string, key: string, parentId: string | null, outcome: string, data: Fields): string {
  return seal(project({ kind: z.enum(dtoolsRecordKinds).parse(kind), source_id: key, parent_id: parentId, outcome }, data));
}

type Entry = Source & { summary: boolean; payload: string };

function read(entry: Entry) {
  try {
    if (!entry.summary) {
      const raw = unseal<Fields | null>(entry.payload, null);
      if (raw && (!raw.id || raw.id === entry.source_id)) return project(entry, raw);
    } else {
      const result = unseal<Projection | null>(entry.payload, null);
      if (result && result.row.key === entry.source_id && result.row.kind === entry.kind &&
          result.row.parentId === entry.parent_id && Array.isArray(result.payments)) {
        result.row.outcome = entry.outcome;
        for (const p of result.payments) p.outcome = entry.outcome;
        return result;
      }
    }
  } catch { /* A read failure must never silently lower a financial total. */ }
  throw conflict('Unable to verify the D-Tools record. Check the sync before using these totals.');
}

function matches(row: DToolsRecord, term: string) {
  return !term || [row.title, row.number, row.parentNumber, row.parentTitle, row.status, row.systemState, row.stage,
    row.stageGroup, row.outcome, row.clientName, row.key, row.integrationNumber, row.parentId, row.projectId, row.issue]
    .some(v => v?.toLowerCase().includes(term));
}

// A payment may be repeated under both a project and a change order. Deduplicate across
// all owners before filtering so an owner filter cannot hide a contradictory amount.
function paymentRows(entries: DToolsRecord[], term: string, parentId?: string) {
  const groups = new Map<string, DToolsRecord[]>();
  for (const p of entries) {
    const k = p.key.toLowerCase();
    const items = groups.get(k);
    if (items) items.push(p);
    else groups.set(k, [p]);
  }
  const rows: DToolsRecord[] = [];
  const fields: (keyof DToolsRecord)[] = ['number', 'integrationNumber', 'status', 'amountCents', 'paidCents',
    'subtotalCents', 'taxCents', 'feeCents', 'date', 'paidDate', 'dueDate', 'projectId'];
  for (const group of groups.values()) {
    const row = group.find(p => (!parentId || p.parentId === parentId || p.projectId === parentId) && matches(p, term));
    if (!row) continue;
    if (group.some(p => fields.some(field => p[field] !== row[field]))) {
      rows.push({ ...row, issue: 'conflict', outcome: 'review', status: 'Conflicting records', amountCents: null,
        paidCents: null, subtotalCents: null, taxCents: null, feeCents: null, date: null, dueDate: null, paidDate: null });
    } else rows.push(row);
  }
  return rows;
}

function overview(rows: DToolsRecord[]) {
  const totals: DToolsPaymentOverview = {
    count: rows.length, totalCents: 0, paidCents: 0, unknownPaid: 0, unknownTotal: 0, conflicts: 0, unidentified: 0,
  };
  for (const row of rows) {
    if (row.issue === 'conflict') totals.conflicts++;
    else if (row.issue === 'unidentified') totals.unidentified++;
    else {
      if (row.amountCents == null) totals.unknownTotal++;
      else totals.totalCents += row.amountCents;
      if (row.paidCents == null) totals.unknownPaid++;
      else totals.paidCents += row.paidCents;
      if (!Number.isSafeInteger(totals.totalCents) || !Number.isSafeInteger(totals.paidCents))
        throw conflict('D-Tools payment totals exceed the supported range.');
    }
  }
  return totals;
}

async function records(db: Db, { kind, search, parentId, offset = 0, limit = 25 }: z.infer<typeof input>): Promise<DToolsRecords> {
  type Snapshot = Entry & { run_id: number; status: 'complete' | 'partial' };
  const payment = kind === 'payment';
  const parentKind = kind === 'quote' ? 'opportunity' : kind === 'changeOrder' || kind === 'time' ? 'project' : null;
  const requested = payment ? owners : parentKind ? [kind, parentKind] : [kind];
  // Choose the run and read its rows in one snapshot even if a refresh finishes concurrently.
  const source = await db.execute<Snapshot>(sql`
    with latest as (select id, status from core.dt_sync_runs where status in ('complete','partial') order by id desc limit 1)
    select latest.id as run_id, latest.status, r.kind, r.source_id, r.parent_id, r.outcome,
      r.summary_sealed is not null as summary, coalesce(r.summary_sealed,r.sealed) as payload
    from latest left join core.dt_sync_records r on r.run_id=latest.id
      and r.kind=any(${sql.param(requested)}::text[])
    order by r.kind desc, r.source_id`);
  const latest = source.rows[0];
  const views = source.rows.filter(r => r.kind).map(read);
  // Child endpoints often omit the client. Resolve only by the exact source ID
  // within this refresh, never by name or displayed number.
  const parents = new Map(views.filter(v => v.row.kind === (payment ? 'project' : parentKind)).map(v => [v.row.key, v.row]));
  const selected = payment ? views.flatMap(v => v.payments) : views.map(v => v.row).filter(r => r.kind === kind);
  for (const row of selected) {
    const parent = parents.get((payment ? row.projectId : row.parentId) || '');
    if (!parent) continue;
    row.clientName ||= parent.clientName;
    if (!payment) {
      row.parentNumber = parent.number;
      row.parentTitle = parent.title;
      row.parentKind = parent.kind;
    }
  }
  const term = search?.toLowerCase() || '';
  const rows = payment ? paymentRows(selected, term, parentId)
    : selected.filter(r => (!parentId || r.parentId === parentId) && matches(r, term));
  rows.sort((a, b) => (b.date || '').localeCompare(a.date || '') ||
    a.number.localeCompare(b.number, 'en', { numeric: true }) || a.key.localeCompare(b.key));
  return {
    runId: latest?.run_id ?? null, runStatus: latest?.status ?? null,
    total: rows.length, nextOffset: rows.length > offset + limit ? offset + limit : null,
    rows: rows.slice(offset, offset + limit), payments: payment ? overview(rows) : null,
  };
}

registerTool({
  name: 'dtools_sync_records', prefix: 'dtools', module: 'proposals', access: 'read', permitted: canSync, strictInput: true,
  description: 'Admin only. Search the last completed or partial D-Tools refresh by kind, stage, status, name, reference or parent ID. ' +
    'Use kind payment for source invoice numbers, billing dates, taxes and reported payments. Totals span all matching pages, ' +
    'deduplicated by payment ID, exclude conflicts and missing IDs and include all statuses. Source evidence only. ' +
    'Bank confirmations and live ledger balances require separate checks. Follow nextOffset until null and check runId and runStatus.',
  input: input.shape,
  handler: (args, { db }) => records(db, args),
});
