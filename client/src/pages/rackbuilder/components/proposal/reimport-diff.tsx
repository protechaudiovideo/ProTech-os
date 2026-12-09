import { useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { getGetProposalImportQueryKey, getListProjectProposalImportsQueryKey, type ProposalRow } from '@/pages/rackbuilder/api';
import { inputCls } from '@/pages/rackbuilder/components/projects/bits';
import { errMessage } from '@/pages/rackbuilder/lib/projects/adapters';
import { resolveReimport, type ComparisonDecision, type ImportComparison } from '@/pages/rackbuilder/lib/proposal-import-api';

export function ReimportDiff({ comparison, onResolved }: { comparison: ImportComparison; onResolved: () => void }) {
  const qc = useQueryClient();
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [removed, setRemoved] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const source = comparison.source.rows;
  const [candidate, setCandidate] = useState<ProposalRow[]>(() => comparison.candidate.rows.map(row => ({ ...row })));
  useEffect(() => { setChoices({}); setRemoved([]); setCandidate(comparison.candidate.rows.map(row => ({ ...row }))); }, [comparison.candidate.id]);
  const edit = (id: string, changes: Partial<ProposalRow>) => setCandidate(rows => rows.map(row => row.id === id ? { ...row, ...changes } : row));
  const selected = useMemo(() => new Set(Object.values(choices).filter(x => x !== '__add__')), [choices]);
  const missing = source.filter(r => !selected.has(r.id));
  const complete = candidate.every(r => !!choices[r.id] && r.model.trim() && Number.isInteger(r.quantity) && r.quantity > 0 && r.quantity <= 500) &&
    missing.every(r => removed.includes(r.id) && !(comparison.minimums[r.id] > 0));
  const addCount = Object.values(choices).filter(v => v === '__add__').length;
  const changedCount = candidate.filter(r => {
    const old = source.find(s => s.id === choices[r.id]);
    return old && (old.manufacturer !== r.manufacturer || old.model !== r.model || old.quantity !== r.quantity || old.location !== r.location);
  }).length;
  const resolve = async () => {
    if (!complete || pending) return;
    setPending(true); setError('');
    try {
      const decisions: ComparisonDecision[] = candidate.map(r => ({ rowId: r.id, sourceRowId: choices[r.id] === '__add__' ? null : choices[r.id] }));
      const next = await resolveReimport(comparison.candidate.id, decisions, missing.map(r => r.id),
        candidate.map(({ id, manufacturer, model, quantity, location }) => ({ id, manufacturer, model, quantity, location })));
      qc.setQueryData(getGetProposalImportQueryKey(next.candidate.id), next.candidate);
      await qc.invalidateQueries({ queryKey: getListProjectProposalImportsQueryKey(next.candidate.projectId) });
      onResolved();
    } catch (e) { setError(errMessage(e)); }
    finally { setPending(false); }
  };
  return (
    <section className="mt-5 list-surface border p-4" data-testid="panel-reimport-diff">
      <h2 className="text-[13px] font-semibold">Compare against prior import</h2>
      <p className="text-[12px] text-muted-foreground mt-1">Choose what each new file row represents. Nothing is matched by model alone. Changes create a new import and, if you generate it, a new rack; the previous rack and version history are never overwritten.</p>
      <p className="text-[12px] mt-2">{addCount} added · {changedCount} changed · {missing.length} removed / unmatched</p>
      <div className="mt-3 space-y-2">
        {candidate.map(r => {
          const prior = source.find(s => s.id === choices[r.id]);
          const min = prior ? comparison.minimums[prior.id] ?? 0 : 0;
          return <div key={r.id} className="rounded-lg border p-2.5 grid sm:grid-cols-[1fr_1fr] gap-2 text-[12px]">
            <div>
              <span className="block text-muted-foreground mb-1">New file row {r.id} · correct extracted values before confirming</span>
              <div className="grid grid-cols-[1fr_1fr_62px] gap-1">
                <input className={inputCls} value={r.manufacturer} maxLength={200} aria-label={`Manufacturer for ${r.id}`} placeholder="Manufacturer" onChange={e => edit(r.id, { manufacturer: e.target.value })} />
                <input className={inputCls} value={r.model} maxLength={200} aria-label={`Model for ${r.id}`} placeholder="Model" onChange={e => edit(r.id, { model: e.target.value })} />
                <input className={inputCls} type="number" min={1} max={500} value={r.quantity} aria-label={`Quantity for ${r.id}`} onChange={e => edit(r.id, { quantity: Number(e.target.value) })} />
              </div>
              <input className={`${inputCls} mt-1`} value={r.location} maxLength={200} aria-label={`Location for ${r.id}`} placeholder="Location" onChange={e => edit(r.id, { location: e.target.value })} />
            </div>
            <div>
              <select aria-label={`Comparison for ${r.model} ${r.id}`} className={inputCls} value={choices[r.id] ?? ''} onChange={e => {
                setChoices(c => ({ ...c, [r.id]: e.target.value }));
                setRemoved(v => v.filter(id => id !== e.target.value));
              }}>
                <option value="">Choose: addition or prior row</option>
                <option value="__add__">Add as a new row</option>
                {source.map(s => <option key={s.id} value={s.id} disabled={selected.has(s.id) && choices[r.id] !== s.id}>{s.quantity}× {s.manufacturer} {s.model} · {s.location || 'No location'} ({s.id})</option>)}
              </select>
              {prior && <p className={r.quantity < min ? 'text-destructive mt-1' : 'text-muted-foreground mt-1'}>
                {r.quantity < min ? `Cannot reduce below ${min} already placed unit(s).` : `${prior.quantity} → ${r.quantity} units; ${min} already placed. ${prior.model === r.model && prior.manufacturer === r.manufacturer ? 'Existing match can be carried.' : 'Changed model requires a new library match.'}`}
              </p>}
            </div>
          </div>;
        })}
      </div>
      <h3 className="text-[12px] font-semibold mt-4">Rows absent from the new file</h3>
      {missing.length === 0 ? <p className="text-[12px] text-muted-foreground mt-1">None.</p> :
        <div className="mt-2 space-y-1">{missing.map(r => {
          const min = comparison.minimums[r.id] ?? 0;
          return <label key={r.id} className="flex items-center gap-2 text-[12px]">
            <input type="checkbox" disabled={min > 0} checked={removed.includes(r.id)} onChange={e => setRemoved(v => e.target.checked ? [...v, r.id] : v.filter(x => x !== r.id))} />
            <span>Remove {r.quantity}× {r.manufacturer} {r.model} · {r.location || 'No location'} {min > 0 && <strong className="text-destructive">— blocked: {min} placed unit(s) in prior rack</strong>}</span>
          </label>;
        })}</div>}
      {error && <p className="text-[12px] text-destructive mt-2" role="alert">{error}</p>}
      <button disabled={!complete || pending || candidate.some(r => {
        const before = source.find(s => s.id === choices[r.id]);
        return before && r.quantity < (comparison.minimums[before.id] ?? 0);
      })} onClick={() => void resolve()} className="mt-4 h-9 px-4 rounded-[8px] btn-primary text-[12px] disabled:opacity-45" data-testid="button-confirm-comparison">
        {pending && <Loader2 className="inline h-3 w-3 animate-spin mr-1" />} Confirm additions, changes and removals
      </button>
    </section>
  );
}