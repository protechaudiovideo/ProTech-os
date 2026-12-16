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
