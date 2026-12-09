import { useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { Minus, Plus, RotateCcw, Sparkles, Trash2 } from 'lucide-react';
import { useListDevices, type SavedRack } from '@/pages/rackbuilder/api';
import { RackPreview } from '@/pages/rackbuilder/components/proposal/rack-preview';
import { PreviewReview } from '@/pages/rackbuilder/components/standards/preview-review';
import { ProjectSelect, RackPicker, fieldCls, useActiveProjects } from '@/pages/rackbuilder/components/standards/rack-picker';
import { useToast } from '@/hooks/use-toast';
import { errMessage, httpStatus } from '@/pages/rackbuilder/lib/projects/adapters';
import { useAcceptPlan, useAiPreview, type LayoutPreview } from '@/pages/rackbuilder/lib/standards-api';

const btn = 'h-9 px-3 rounded-[8px] text-[13px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50';

export default function ArrangePage() {
  const { projects, isLoading, isError, error, refetch } = useActiveProjects();
  const devicesQ = useListDevices();
  const devices = useMemo(() => (devicesQ.data ?? []).filter((d) => !d.archived && d.ru != null), [devicesQ.data]);
  const ai = useAiPreview();
  const accept = useAcceptPlan();
  const { toast } = useToast();
  const [, setLocation] = useLocation();

  const [pid, setPid] = useState('');
  const [rack, setRack] = useState<SavedRack | null>(null);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [pick, setPick] = useState('');
  const [instructions, setInstructions] = useState('');
  const [preview, setPreview] = useState<LayoutPreview | null>(null);
  const [basedOn, setBasedOn] = useState<number | null>(null);
  const [targetPid, setTargetPid] = useState('');

  // Any input change bumps the generation; in-flight previews from older inputs are discarded.
  const gen = useRef(0);
  const reset = () => { gen.current += 1; setPreview(null); setBasedOn(null); };
  const quantities = Object.entries(qty).filter(([, n]) => n > 0).map(([deviceId, quantity]) => ({ deviceId, quantity }));
  const run = () => { if (!rack) return; const g = ++gen.current; ai.mutate({ doc: rack.current.doc, quantities, instructions: instructions.trim() || undefined, rackId: rack.id, expectedVersion: rack.currentVersion }, {
    onSuccess: (p) => { if (g !== gen.current) return; setPreview(p); setBasedOn(rack.currentVersion); setTargetPid(pid); },
    onError: (e) => { if (g === gen.current) toast({ title: 'Preview failed', description: errMessage(e), variant: 'destructive' }); },
  }); };
  const onAcceptError = (e: unknown) => {
    if (httpStatus(e) === 409) { reset(); refetch(); toast({ title: 'This preview is stale', description: 'The rack or standards changed. Pick the rack again and re-preview.', variant: 'destructive' }); }
    else toast({ title: 'Not accepted', description: errMessage(e), variant: 'destructive' });
  };
  const trayNote = preview?.unplaced.length ? 'Unplaced items are saved in the rack tray.' : undefined;
  const asNew = () => preview && targetPid && accept.mutate({ planId: preview.planId, data: { projectId: targetPid, expectedVersion: 0, unverifiedDraft: !preview.valid } }, {
    onSuccess: (r) => { toast({ title: 'New rack created', description: trayNote }); setLocation(`/projects/${targetPid}/racks/${r.rackId}`); },
    onError: onAcceptError,
  });
  const asVersion = () => preview && rack && basedOn != null && accept.mutate({ planId: preview.planId, data: { projectId: pid, rackId: rack.id, expectedVersion: basedOn, unverifiedDraft: !preview.valid } }, {
    onSuccess: (r) => { toast({ title: `Saved as version ${r.version}`, description: trayNote ?? 'Earlier versions stay in history.' }); setLocation(`/projects/${pid}/racks/${r.rackId}`); },
    onError: onAcceptError,
  });

  return (
    <div>
      <p className="page-eyebrow">Arrange</p>
      <h1 className="page-title mt-1">Propose a layout, then decide</h1>
      <p className="mt-1 text-sm text-muted-foreground max-w-2xl">The assistant arranges a saved rack against team standards. Every placement is validated by the server using catalog dimensions only. Nothing changes until you accept, and manual editing stays available afterwards.</p>

      {isError ? (
        <div className="mt-6 list-surface border p-5" role="alert"><p className="font-medium">Projects did not load.</p><p className="text-sm text-muted-foreground">{errMessage(error)}</p>
          <button onClick={() => refetch()} className={`${btn} btn-plain mt-3`} data-testid="button-retry-projects"><RotateCcw className="h-4 w-4" /> Retry</button></div>
      ) : (
        <div className="mt-6 grid lg:grid-cols-[380px_1fr] gap-6 items-start">
          <section className="list-surface border p-4 space-y-4">
            <div className="space-y-1.5"><p className="text-[12px] font-semibold">1. Saved rack</p>
              {isLoading ? <div className="h-9 rounded bg-muted skeleton-shimmer" /> : <RackPicker projects={projects} projectId={pid} rackId={rack?.id ?? ''} onProject={(v) => { setPid(v); reset(); }} onRack={(r) => { setRack(r); reset(); }} />}
              {!isLoading && projects.length === 0 && <p className="text-[12px] text-muted-foreground">No projects yet. <Link href="/projects" className="text-primary font-medium" data-testid="link-projects">Create one</Link> first.</p>}
            </div>
            <div className="space-y-1.5"><p className="text-[12px] font-semibold">2. Equipment to add (optional)</p>
              <div className="flex gap-2">
                <select value={pick} onChange={(e) => setPick(e.target.value)} className={fieldCls} data-testid="select-add-device">
                  <option value="">{devicesQ.isLoading ? 'Loading library' : 'Choose a device'}</option>
                  {devices.map((d) => <option key={d.id} value={d.id}>{d.manufacturer} {d.model} ({d.ru}U)</option>)}
                </select>
                <button disabled={!pick} onClick={() => { setQty((q) => ({ ...q, [pick]: (q[pick] ?? 0) + 1 })); setPick(''); reset(); }} className={`${btn} btn-plain`} data-testid="button-add-quantity"><Plus className="h-4 w-4" /></button>
              </div>
              <ul className="space-y-1">
                {quantities.map(({ deviceId, quantity }) => {
                  const d = devices.find((x) => x.id === deviceId);
                  const set = (n: number) => { setQty((q) => ({ ...q, [deviceId]: Math.max(0, n) })); reset(); };
                  return (
                    <li key={deviceId} className="flex items-center gap-2 text-[12.5px]" data-testid={`row-quantity-${deviceId}`}>
                      <span className="flex-1 truncate">{d ? `${d.manufacturer} ${d.model}` : deviceId}</span>
                      <button onClick={() => set(quantity - 1)} className="h-7 w-7 rounded hover:bg-muted inline-flex items-center justify-center" aria-label="Fewer" data-testid={`button-dec-${deviceId}`}><Minus className="h-3 w-3" /></button>
                      <span className="font-mono tnum w-6 text-center" data-testid={`text-qty-${deviceId}`}>{quantity}</span>
                      <button onClick={() => set(quantity + 1)} className="h-7 w-7 rounded hover:bg-muted inline-flex items-center justify-center" aria-label="More" data-testid={`button-inc-${deviceId}`}><Plus className="h-3 w-3" /></button>
                      <button onClick={() => set(0)} className="h-7 w-7 rounded hover:bg-destructive/10 hover:text-destructive inline-flex items-center justify-center" aria-label="Remove" data-testid={`button-remove-${deviceId}`}><Trash2 className="h-3 w-3" /></button>
                    </li>
                  );
                })}
              </ul>
            </div>
            <label className="block space-y-1.5"><span className="text-[12px] font-semibold">3. Instructions (optional)</span>
              <textarea value={instructions} onChange={(e) => { setInstructions(e.target.value); reset(); }} rows={3} placeholder="Keep the amplifiers together near the bottom" className={`${fieldCls} h-auto py-2`} data-testid="input-instructions" />
            </label>
            <button onClick={run} disabled={!rack || ai.isPending} className={`${btn} btn-primary w-full justify-center`} data-testid="button-run-preview"><Sparkles className="h-4 w-4" /> {ai.isPending ? 'Arranging' : preview ? 'Re-preview' : 'Preview arrangement'}</button>
          </section>

          <section className="list-surface border p-4 min-h-[320px]">
            {ai.isPending ? (
              <div className="grid md:grid-cols-2 gap-4"><div className="h-80 rounded-lg bg-muted skeleton-shimmer" /><div className="h-80 rounded-lg bg-muted skeleton-shimmer" /></div>
            ) : preview && rack ? (
              <>
                <PreviewReview preview={preview} before={rack.current.doc} beforeSnapshots={rack.current.deviceSnapshots} devices={devicesQ.data} />
                <div className="mt-5 pt-4 border-t grid md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <p className="text-[12.5px] font-semibold">Save as a new version of {rack.current.doc.rack.name}</p>
                    <p className="text-[12px] text-muted-foreground">Based on v{basedOn}. Fails safely if someone saved since.</p>
                    <button onClick={asVersion} disabled={accept.isPending} className={`${btn} btn-primary`} data-testid="button-apply-version">{accept.isPending ? 'Saving' : `Save as v${(basedOn ?? 0) + 1}`}</button>
                  </div>
                  <div className="space-y-2">
                    <p className="text-[12.5px] font-semibold">Or create a new rack</p>
                    <ProjectSelect projects={projects} value={targetPid} onChange={setTargetPid} testId="select-target-project" />
                    <button onClick={asNew} disabled={!targetPid || accept.isPending} className={`${btn} btn-plain`} data-testid="button-apply-new-rack">{accept.isPending ? 'Creating' : 'Create new rack'}</button>
                  </div>
                </div>
              </>
            ) : rack ? (
              <div className="flex flex-col items-center gap-3"><p className="text-[12.5px] text-muted-foreground">Current v{rack.currentVersion}. Run a preview to compare.</p><RackPreview doc={rack.current.doc} snapshots={rack.current.deviceSnapshots} uPx={16} /></div>
            ) : (
              <div className="h-full min-h-[280px] empty-state flex flex-col items-center justify-center text-center px-6">
                <Sparkles className="h-5 w-5 mb-3" /><p className="font-medium">Choose a saved rack to begin.</p>
                <p className="text-sm text-muted-foreground mt-1">The proposal appears here beside the current layout.</p>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
