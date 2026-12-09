import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, PackagePlus } from 'lucide-react';
import {
  getGetProjectQueryKey, getGetProposalImportQueryKey, getGetSavedRackQueryKey, getListProjectProposalImportsQueryKey,
  useGetSavedRack, usePlaceProposalTrayItem, type Device, type UnplacedRow,
} from '@/pages/rackbuilder/api';
import { useToast } from '@/hooks/use-toast';
import { errMessage, fromApiDoc, httpStatus } from '@/pages/rackbuilder/lib/projects/adapters';
import { getModel, isPlaceable, registerDbDevices } from '@/pages/rackbuilder/lib/rack/library';
import { findNearestFit } from '@/pages/rackbuilder/lib/rack/placement';
import { DevicePicker } from './device-picker';

/**
 * Persistent unplaced tray of a committed import. Each placement goes through the atomic place endpoint,
 * which saves a new rack version and decrements the tray on the server, so nothing is placed twice.
 */
export function UnplacedTray({ importId, projectId, rackId, rows, devices }: { importId: string; projectId: string; rackId: string; rows: UnplacedRow[]; devices: Device[] }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const rackQ = useGetSavedRack(rackId);
  const place = usePlaceProposalTrayItem();
  const [choice, setChoice] = useState<Record<string, string | null>>({});
  const [uPick, setUPick] = useState<Record<string, number>>({});
  const [busyRow, setBusyRow] = useState<string | null>(null);

  useMemo(() => registerDbDevices(devices), [devices]);
  const doc = useMemo(() => (rackQ.data ? fromApiDoc(rackQ.data.current.doc) : null), [rackQ.data]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: getGetSavedRackQueryKey(rackId) });
    qc.invalidateQueries({ queryKey: getGetProjectQueryKey(projectId) });
    qc.invalidateQueries({ queryKey: getListProjectProposalImportsQueryKey(projectId) });
  };

  const doPlace = (r: UnplacedRow, deviceId: string, uBottom: number) => {
    const rack = rackQ.data;
    if (!rack || busyRow) return;
    setBusyRow(r.id);
    place.mutate({ id: importId, data: { rowId: r.id, deviceId, quantity: 1, uBottom, expectedVersion: rack.currentVersion } }, {
      onSuccess: (next) => {
        qc.setQueryData(getGetProposalImportQueryKey(importId), next);
        refresh();
        setUPick((p) => { const n = { ...p }; delete n[r.id]; return n; });
        toast({ title: 'Placed in rack', description: `${r.manufacturer} ${r.model} at U${uBottom}. Saved as a new rack version.` });
      },
      onError: (e) => {
        refresh();
        qc.invalidateQueries({ queryKey: getGetProposalImportQueryKey(importId) });
        toast({ title: httpStatus(e) === 409 ? 'Rack or tray changed' : 'Not placed', description: httpStatus(e) === 409 ? 'Latest rack and tray reloaded. Check the slot and try again.' : errMessage(e), variant: 'destructive' });
      },
      onSettled: () => setBusyRow(null),
    });
  };

  return (
    <section className="list-surface border overflow-hidden" data-testid="tray-unplaced">
      <div className="px-4 py-3 border-b flex items-center justify-between gap-2">
        <div>
          <h3 className="text-[13px] font-semibold">Unplaced items</h3>
          <p className="text-[11.5px] text-muted-foreground">Kept with this import. Match a library record with known RU, pick a slot, and place one unit at a time.</p>
        </div>
        <span className="font-mono tnum text-[12px] text-muted-foreground" data-testid="text-unplaced-count">{rows.reduce((a, r) => a + r.quantity, 0)} left</span>
      </div>
      {!rows.length ? (
        <p className="px-4 py-6 text-[12.5px] text-[hsl(var(--ok))] inline-flex items-center gap-1.5"><CheckCircle2 className="h-4 w-4" /> Everything from this proposal is in the rack.</p>
      ) : (
        <ul className="divide-y">
          {rows.map((r) => {
            const sel = choice[r.id] ?? r.deviceId;
            const m = sel ? getModel(sel) : undefined;
            const ready = !!m && isPlaceable(m);
            const suggested = ready && doc && m ? findNearestFit(doc, m, doc.rack.heightU) : null;
            const u = uPick[r.id] ?? suggested;
            const maxU = doc ? doc.rack.heightU - Math.max(1, m?.ru ?? 1) + 1 : 1;
            const hint = !sel ? 'Choose a library match' : !ready ? 'RU unknown in the library; an admin must set it' : !rackQ.data ? 'Loading rack' : suggested == null ? `No free ${m?.ru}U space in this rack` : null;
            return (
              <li key={r.id} className="px-4 py-3 grid md:grid-cols-[minmax(0,1.2fr)_minmax(0,1.3fr)_76px_auto] gap-3 items-center" data-testid={`row-unplaced-${r.id}`}>
                <div className="min-w-0">
                  <div className="text-[13px] font-medium truncate">{r.quantity} x {r.manufacturer} {r.model}</div>
                  <div className="text-[11.5px] text-muted-foreground truncate">{r.location || 'No location'}</div>
                  <div className="text-[11.5px] text-[hsl(32_80%_34%)] dark:text-[hsl(38_90%_62%)]" data-testid={`text-unplaced-reason-${r.id}`}>{r.reason}</div>
                </div>
                <DevicePicker devices={devices} value={sel} onChange={(v) => { setChoice((c) => ({ ...c, [r.id]: v })); setUPick((p) => { const n = { ...p }; delete n[r.id]; return n; }); }} testId={`select-unplaced-device-${r.id}`} />
                <label className="text-[10.5px] text-muted-foreground">
                  U bottom
                  <input type="number" min={1} max={maxU} disabled={!ready || !doc} value={u ?? ''} onChange={(e) => setUPick((p) => ({ ...p, [r.id]: Math.max(1, Math.min(maxU, Math.round(Number(e.target.value) || 1))) }))} className="mt-0.5 w-full h-8 rounded-[8px] border border-input bg-card px-2 text-[12.5px] font-mono tnum text-foreground" data-testid={`input-unplaced-u-${r.id}`} />
                </label>
                <button onClick={() => sel && u != null && doPlace(r, sel, u)} disabled={!!hint || u == null || !!busyRow} title={hint ?? undefined} className="h-8 px-2.5 rounded-[8px] btn-primary text-[12.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-40 whitespace-nowrap" data-testid={`button-add-unplaced-${r.id}`}>
                  <PackagePlus className="h-3.5 w-3.5" /> {busyRow === r.id ? 'Placing' : 'Place 1'}
                </button>
                {hint && <p className="md:col-span-4 -mt-1 text-[11px] text-muted-foreground">{hint}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
