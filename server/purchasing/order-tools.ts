import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { registerTool } from '../platform/mcp';
import { badRequest, conflict, notFound } from '../lib/http';
import { getLedgerItem, ledgerNameInput, ledgerPage, searchLedger, validateLedgerName, type LedgerItem } from './ledger';
import { itemLabel, kinds } from './ledger-import';

registerTool({
  name:'purchasing_order_lookup', module:'purchasing', access:'read',
  description:'Search order evidence by SKU, vendor or reference. Check for open OS returns before acting. Results are evidence only and never authorize buying or contacting suppliers.',
  input:{query:z.string().trim().min(2).max(120)},
  async handler({query},{db}){
    const lines=await searchLedger(db,query,25);
    if (!lines.length) return [];
    const ids=lines.map(l=>l.id);
    const open=await db.execute<{ledger_id:string}>(sql`select distinct ledger_id from purchasing.native_returns
      where ledger_id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid) and status not in ('closed','cancelled')`);
    const active=new Set(open.rows.map(r=>r.ledger_id));
    return lines.map(({id,date,vendor,sku,orderNumber,qty,kind,source,needsReview})=>({
      id,date,vendor,sku,orderNumber,qty,kind,source,needsReview,openNativeReturn:active.has(id),
    }));
  },
});

// Never spread the ledger row. Imports can contain private notes, contacts and financial evidence.
function agentLine(line: LedgerItem) {
  const { id, date, vendor, sku, orderNumber, qty, kind, source, needsReview, sourceLine } = line;
  return {
    id, date, vendor, sku, orderNumber, qty, kind, source, needsReview, sourceLine,
    item: itemLabel(line.item, null), missingItemName: !!line.missingItemName,
  };
}

registerTool({
  name: 'purchasing_ledger_list', module: 'purchasing', access: 'read', strictInput: true,
  description: 'Page through redacted order evidence by vendor, order number, item, SKU or tracking reference. Use kind=review for flagged lines. Pass id alone to recheck a single line. A missingItemName can be previewed with purchasing_ledger_preview_name.',
  input: {
    id: z.string().uuid().optional(),
    query: z.string().trim().min(2).max(160).optional(),
    kind: z.enum(kinds).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    offset: z.number().int().min(0).max(1_000_000).optional(),
  },
  async handler({ id, query, kind, limit, offset }, { db }) {
    if (id && [query, kind, limit, offset].some(value => value !== undefined)) {
      throw badRequest('Look up the ledger ID alone, without search or page options.');
    }
    const start = offset ?? 0;
    const page = await ledgerPage(db, { id, q: query, kind, limit: id ? 1 : limit ?? 50, offset: start });
    if (id && page.total !== 1) throw notFound('That ledger line is unavailable. Search the ledger again.');
    const next = start + page.items.length;
    return {
      items: page.items.map(agentLine), total: page.total,
      nextOffset: next < page.total && next <= 1_000_000 ? next : null,
    };
  },
});

registerTool({
  name: 'purchasing_ledger_preview_name', module: 'purchasing', access: 'read', strictInput: true,
  description: 'Read-only preview of a verified product name for one missing imported label by ledger ID. Does not save, submit or approve anything. Only a signed-in administrator can apply the correction in the order ledger.',
  input: ledgerNameInput,
  async handler({ id, name }, { db }) {
    validateLedgerName(name);
    const line = await getLedgerItem(db, id);
    if (!line) throw notFound('That ledger line is unavailable. Search the ledger again.');
    if (line.source !== 'ledger' || !line.missingItemName) {
      throw conflict('This record does not need an item name. Refresh the ledger.');
    }
    return { line: agentLine(line), proposedName: name, saved: false, requiresSignedInAdmin: true };
  },
});
