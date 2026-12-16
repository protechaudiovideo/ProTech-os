import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { registerTool } from '../platform/mcp';
import { searchLedger } from './ledger';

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
