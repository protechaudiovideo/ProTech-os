import { LayoutStack } from '@/components/ui/layout-stack';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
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
  return <LayoutStack space="tight" className="py-1">
    <Button className="self-start" type="button" variant="secondary"
      disabled={check.isPending} onClick={() => check.mutate()}>
      {check.isPending ? 'Checking' : 'Check'} {label}
    </Button>
    <div role="status">
      {check.isError && 'Check failed. Try again.'}
      {result && (result.status !== 'checked' ? reasons[result.status] ?? 'Check unavailable.' :
        result.tables.map(t => <div key={t.step} className="border-t border-line py-2">
          <p className="text-ink">{t.label} · {t.sourceRows.toLocaleString()} rows</p>
          <p>{t.unrecognized} without a copy record · {t.modifiedAfterCopy === null ? 'Edit dates unavailable' : t.modifiedAfterCopy + ' edited later'}</p>
          {t.modifiedAfterCopy !== null && t.unknownModification > 0 && <p>{t.unknownModification} without a reliable edit date</p>}
        </div>))}
    </div>
  </LayoutStack>;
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
  const [base, details, extra] = reference.trim().split('|');
  const input = base.trim().split(/\s+/);
  const rows = check.data?.groups ?? [];
  const parts = details?.split(' ').filter(Boolean) ?? [];
  const prior = new Map(parts.map(v=>[v.slice(0,24),v]));
  const valid = extra===undefined && (details===undefined || (parts.length===prior.size &&
    parts.every(p=>/^[a-f0-9]{120}$/.test(p)))) && rows.length > 0 && input.length === rows.length &&
    rows.every(g => input.some(s => s.startsWith(g.key + '=') && /^[a-f0-9]{64}$/.test(s.slice(g.key.length + 1))));
  const changes: string[] = [];
  if(valid && details!==undefined) {
    for (const item of check.data?.items ?? []) {
      const key = item.fingerprint.slice(0,24);
      const prev = prior.get(key);
      prior.delete(key);
      const fields = prev ? ['identity','quantity or status','location or reservation','reorder'].filter((_,i)=>{
        const start = 24*(i+1);
        return prev.slice(start,start+24)!==item.fingerprint.slice(start,start+24);
      }) : ['only in OS'];
      if(fields.length) changes.push(item.label+' · '+fields.join(', '));
    }
  }
  const mismatch = rows.filter(g => !input.includes(g.key + '=' + g.digest));
  return <LayoutStack space="related">
    <p>{demo ? 'Read Replit Inventory and active project demand. Paste the comparison code into the same panel on Live.'
      : 'Check current OS stock against the code from Demo. Comparison stays in this browser.'}</p>
    <Button className="self-start" type="button" variant="secondary"
      disabled={check.isPending} onClick={() => check.mutate()}>
      {check.isPending ? 'Checking…' : demo ? 'Check Replit stock' : 'Check OS stock'}
    </Button>
    {check.isError && <p role="alert">Unable to compare the complete inventory. Try again.</p>}
    {check.data && <>
      <p>Checked {new Date(check.data.checkedAt).toLocaleString()} · {rows.find(r=>r.key==='items')?.rows} items</p>
      <Textarea aria-label="Stock comparison code"
        readOnly={demo} rows={3} maxLength={3100000} placeholder="Paste the code from Demo"
        value={demo ? rows.map(g=>g.key+'='+g.digest).join(' ') + '|' + check.data.items.map(it=>it.fingerprint).join(' ') : reference}
        onFocus={e=>{if(demo) e.currentTarget.select()}} onChange={e=>setReference(e.target.value)} />
      {!demo && reference.trim() && <div role="status">
        {!valid ? 'Paste the complete comparison code.' : mismatch.length
          ? 'Review differences in ' + mismatch.map(g=>g.label.toLowerCase()).join(', ') + '.'
          : 'All checked stock and reservation fields match.'}
      </div>}
      {!demo && valid && mismatch.length>0 && details!==undefined && <details>
        <DisclosureSummary>Item differences · {changes.length + prior.size}</DisclosureSummary>
        {prior.size>0 && <p>{prior.size} only in Replit</p>}
        <ul className="max-h-64 space-y-1 overflow-auto break-words">
          {changes.map((change,i)=><li key={i}>{change}</li>)}
        </ul>
      </details>}
      <details>
        <DisclosureSummary>Checked fields</DisclosureSummary>
        {rows.map(g => <p key={g.key}>{g.label} · {g.rows} {g.rows===1?'row':'rows'}</p>)}
      </details>
      <p>Checks include active demand before deductions. Files, prices, audit history and connector activity require separate review.</p>
    </>}
  </LayoutStack>;
}
