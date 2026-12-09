import { useMemo, useRef, useState, type DragEvent } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ChevronRight, Cloud, FileSpreadsheet, FileText, FileUp, FolderPlus, Loader2, TableProperties } from 'lucide-react';
import {
  getListProjectProposalImportsQueryKey, getListProjectsQueryKey, useCreateProject, useCreateProposalImport, useListProjects,
  type Asset, type ProposalImportInputMapping,
} from '@/pages/rackbuilder/api';
import { Field, inputCls } from '@/pages/rackbuilder/components/projects/bits';
import { useToast } from '@/hooks/use-toast';
import { errMessage } from '@/pages/rackbuilder/lib/projects/adapters';
import { PROPOSAL_TYPES, checkFile, csvHeaders, extOf, uploadAsset } from '@/pages/rackbuilder/lib/upload';
import { cn } from '@/lib/utils';
import { useMe } from '@/pages/rackbuilder/lib/auth';
import { deleteMappingPreset, listMappingPresets, saveMappingPreset, startReimport } from '@/pages/rackbuilder/lib/proposal-import-api';

type Stage = 'idle' | 'requesting' | 'uploading' | 'finishing' | 'reading';
const STAGE_LABEL: Record<Stage, string> = { idle: '', requesting: 'Preparing upload', uploading: 'Uploading to storage', finishing: 'Verifying file', reading: 'Reading equipment rows' };
const MAP_FIELDS: { key: keyof ProposalImportInputMapping; label: string; req?: boolean }[] = [
  { key: 'manufacturer', label: 'Manufacturer' }, { key: 'model', label: 'Model', req: true },
  { key: 'quantity', label: 'Quantity' }, { key: 'location', label: 'Location / room' },
];
const emptyProject = { name: '', clientName: '', jobAddress: '', dtoolsProjectNumber: '', notes: '' };

export default function ProposalImportPage() {
  const search = useSearch();
  const preset = new URLSearchParams(search).get('project') ?? '';
  const compareId = new URLSearchParams(search).get('compare') ?? '';
  const [, setLocation] = useLocation();
  const qc = useQueryClient();
  const { toast } = useToast();
  const me = useMe();
  const projects = useListProjects();
  const createProject = useCreateProject();
  const createImport = useCreateProposalImport();
  const presets = useQuery({ queryKey: ['proposal-mapping-presets', me.id], queryFn: listMappingPresets });
  const [selectedPreset, setSelectedPreset] = useState('');
  const [presetName, setPresetName] = useState('');
  const [savingPreset, setSavingPreset] = useState(false);

  const [mode, setMode] = useState<'existing' | 'new'>(preset ? 'existing' : 'existing');
  const [projectId, setProjectId] = useState(preset);
  const [np, setNp] = useState(emptyProject);
  const [touched, setTouched] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const [stage, setStage] = useState<Stage>('idle');
  const [asset, setAsset] = useState<Asset | null>(null);
  const [resolvedProject, setResolvedProject] = useState<string | null>(null);
  const [mapOpen, setMapOpen] = useState(false);
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<ProposalImportInputMapping>({});
  const [warn, setWarn] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestInFlight = useRef(false);

  const active = useMemo(() => (projects.data ?? []).filter((p) => !p.archived), [projects.data]);
  const ext = file ? extOf(file.name) : '';
  const tabular = ext === 'csv' || ext === 'xlsx';
  const busy = stage !== 'idle';
  const npMissing = { name: !np.name.trim(), clientName: !np.clientName.trim(), jobAddress: !np.jobAddress.trim() };
  const projectReady = mode === 'existing' ? !!projectId : !(npMissing.name || npMissing.clientName || npMissing.jobAddress);

  const pick = async (f: File | undefined) => {
    if (!f || requestInFlight.current) return;
    const c = checkFile(f, PROPOSAL_TYPES);
    setAsset(null); setWarn([]); setErr(null);
    if ('error' in c) { setFile(null); setFileErr(c.error); return; }
    setFile(f); setFileErr(null);
    setHeaders(extOf(f.name) === 'csv' ? await csvHeaders(f).catch(() => []) : []);
  };
  const onDrop = (e: DragEvent) => { e.preventDefault(); setDragOver(false); void pick(e.dataTransfer.files?.[0]); };

  const ensureProject = async (): Promise<string> => {
    if (resolvedProject) return resolvedProject;
    if (mode === 'existing') return projectId;
    const p = await createProject.mutateAsync({ data: { name: np.name.trim(), clientName: np.clientName.trim(), jobAddress: np.jobAddress.trim(), dtoolsProjectNumber: np.dtoolsProjectNumber.trim() || null, notes: np.notes } });
    qc.invalidateQueries({ queryKey: getListProjectsQueryKey() });
    setResolvedProject(p.id);
    return p.id;
  };

  const run = async (withMapping: boolean) => {
    setTouched(true);
    if (!file || !projectReady || busy || requestInFlight.current) return;
    const c = checkFile(file, PROPOSAL_TYPES);
    if ('error' in c) { setFileErr(c.error); return; }
    if (compareId && (mode !== 'existing' || projectId !== preset)) { setErr('Choose the project of the prior import.'); return; }
    if (withMapping) {
      const mapped = Object.values(mapping).filter(Boolean);
      if (selectedPreset && !mapping.model) { setErr('The selected preset must map the required Model column.'); return; }
      if (new Set(mapped).size !== mapped.length) { setErr('Each mapped column must be distinct.'); return; }
      if (headers.length && mapped.some(v => !headers.includes(v))) { setErr('One or more mapped headers are not in this CSV file. Update the mapping or choose another file.'); return; }
    }
    setErr(null);
    requestInFlight.current = true;
    setStage('requesting');
    try {
      const pid = await ensureProject();
      let a = asset;
      if (!a) { a = await uploadAsset(file, c.type, setStage); setAsset(a); }
      setStage('reading');
      const clean = Object.fromEntries(Object.entries(mapping).filter(([, v]) => !!v)) as ProposalImportInputMapping;
      const imp = compareId
        ? (await startReimport(compareId, a.id, withMapping && Object.keys(clean).length ? clean : undefined)).candidate
        : await createImport.mutateAsync({ data: { projectId: pid, assetId: a.id, ...(withMapping && Object.keys(clean).length ? { mapping: clean } : {}) } });
      if (imp.headers?.length) setHeaders(imp.headers);
      qc.invalidateQueries({ queryKey: getListProjectProposalImportsQueryKey(pid) });
      if (!imp.rows.length && !compareId) {
        setWarn(imp.warnings.length ? imp.warnings : ['No equipment rows were found.']);
        if (tabular) setMapOpen(true);
        setStage('idle');
        return;
      }
      toast({ title: `${imp.rows.length} row${imp.rows.length === 1 ? '' : 's'} read`, description: compareId ? 'Review differences against the earlier import.' : 'Review matches before generating a rack.' });
      setLocation(`/imports/${imp.id}`);
    } catch (e) {
      setErr(errMessage(e));
      if (tabular) setMapOpen(true);
      setStage('idle');
    } finally {
      requestInFlight.current = false;
    }
  };
  const persistPreset = async (update: boolean) => {
    setErr(null);
    const name = presetName.trim();
    if (!name || !mapping.model) { setErr('Name the preset and map the required Model column first.'); return; }
    const values = Object.values(mapping).filter(Boolean);
    if (new Set(values).size !== values.length) { setErr('Each mapped column must be distinct.'); return; }
    if (headers.length && values.some(v => !headers.includes(v))) { setErr('Mapped headers must exist in this CSV.'); return; }
    setSavingPreset(true);
    try {
      const saved = await saveMappingPreset(name, Object.fromEntries(Object.entries(mapping).filter(([, v]) => v)) as ProposalImportInputMapping, update ? selectedPreset : undefined);
      await presets.refetch(); setSelectedPreset(saved.id); setPresetName(saved.name); setMapOpen(true);
      toast({ title: update ? 'Mapping preset updated' : 'Mapping preset saved' });
    } catch (e) { setErr(errMessage(e)); }
    finally { setSavingPreset(false); }
  };
  const removePreset = async () => {
    if (!selectedPreset || !window.confirm('Delete this named column mapping preset?')) return;
    setSavingPreset(true); setErr(null);
    try { await deleteMappingPreset(selectedPreset); setSelectedPreset(''); setPresetName(''); await presets.refetch(); }
    catch (e) { setErr(errMessage(e)); }
    finally { setSavingPreset(false); }
  };

  return (
    <div className="max-w-3xl fade-up">
      <Link href={preset ? `/projects/${preset}` : '/projects'} className="text-[12.5px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1" data-testid="link-back"><ArrowLeft className="h-3.5 w-3.5" /> {preset ? 'Project' : 'Projects'}</Link>
      <p className="page-eyebrow mt-3">Import proposal</p>
      <h1 className="page-title mt-1">{compareId ? 'Compare a revised proposal' : 'From equipment list to a draft rack'}</h1>
      <p className="page-sub mt-1 max-w-xl">{compareId ? 'Upload a new file, explicitly review each addition, change and removal against the previous import, then optionally generate a separate new rack. Placed units and the earlier rack remain untouched.' : 'Upload a proposal. You review every row and its library match before anything is generated, and the result is always saved as a new rack. Prices in the file are ignored.'}</p>
      <Link href={`/import/dtools-cloud${preset ? `?project=${preset}${compareId ? `&compare=${compareId}` : ''}` : ''}`} className="mt-4 flex items-center gap-3 list-surface border p-3 hover:bg-muted/40 transition-colors" data-testid="link-import-dtools-cloud">
        <Cloud className="h-5 w-5 text-primary shrink-0" />
        <span className="min-w-0 flex-1"><span className="block text-[13px] font-medium">Import from D-Tools Cloud</span><span className="block text-[11.5px] text-muted-foreground">Browse Cloud projects, preview equipment, then create a reviewed import. Read-only; connection status shown on the next page.</span></span>
        <ChevronRight className="h-4 w-4 text-muted-foreground" />
      </Link>
      <p className="mt-3 text-[11.5px] text-muted-foreground">Or upload a proposal file below.</p>

      <section className="mt-6 list-surface border p-4">
        <h2 className="text-[13px] font-semibold">1. Project</h2>
        <div className="seg text-[12.5px] mt-3" role="tablist">
          {(['existing', 'new'] as const).map((m) => (
            <button key={m} role="tab" aria-selected={mode === m} disabled={!!resolvedProject || busy || !!compareId} onClick={() => setMode(m)} className={cn('h-7 px-2.5', mode === m ? 'seg-on font-medium' : 'text-muted-foreground hover:text-foreground')} data-testid={`tab-project-${m}`}>
              {m === 'existing' ? 'Existing project' : 'New project'}
            </button>
          ))}
        </div>
        {mode === 'existing' ? (
          <div className="mt-3">
            <Field label="Project" error={touched && !projectId ? 'Choose a project' : undefined}>
              {projects.isLoading ? <div className="h-8 rounded-[8px] skeleton-shimmer" /> : (
                <select value={projectId} onChange={(e) => setProjectId(e.target.value)} disabled={busy || !!compareId} className={inputCls} data-testid="select-project">
                  <option value="">Choose a project</option>
                  {active.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.clientName}</option>)}
                </select>
              )}
            </Field>
            {projects.isError && <p className="text-[12px] text-destructive mt-1">Projects did not load. <button className="underline" onClick={() => projects.refetch()} data-testid="button-retry-projects">Retry</button></p>}
            {!projects.isLoading && !active.length && <p className="text-[12px] text-muted-foreground mt-1">No active projects. Switch to New project.</p>}
          </div>
        ) : (
          <div className="mt-3 grid sm:grid-cols-2 gap-3">
            {resolvedProject && <p className="sm:col-span-2 text-[12px] text-[hsl(var(--ok))] inline-flex items-center gap-1"><FolderPlus className="h-3.5 w-3.5" /> Project created. Retrying reuses it.</p>}
            <Field label="Project name" error={touched && npMissing.name ? 'Required' : undefined}><input className={inputCls} maxLength={200} value={np.name} disabled={!!resolvedProject} onChange={(e) => setNp({ ...np, name: e.target.value })} data-testid="input-new-project-name" /></Field>
            <Field label="Client" error={touched && npMissing.clientName ? 'Required' : undefined}><input className={inputCls} maxLength={200} value={np.clientName} disabled={!!resolvedProject} onChange={(e) => setNp({ ...np, clientName: e.target.value })} data-testid="input-new-project-client" /></Field>
            <div className="sm:col-span-2"><Field label="Job address" error={touched && npMissing.jobAddress ? 'Required' : undefined}><input className={inputCls} maxLength={500} value={np.jobAddress} disabled={!!resolvedProject} onChange={(e) => setNp({ ...np, jobAddress: e.target.value })} data-testid="input-new-project-address" /></Field></div>
            <Field label="D-Tools project number" hint="Optional"><input className={inputCls} maxLength={100} value={np.dtoolsProjectNumber} disabled={!!resolvedProject} onChange={(e) => setNp({ ...np, dtoolsProjectNumber: e.target.value })} data-testid="input-new-project-dtools" /></Field>
            <Field label="Notes" hint="Optional"><input className={inputCls} maxLength={10000} value={np.notes} disabled={!!resolvedProject} onChange={(e) => setNp({ ...np, notes: e.target.value })} data-testid="input-new-project-notes" /></Field>
          </div>
        )}
      </section>

      <section className="mt-4 list-surface border p-4">
        <h2 className="text-[13px] font-semibold">2. Proposal file</h2>
        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }} onDragLeave={() => setDragOver(false)} onDrop={onDrop}
          className={cn('mt-3 rounded-[12px] border border-dashed p-6 text-center transition-colors', dragOver ? 'border-primary bg-accent/60' : 'bg-muted/30')}
        >
          <input ref={inputRef} type="file" accept=".csv,.xlsx,.pdf" className="sr-only" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} data-testid="input-proposal-file" />
          {file ? (
            <div className="flex items-center justify-center gap-3 text-left">
              {ext === 'pdf' ? <FileText className="h-8 w-8 text-primary" /> : <FileSpreadsheet className="h-8 w-8 text-primary" />}
              <div className="min-w-0"><div className="font-medium text-[13.5px] truncate max-w-[320px]" data-testid="text-file-name">{file.name}</div><div className="text-[11.5px] text-muted-foreground font-mono">{(file.size / 1024).toFixed(0)} KB · {ext.toUpperCase()}</div></div>
              <button onClick={() => inputRef.current?.click()} disabled={busy} className="h-8 px-2.5 rounded-md btn-plain text-[12.5px]" data-testid="button-change-file">Change</button>
            </div>
          ) : (
            <>
              <FileUp className="h-7 w-7 mx-auto text-muted-foreground" />
              <p className="mt-2 text-[13px]">Drop a file here, or <button onClick={() => inputRef.current?.click()} className="text-primary font-medium" data-testid="button-choose-file">choose one</button></p>
              <p className="text-[11.5px] text-muted-foreground mt-1">CSV or XLSX with a header row, or a text PDF. Scanned PDFs are not read. 10 MB max.</p>
            </>
          )}
        </div>
        {fileErr && <p className="mt-2 text-[12px] text-destructive" role="alert" data-testid="text-file-error">{fileErr}</p>}
        {touched && !file && !fileErr && <p className="mt-2 text-[12px] text-destructive">Choose a file.</p>}

        {tabular && (
          <div className="mt-3">
            <div className="mb-2">
              <label className="text-[12px] font-medium" htmlFor="mapping-preset">Named column mapping preset</label>
              <select id="mapping-preset" className={cn(inputCls, 'mt-1')} value={selectedPreset} onChange={e => {
                const choice = presets.data?.find(p => p.id === e.target.value);
                setSelectedPreset(e.target.value); setPresetName(choice?.name ?? '');
                setMapping(choice?.mapping ?? {}); if (choice) setMapOpen(true);
              }}>
                <option value="">No preset — detect columns automatically</option>
                {(presets.data ?? []).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              {presets.isError && <p className="text-destructive text-[12px]">Could not load saved presets. <button className="underline" onClick={() => presets.refetch()}>Retry</button></p>}
            </div>
            {!mapOpen && <button onClick={() => setMapOpen(true)} className="text-[12.5px] text-primary inline-flex items-center gap-1" data-testid="button-open-mapping"><TableProperties className="h-3.5 w-3.5" /> Map columns manually</button>}
            {mapOpen && (
              <div className="rounded-[10px] border p-3 bg-card" data-testid="panel-mapping">
                <p className="text-[12.5px] font-medium">Column mapping</p>
                <p className="text-[11.5px] text-muted-foreground">Use exact first-row headers. Blank fields are detected automatically. Named presets require Model. CSV headers are checked here; XLSX headers are checked by the server.</p>
                <div className="mt-2 grid sm:grid-cols-2 gap-2">
                  {MAP_FIELDS.map((f) => (
                    <Field key={f.key} label={f.label + (f.req ? '' : ' (optional)')}>
                      {headers.length ? (
                         <select className={inputCls} value={mapping[f.key] ?? ''} onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value })} data-testid={`select-map-${f.key}`}>
                          <option value="">Detect automatically</option>
                          {headers.map((h) => <option key={h} value={h}>{h}</option>)}
                        </select>
                      ) : (
                        <input className={inputCls} maxLength={100} placeholder="Header name" value={mapping[f.key] ?? ''} onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value })} data-testid={`input-map-${f.key}`} />
                      )}
                    </Field>
                  ))}
                </div>
                <div className="mt-3 flex flex-wrap gap-2 items-center">
                  <input className={cn(inputCls, 'max-w-52')} placeholder="Preset name" aria-label="Preset name" value={presetName} maxLength={100} onChange={e => setPresetName(e.target.value)} />
                  <button disabled={savingPreset} onClick={() => void persistPreset(false)} className="h-8 px-2.5 rounded-md btn-plain text-[12px]">Save new</button>
                  {selectedPreset && <>
                    <button disabled={savingPreset} onClick={() => void persistPreset(true)} className="h-8 px-2.5 rounded-md btn-plain text-[12px]">Update preset</button>
                    <button disabled={savingPreset} onClick={() => void removePreset()} className="h-8 px-2.5 rounded-md btn-plain text-[12px] text-destructive">Delete</button>
                  </>}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {warn.length > 0 && (
        <div className="mt-4 rounded-[10px] border border-[hsl(var(--warn)/.5)] bg-[hsl(var(--warn)/.08)] p-3 text-[12.5px]" role="status" data-testid="panel-import-warnings">
          <p className="font-medium">Nothing to review yet.</p>
          <ul className="mt-1 list-disc pl-4 text-muted-foreground">{warn.map((w, i) => <li key={i}>{w}</li>)}</ul>
          {tabular ? <p className="mt-1">Map the columns above and read the file again.</p> : <p className="mt-1">PDFs must contain selectable text. Try a CSV or XLSX export instead.</p>}
        </div>
      )}
      {err && <div className="mt-4 rounded-[10px] border border-destructive/40 bg-destructive/5 p-3 text-[12.5px]" role="alert" data-testid="text-import-error"><span className="font-medium text-destructive">Import did not finish.</span> {err}</div>}

      <div className="mt-5 flex items-center justify-end gap-3">
        {busy && <span className="text-[12.5px] text-muted-foreground inline-flex items-center gap-1.5" role="status" data-testid="status-import-stage"><Loader2 className="h-3.5 w-3.5 animate-spin" /> {STAGE_LABEL[stage]}</span>}
        <button onClick={() => void run(mapOpen)} disabled={busy} className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium disabled:opacity-50" data-testid="button-read-proposal">
          {compareId ? 'Upload and compare rows' : asset ? 'Read again' : 'Upload and read rows'}
        </button>
      </div>
    </div>
  );
}
