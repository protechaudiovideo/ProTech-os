// Admin diagnostic only. Compare source keys to the copy ledger without running any
// copier, matching logic or checks. Neither database receives keys from the other.
import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { getCopier } from './registry';
import { ident, openSource, qualified, type SourceDb } from './source';

const scope = new Map<string, string[]>([
  ['projects', ['projects', 'items', 'technician_checklists', 'project_documents', 'item_comments', 'product_manuals']],
  ['inventory', ['locations', 'folders', 'items', 'project_inventory_deductions', 'project_item_inventory_links', 'project_deduction_flags']],
  ['protrack', ['packages', 'tracking_events', 'unassigned_photos']],
  ['timeclock', ['projects', 'time_entries', 'clock_in_requests', 'clock_out_requests', 'pto_requests', 'paychecks']],
]);
const MAX_ROWS = 25_000; // per table. Never return partial totals.

export type SourceFreshness = {
  status: 'checked' | 'not-configured' | 'unsupported' | 'unavailable' | 'over-limit' | 'copy-active';
  tables: {
    step: string;
    label: string;
    sourceRows: number;
    unrecognized: number; // Includes deliberately skipped records, e.g. duplicate tracking numbers.
    modifiedAfterCopy: number | null;
    unknownModification: number; // Recognized keys lacking a timestamp or completed step.
  }[];
};

type Row = { k: string; seconds: string | null };
class OverLimit extends Error {}

// openSource may still be waiting for a pooler handshake when the deadline expires.
// Close even a late connection. A single read transaction uses one snapshot per source.
export async function withSource<T>(url: string, read: (source: SourceDb) => Promise<T>): Promise<T> {
  const opening = openSource(url);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Source check timed out')), 12_000);
  });
  try {
    const source = await Promise.race([opening, deadline]);
    return await Promise.race([read(source), deadline]);
  } finally {
    clearTimeout(timer);
    void opening.then(source => source.close()).catch(() => undefined);
  }
}

/** A zero count cannot establish parity. This cannot see deleted source rows,
 * edits during a copy, missing target rows or changes with no timestamp. */
export async function sourceFreshness(db: Db, app: string): Promise<SourceFreshness> {
  const keys = scope.get(app);
  const copier = getCopier(app);
  if (!keys || !copier) return { status: 'unsupported', tables: [] };
  const url = process.env[copier.envVar]?.trim();
  if (!url) return { status: 'not-configured', tables: [] };
  try {
    const ledger = await db.transaction(async tx => {
      await tx.execute(sql`set local statement_timeout = 3000`);
      const active = await tx.execute(sql`select 1 from datamove.runs where app = ${app} and status in ('running', 'queued') limit 1`);
      if (active.rows.length) return null;
      const maps = new Map<string, Map<string, string | null>>();
      for (const step of keys) {
        const { rows } = await tx.execute<Row>(sql`
          select c.source_key as k, extract(epoch from s.finished_at)::text as seconds
          from datamove.copied_rows c
          left join datamove.steps s on s.run_id = c.last_run_id and s.key = c.step and s.status = 'done'
          where c.app = ${app} and c.step = ${step} limit ${MAX_ROWS + 1}
        `);
        if (rows.length > MAX_ROWS) throw new OverLimit();
        maps.set(step, new Map(rows.map(r => [r.k, r.seconds])));
      }
      return maps;
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    if (!ledger) return { status: 'copy-active', tables: [] };
    const tables = await withSource(url, source => source.read(async query => {
      await query('set local statement_timeout = 3000');
      // The legacy apps wrote UTC into timestamp-without-time-zone columns (docs/datamove.md).
      await query("set local time zone 'UTC'");
      const result: SourceFreshness['tables'] = [];
      for (const key of keys) {
        const step = copier.steps.find(s => s.key === key);
        if (!step || typeof step.source.key !== 'string' || step.source.where || step.source.query) {
          throw new Error('Unsupported source mapping');
        }
        const { source: s } = step;
        const modified = ['updated_at', 'last_updated'].find(c => s.columns.includes(c));
        const stamp = modified ? `extract(epoch from ${ident(modified)}::timestamptz)::text` : 'null';
        const rows = await query<Row>(`select ${ident(step.source.key)}::text as k, ${stamp} as seconds
          from ${qualified(s.schema ?? 'public', s.table)} limit ${MAX_ROWS + 1}`);
        if (rows.length > MAX_ROWS) throw new OverLimit();
        const known = ledger.get(key)!;
        let unrecognized = 0, changed = 0, unknownModification = 0;
        for (const row of rows) {
          const copied = known.get(row.k);
          if (copied === undefined) unrecognized++;
          else if (copied === null || row.seconds === null || !Number.isFinite(Number(row.seconds))) unknownModification++;
          else if (Number(row.seconds) > Number(copied)) changed++;
        }
        result.push({ step: key, label: step.label, sourceRows: rows.length, unrecognized,
          modifiedAfterCopy: modified ? changed : null, unknownModification });
      }
      return result;
    }));
    return { status: 'checked', tables };
  } catch (err) {
    // Neither driver errors nor source fields may reach the caller.
    return { status: err instanceof OverLimit ? 'over-limit' : 'unavailable', tables: [] };
  }
}
