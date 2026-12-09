import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, CheckCircle2, Link2, Loader2, Plus, SquarePen, Trash2, Wand2 } from 'lucide-react';
import {
  getGetProjectQueryKey, getGetProposalImportQueryKey, getListProjectProposalImportsQueryKey, useCommitProposalRack,
  getGetSavedRackQueryKey, useGetProject, useGetProposalImport, useGetSavedRack, useListDevices, usePlanProposalRack, type ProposalImport, type ProposalRow,
} from '@/pages/rackbuilder/api';
import { ErrorBox, Field, SkeletonRows, Tag, inputCls } from '@/pages/rackbuilder/components/projects/bits';
import { DevicePicker } from '@/pages/rackbuilder/components/proposal/device-picker';
import { RackPreview } from '@/pages/rackbuilder/components/proposal/rack-preview';
import { UnplacedTray } from '@/pages/rackbuilder/components/proposal/unplaced-tray';
import { ReimportDiff } from '@/pages/rackbuilder/components/proposal/reimport-diff';
import { getComparison, reopenReimport } from '@/pages/rackbuilder/lib/proposal-import-api';
import { useToast } from '@/hooks/use-toast';
import { errMessage, httpStatus } from '@/pages/rackbuilder/lib/projects/adapters';
import { newId } from '@/pages/rackbuilder/lib/rack/actions';
import { registerDbDevices } from '@/pages/rackbuilder/lib/rack/library';
import { cn } from '@/lib/utils';

const clampInt = (v: string, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(Number(v) || lo)));

export default function ProposalReviewPage() {
  const { id = '' } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useGetProposalImport(id);
  const imp = q.data;
  const comparisonQ = useQuery({ queryKey: ['proposal-comparison', id], queryFn: () => getComparison(id), enabled: !!imp });
  const comparing = comparisonQ.data?.status === 'pending';
  const compareLocked = comparing || comparisonQ.isLoading || comparisonQ.isError;
  const structuralLocked = compareLocked || !!comparisonQ.data;
  const [reopening, setReopening] = useState(false);
  const reopen = async () => {
    setReopening(true);
    try {
      const next = await reopenReimport(id);
      qc.setQueryData(getGetProposalImportQueryKey(id), next.candidate);
      qc.setQueryData(['proposal-comparison', id], next);
      initFor.current = null; setConfirmed(false); setPlannedKey(null);
      toast({ title: 'Comparison reopened', description: 'Correct file rows and explicitly review the changes again.' });
    } catch (e) { toast({ title: 'Could not reopen comparison', description: errMessage(e), variant: 'destructive' }); }
    finally { setReopening(false); }
  };
  const projectQ = useGetProject(imp?.projectId ?? '', { query: { enabled: !!imp?.projectId, queryKey: getGetProjectQueryKey(imp?.projectId ?? '') } });
  const devicesQ = useListDevices();
  const devices = useMemo(() => devicesQ.data ?? [], [devicesQ.data]);
  useMemo(() => registerDbDevices(devices), [devices]);
  const savedQ = useGetSavedRack(imp?.rackId ?? '', { query: { enabled: !!imp?.rackId, queryKey: getGetSavedRackQueryKey(imp?.rackId ?? '') } });
  const plan = usePlanProposalRack();
  const commit = useCommitProposalRack();

  const [rows, setRows] = useState<ProposalRow[]>([]);
  const [name, setName] = useState('Main rack');
  const [heightU, setHeightU] = useState(24);
  const [depthIn, setDepthIn] = useState(24);
  const [confirmed, setConfirmed] = useState(false);
  const [plannedKey, setPlannedKey] = useState<string | null>(null);
  const initFor = useRef<string | null>(null);

  useEffect(() => {
    if (imp && initFor.current !== imp.id) {
      initFor.current = imp.id;
      setRows(imp.rows.map((r) => ({ ...r })));
      if (imp.doc) {
        setName(imp.doc.rack.name); setHeightU(imp.doc.rack.heightU); setDepthIn(imp.doc.rack.depthIn);
        setPlannedKey(JSON.stringify({ rows: imp.rows, name: imp.doc.rack.name, heightU: imp.doc.rack.heightU, depthIn: imp.doc.rack.depthIn }));
      }
    }
  }, [imp]);

  const key = JSON.stringify({ rows, name: name.trim(), heightU, depthIn });
  const stale = !!imp?.doc && plannedKey !== key;
  const committed = !!imp?.rackId;
  const matched = rows.filter((r) => r.deviceId).length;
  const rowErrs = rows.some((r) => !r.model.trim() || r.quantity < 1);

  if (q.isLoading) return <div className="max-w-6xl"><SkeletonRows n={5} /></div>;
  if (q.isError || !imp) return <div className="max-w-3xl"><ErrorBox message={httpStatus(q.error) === 404 ? 'This import does not exist or you do not have access.' : `Import could not load: ${errMessage(q.error)}`} onRetry={() => q.refetch()} /></div>;

  const patch = (rid: string, p: Partial<ProposalRow>) => { setRows((rs) => rs.map((r) => (r.id === rid ? { ...r, ...p } : r))); setConfirmed(false); };
  const store = (next: ProposalImport) => {
    qc.setQueryData(getGetProposalImportQueryKey(next.id), next);
    qc.invalidateQueries({ queryKey: getListProjectProposalImportsQueryKey(next.projectId) });
  };

  const runPlan = () => {
    if (!confirmed || rowErrs || !name.trim()) return;
    plan.mutate({ id: imp.id, data: { name: name.trim().slice(0, 100), heightU, depthIn, rows } }, {
      onSuccess: (next) => { store(next); setPlannedKey(key); },
      onError: (e) => toast({ title: 'Layout not generated', description: errMessage(e), variant: 'destructive' }),
    });
  };
  const runCommit = () => {
    commit.mutate({ id: imp.id, data: { planRevision: imp.planRevision } }, {
      onSuccess: (next) => {
        store(next);
        qc.invalidateQueries({ queryKey: getGetProjectQueryKey(next.projectId) });
        toast({ title: 'New rack saved', description: 'Existing racks were not changed.' });
      },
      onError: (e) => {
        if (httpStatus(e) === 409) { q.refetch(); toast({ title: 'Plan changed', description: 'Reloaded the latest plan. Review and confirm again.', variant: 'destructive' }); }
        else toast({ title: 'Rack not saved', description: errMessage(e), variant: 'destructive' });
      },
    });
  };

  const project = projectQ.data;
  return (
    <div className="max-w-[1300px] fade-up">
      <Link href={`/projects/${imp.projectId}`} className="text-[12.5px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1" data-testid="link-back-project"><ArrowLeft className="h-3.5 w-3.5" /> {project?.name ?? 'Project'}</Link>
      <div className="mt-2 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="page-eyebrow">Proposal import</p>
          <h1 className="page-title mt-1">{committed ? 'Rack created from proposal' : 'Review rows, then generate'}</h1>
          <p className="page-sub mt-1">{rows.length} rows · {matched} matched to the library · matching is exact only, so check the rest.</p>
        </div>
        <div className="flex flex-wrap gap-2">
        <Link href={`/import?project=${imp.projectId}&compare=${imp.id}`} className="h-9 px-3.5 rounded-[8px] btn-plain text-[13px] font-medium inline-flex items-center gap-1.5">Compare a new file</Link>
        {committed && imp.rackId && (
          <Link href={`/projects/${imp.projectId}/racks/${imp.rackId}`} className="h-9 px-3.5 rounded-[8px] btn-primary text-[13px] font-medium inline-flex items-center gap-1.5" data-testid="link-open-created-rack"><SquarePen className="h-4 w-4" /> Open rack in editor</Link>
        )}
        </div>
      </div>

      {imp.warnings.length > 0 && (
        <div className="mt-4 rounded-[10px] border border-[hsl(var(--warn)/.5)] bg-[hsl(var(--warn)/.08)] p-3 text-[12.5px]" data-testid="panel-warnings">
          <p className="font-medium inline-flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5 text-[hsl(var(--warn))]" /> Reader notes</p>
          <ul className="mt-1 list-disc pl-5 text-muted-foreground">{imp.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        </div>
      )}

      {comparisonQ.isError && <p className="mt-4 text-[12px] text-destructive">Comparison status did not load. <button className="underline" onClick={() => comparisonQ.refetch()}>Retry</button></p>}
      {comparisonQ.data?.status === 'resolved' && !committed && <div className="mt-4 text-[12px] text-muted-foreground">
        Compared file values are locked after confirmation. To correct them, <button disabled={reopening} className="text-primary underline disabled:opacity-50" onClick={() => void reopen()}>re-review additions, changes and removals</button>; your current draft layout will be cleared.
      </div>}
      {comparisonQ.data && comparing && <ReimportDiff comparison={comparisonQ.data} onResolved={() => {
        initFor.current = null; setConfirmed(false); setPlannedKey(null);
        void comparisonQ.refetch(); void q.refetch();
      }} />}
      <div className="mt-5 grid xl:grid-cols-[minmax(0,1fr)_480px] gap-5 items-start">
        <div className="space-y-4 min-w-0">
          <section className="list-surface border overflow-hidden">
            <div className="px-4 py-2.5 border-b flex items-center justify-between">
              <h2 className="text-[13px] font-semibold">Extracted rows</h2>
              {!committed && !structuralLocked && <button onClick={() => { setRows((rs) => [...rs, { id: `manual-${newId()}`, manufacturer: '', model: '', quantity: 1, location: '', deviceId: null, matchReason: 'Added manually' }]); setConfirmed(false); }} className="h-7 px-2 rounded-md btn-plain text-[12px] inline-flex items-center gap-1" data-testid="button-add-row"><Plus className="h-3.5 w-3.5" /> Row</button>}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[12.5px] min-w-[860px]">
                <thead className="bg-muted/60 text-[10.5px] uppercase tracking-[0.1em] text-muted-foreground">
                  <tr><th className="text-left px-3 py-2 font-semibold">Manufacturer</th><th className="text-left px-2 py-2 font-semibold">Model</th><th className="text-right px-2 py-2 font-semibold w-16">Qty</th><th className="text-left px-2 py-2 font-semibold">Location</th><th className="text-left px-2 py-2 font-semibold w-[240px]">Library match</th><th className="w-9" /></tr>
                </thead>
                <tbody className="divide-y">
                  {rows.map((r) => (
                    <tr key={r.id} className={cn(!r.deviceId && 'bg-[hsl(var(--warn)/.05)]')} data-testid={`row-proposal-${r.id}`}>
                       <td className="px-3 py-1.5"><input disabled={committed || structuralLocked} className={inputCls} maxLength={200} value={r.manufacturer} onChange={(e) => patch(r.id, { manufacturer: e.target.value })} aria-label="Manufacturer" data-testid={`input-row-mfr-${r.id}`} /></td>
                       <td className="px-2 py-1.5"><input disabled={committed || structuralLocked} className={cn(inputCls, !r.model.trim() && 'border-destructive')} maxLength={200} value={r.model} onChange={(e) => patch(r.id, { model: e.target.value })} aria-label="Model" data-testid={`input-row-model-${r.id}`} /></td>
                       <td className="px-2 py-1.5"><input disabled={committed || structuralLocked} type="number" min={1} max={500} className={cn(inputCls, 'text-right font-mono tnum')} value={r.quantity} onChange={(e) => patch(r.id, { quantity: clampInt(e.target.value, 1, 500) })} aria-label="Quantity" data-testid={`input-row-qty-${r.id}`} /></td>
                       <td className="px-2 py-1.5"><input disabled={committed || structuralLocked} className={inputCls} maxLength={200} value={r.location} onChange={(e) => patch(r.id, { location: e.target.value })} aria-label="Location" data-testid={`input-row-location-${r.id}`} /></td>
                      <td className="px-2 py-1.5">
                         <DevicePicker devices={devices} value={r.deviceId} disabled={committed || compareLocked} onChange={(v) => patch(r.id, { deviceId: v, matchReason: v ? 'Selected by you' : 'No match' })} testId={`select-row-device-${r.id}`} />
                        <div className={cn('mt-0.5 text-[10.5px] truncate', r.deviceId ? 'text-muted-foreground' : 'text-[hsl(32_80%_34%)] dark:text-[hsl(38_90%_62%)]')} title={r.matchReason}>{r.matchReason}</div>
                      </td>
                       <td className="pr-2">{!committed && !structuralLocked && <button onClick={() => { setRows((rs) => rs.filter((x) => x.id !== r.id)); setConfirmed(false); }} aria-label="Remove row" className="h-8 w-8 inline-flex items-center justify-center rounded hover:bg-destructive/10 hover:text-destructive" data-testid={`button-remove-row-${r.id}`}><Trash2 className="h-3.5 w-3.5" /></button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!rows.length && <p className="px-4 py-8 text-center text-[13px] text-muted-foreground">No rows left. Add one, or start a new import.</p>}
          </section>

          {committed && imp.rackId && <UnplacedTray importId={imp.id} projectId={imp.projectId} rackId={imp.rackId} rows={imp.unplaced} devices={devices} />}
        </div>

        <aside className="space-y-4 xl:sticky xl:top-4">
           {!committed && !comparing && !comparisonQ.isLoading && !comparisonQ.isError && (
            <section className="list-surface border p-4">
              <h2 className="text-[13px] font-semibold">New rack</h2>
              <p className="text-[11.5px] text-muted-foreground">Saved as an additional rack in {project?.name ?? 'the project'}. Nothing existing is overwritten.</p>
              <div className="mt-3 grid grid-cols-[1fr_80px_80px] gap-2">
                <Field label="Name"><input className={inputCls} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} data-testid="input-rack-name" /></Field>
                <Field label="Height U"><input type="number" min={1} max={60} className={cn(inputCls, 'font-mono tnum')} value={heightU} onChange={(e) => setHeightU(clampInt(e.target.value, 1, 60))} data-testid="input-rack-height" /></Field>
                <Field label="Depth in"><input type="number" min={1} max={60} className={cn(inputCls, 'font-mono tnum')} value={depthIn} onChange={(e) => setDepthIn(clampInt(e.target.value, 1, 60))} data-testid="input-rack-depth" /></Field>
              </div>
              <label className="mt-3 flex items-start gap-2 text-[12.5px]">
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[hsl(var(--primary))]" data-testid="checkbox-confirm-rows" />
                <span>I checked quantities, locations and matches. Unmatched rows or unknown RU stay unplaced.</span>
              </label>
              <button onClick={runPlan} disabled={!confirmed || rowErrs || !name.trim() || !rows.length || plan.isPending} className="mt-3 w-full h-9 rounded-[8px] btn-primary text-[13px] font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-45" data-testid="button-generate-layout">
                {plan.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />} {imp.doc ? 'Regenerate layout' : 'Generate layout'}
              </button>
              {rowErrs && <p className="mt-1.5 text-[11.5px] text-destructive">Every row needs a model and a quantity of 1 or more.</p>}
            </section>
          )}

          <section className="list-surface border p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[13px] font-semibold">Layout preview</h2>
              {(imp.doc || committed) && <Tag tone={committed ? 'ok' : stale ? 'warn' : 'primary'}>{committed ? `Saved${savedQ.data ? ` v${savedQ.data.currentVersion}` : ''}` : stale ? 'Out of date' : `Plan ${imp.planRevision}`}</Tag>}
            </div>
            {plan.isPending ? (
              <div className="mt-3 space-y-1">{Array.from({ length: 8 }, (_, i) => <div key={i} className="h-5 rounded skeleton-shimmer" />)}</div>
            ) : committed ? (
              savedQ.data ? (
                <>
                  <div className="mt-3 flex justify-center canvas-grid rounded-lg p-3"><RackPreview doc={savedQ.data.current.doc} snapshots={savedQ.data.current.deviceSnapshots} uPx={Math.max(12, Math.min(22, Math.floor(620 / savedQ.data.current.doc.rack.heightU)))} /></div>
                  <p className="mt-2 text-[11.5px] text-muted-foreground" data-testid="text-preview-version">Current saved rack, v{savedQ.data.currentVersion}. Includes items placed from the tray and later edits.</p>
                </>
              ) : savedQ.isError ? (
                <p className="mt-3 text-[12px] text-destructive">Saved rack did not load. <button className="underline" onClick={() => savedQ.refetch()} data-testid="button-retry-saved-rack">Retry</button></p>
              ) : (
                <div className="mt-3 space-y-1">{Array.from({ length: 8 }, (_, i) => <div key={i} className="h-5 rounded skeleton-shimmer" />)}</div>
              )
            ) : imp.doc ? (
              <div className="mt-3 flex justify-center canvas-grid rounded-lg p-3"><RackPreview doc={imp.doc} uPx={Math.max(12, Math.min(22, Math.floor(620 / imp.doc.rack.heightU)))} /></div>
            ) : (
              <div className="mt-3 empty-state px-4 py-8 text-center text-[12.5px] text-muted-foreground">Confirm the rows and generate to see where each device lands.</div>
            )}
            {stale && !committed && <p className="mt-2 text-[11.5px] text-[hsl(32_80%_34%)] dark:text-[hsl(38_90%_62%)]">Rows or rack settings changed since this preview. Regenerate before saving.</p>}
            {!committed && imp.doc && imp.unplaced.length > 0 && (
              <div className="mt-3" data-testid="list-preview-unplaced">
                <p className="text-[12px] font-medium">{imp.unplaced.length} not placed</p>
                <ul className="mt-1 space-y-1 text-[11.5px] max-h-48 overflow-auto">
                  {imp.unplaced.map((u) => <li key={u.id} className="flex gap-2"><span className="font-mono tnum text-muted-foreground">{u.quantity}x</span><span className="min-w-0"><span className="font-medium">{u.manufacturer} {u.model}</span> <span className="text-muted-foreground">· {u.reason}</span></span></li>)}
                </ul>
                <p className="mt-1 text-[11px] text-muted-foreground">These stay in a list on this import after saving, so you can add them later.</p>
              </div>
            )}
            {!committed && imp.doc && (
              <button onClick={runCommit} disabled={stale || commit.isPending} className="mt-4 w-full h-9 rounded-[8px] btn-primary text-[13px] font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-45" data-testid="button-commit-rack">
                {commit.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} Save as new rack
              </button>
            )}
            {committed && imp.rackId && <p className="mt-3 text-[12px] text-muted-foreground inline-flex items-center gap-1"><Link2 className="h-3.5 w-3.5" /> Now a normal project rack with its own version history.</p>}
          </section>
        </aside>
      </div>
    </div>
  );
}
