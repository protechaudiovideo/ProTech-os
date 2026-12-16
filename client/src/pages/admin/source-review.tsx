import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { post } from '@/lib/api';
import type { sourceFreshness } from '@server/datamove/freshness';

const sources = { projects: 'Projects', inventory: 'Inventory', protrack: 'Package Track', timeclock: 'Time Track' };
const reasons: Record<string, string> = {
  'not-configured': 'No source connection here.',
  'copy-active': 'Wait for the current import to finish.',
  'over-limit': 'Too many records for this check.',
  unavailable: 'Could not verify the source. Check access and try again.',
};

function Source({ name, label }: { name: string; label: string }) {
  const check = useMutation({
    mutationFn: () => post<Awaited<ReturnType<typeof sourceFreshness>>>('/api/admin/health/source-review/' + name, {}),
    retry: false,
  });
  const result = check.data;
  return <div className="space-y-1 py-1">
    <button type="button" className="min-h-10 text-left font-medium text-brand-ink disabled:opacity-50"
      disabled={check.isPending} onClick={() => check.mutate()}>
      {check.isPending ? 'Checking' : 'Check'} {label}
    </button>
    <div role="status">
      {check.isError && 'Check failed. Try again.'}
      {result && (result.status !== 'checked' ? reasons[result.status] ?? 'Check unavailable.' :
        result.tables.map(t => <div key={t.step} className="border-t border-line py-2">
          <p className="text-ink">{t.label} · {t.sourceRows.toLocaleString()} rows</p>
          <p>{t.unrecognized} without a copy record · {t.modifiedAfterCopy === null ? 'Edit dates unavailable' : t.modifiedAfterCopy + ' edited later'}</p>
          {t.modifiedAfterCopy !== null && t.unknownModification > 0 && <p>{t.unknownModification} without a reliable edit date</p>}
        </div>))}
    </div>
  </div>;
}

export function SourceReview() {
  return <>
    <p>Compare selected Replit tables with the demo copy history. Only counts are shown. Skipped rows can appear as missing. A zero count cannot confirm live data, files or bot activity.</p>
    {Object.entries(sources).map(([name, label]) => <Source key={name} name={name} label={label} />)}
  </>;
}

type Snapshot = Awaited<ReturnType<typeof import('@server/datamove/inventory-parity').inventoryParity>>;

export function InventoryReview({demo}: {demo:boolean}) {
  const check = useMutation({
    mutationFn: () => post<Snapshot>('/api/admin/health/inventory-parity/' + (demo ? 'legacy' : 'os'), {}),
    retry: false,
  });
  const [reference, setReference] = useState('');
  const input = reference.trim().split(/\s+/);
  const rows = check.data?.groups ?? [];
  const valid = rows.length > 0 && input.length === rows.length &&
    rows.every(g => input.some(s => s.startsWith(g.key + '=') && /^[a-f0-9]{64}$/.test(s.slice(g.key.length + 1))));
  const mismatch = rows.filter(g => !input.includes(g.key + '=' + g.digest));
  return <div className="space-y-2">
    <p>{demo ? 'Read Replit Inventory and active project demand. Paste the comparison code into the same panel on Live.'
      : 'Check current OS stock against the code from Demo. Comparison stays in this browser.'}</p>
    <button className="min-h-10 font-medium text-brand-ink disabled:opacity-50" type="button"
      disabled={check.isPending} onClick={() => check.mutate()}>
      {check.isPending ? 'Checking…' : demo ? 'Check Replit stock' : 'Check OS stock'}
    </button>
    {check.isError && <p role="alert">Unable to compare the complete inventory. Try again.</p>}
    {check.data && <>
      <p>Checked {new Date(check.data.checkedAt).toLocaleString()} · {rows.find(r=>r.key==='items')?.rows} items</p>
      <textarea aria-label="Stock comparison code" className="block w-full rounded-lg border bg-background p-2 text-xs"
        readOnly={demo} rows={3} maxLength={2400} placeholder="Paste the code from Demo"
        value={demo ? rows.map(g=>g.key+'='+g.digest).join(' ') : reference}
        onFocus={e=>{if(demo) e.currentTarget.select()}} onChange={e=>setReference(e.target.value)} />
      {!demo && reference.trim() && <div role="status">
        {!valid ? 'Paste the complete comparison code.' : mismatch.length
          ? 'Review differences in ' + mismatch.map(g=>g.label.toLowerCase()).join(', ') + '.'
          : 'All checked stock and reservation fields match.'}
      </div>}
      <details>
        <summary className="cursor-pointer py-2">Checked fields</summary>
        {rows.map(g => <p key={g.key}>{g.label} · {g.rows} {g.rows===1?'row':'rows'}</p>)}
      </details>
      <p>Checks include active demand before deductions. Files, prices, audit history and connector activity require separate review.</p>
    </>}
  </div>;
}
