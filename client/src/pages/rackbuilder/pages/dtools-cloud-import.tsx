import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, ChevronLeft, ChevronRight, CloudOff, FolderPlus, Loader2, PlugZap, RotateCcw, Search } from 'lucide-react';
import { getListProjectProposalImportsQueryKey, getListProjectsQueryKey, useCreateProject, useListProjects } from '@/pages/rackbuilder/api';
import { Field, inputCls } from '@/pages/rackbuilder/components/projects/bits';
import { useToast } from '@/hooks/use-toast';
import { useMe } from '@/pages/rackbuilder/lib/auth';
import { cn } from '@/lib/utils';
import { cloudError, importCloudProject, listCloudProjects, previewCloudProject, testConnection } from '@/pages/rackbuilder/lib/dtools-cloud-api';

const PAGE_SIZE = 20;
const fmtDate = (d: string | null) => (d ? new Date(d).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—');

function ErrorPanel({ e, onRetry, testid }: { e: unknown; onRetry: () => void; testid: string }) {
  const { title, detail } = cloudError(e);
  return (
    <div className="rounded-[10px] border border-destructive/40 bg-destructive/5 p-3 text-[12.5px]" role="alert" data-testid={testid}>
      <p className="font-medium text-destructive">{title}</p>
      <p className="text-muted-foreground mt-0.5">{detail}</p>
      <div className="mt-2 flex gap-3">
        <button onClick={onRetry} className="inline-flex items-center gap-1 text-primary font-medium" data-testid={`${testid}-retry`}><RotateCcw className="h-3.5 w-3.5" /> Retry</button>
        <Link href="/import" className="underline text-muted-foreground" data-testid={`${testid}-fallback`}>Use a proposal file instead</Link>
      </div>
    </div>
  );
}

export default function DToolsCloudImportPage() {
  const params = new URLSearchParams(useSearch());
  const preset = params.get('project') ?? '';
  const reimportOf = params.get('compare') ?? '';
  const [, setLocation] = useLocation();
  const qc = useQueryClient();
  const { toast } = useToast();
  const me = useMe();
  const isAdmin = me.role === 'admin';
  const projects = useListProjects();
  const active = useMemo(() => (projects.data ?? []).filter((p) => !p.archived), [projects.data]);

  const [conn, setConn] = useState<{ state: 'idle' | 'testing' | 'ok' | 'fail'; msg?: string; e?: unknown }>({ state: 'idle' });
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [cloudId, setCloudId] = useState('');
  const [projectId, setProjectId] = useState(preset);
  const [confirmed, setConfirmed] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importErr, setImportErr] = useState<unknown>(null);
  const createProject = useCreateProject();
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [np, setNp] = useState({ name: '', clientName: '', jobAddress: '' });
  const [npTouched, setNpTouched] = useState(false);
  const [npErr, setNpErr] = useState<string | null>(null);
  const npMissing = { name: !np.name.trim(), clientName: !np.clientName.trim(), jobAddress: !np.jobAddress.trim() };
  const createLocal = async () => {
    setNpTouched(true); setNpErr(null);
    if (npMissing.name || npMissing.clientName || npMissing.jobAddress || createProject.isPending) return;
    try {
      const p = await createProject.mutateAsync({ data: { name: np.name.trim(), clientName: np.clientName.trim(), jobAddress: np.jobAddress.trim(), dtoolsProjectNumber: null, notes: '' } });
      await qc.invalidateQueries({ queryKey: getListProjectsQueryKey() });
      setProjectId(p.id); setMode('existing'); setNp({ name: '', clientName: '', jobAddress: '' }); setNpTouched(false);
      toast({ title: 'Local project created', description: p.name });
    } catch (e) { setNpErr((e as Error)?.message || 'Project was not created.'); }
  };

  useEffect(() => { const t = setTimeout(() => { setSearch(q.trim()); setPage(1); }, 350); return () => clearTimeout(t); }, [q]);

  const list = useQuery({ queryKey: ['dtools-cloud-projects', page, search], queryFn: () => listCloudProjects(page, PAGE_SIZE, search), retry: false });
  const preview = useQuery({ queryKey: ['dtools-cloud-preview', cloudId], queryFn: () => previewCloudProject(cloudId), enabled: !!cloudId, retry: false });
  const totalPages = list.data ? Math.max(1, Math.ceil(list.data.totalProjects / list.data.pageSize)) : 1;

  const runTest = async () => {
    setConn({ state: 'testing' });
    try { const r = await testConnection(); setConn(r.connected ? { state: 'ok' } : { state: 'fail', msg: r.error ?? 'D-Tools Cloud did not accept the connection.' }); }
    catch (e) { setConn({ state: 'fail', e }); }
  };

  const fingerprint = preview.data?.fingerprint;
  useEffect(() => { setConfirmed(false); }, [fingerprint]);
  const choose = (id: string) => { setCloudId(id); setConfirmed(false); setImportErr(null); };

  const rowCount = preview.data?.rows.length ?? 0;
  const canConfirm = !!preview.data && (rowCount > 0 || !!reimportOf);
  const doImport = async () => {
    if (!preview.data || !canConfirm || !projectId || !confirmed || importing) return;
    setImporting(true); setImportErr(null);
    try {
      const imp = await importCloudProject(cloudId, { projectId, expectedFingerprint: preview.data.fingerprint, ...(preview.data.modifiedDate ? { expectedModifiedDate: preview.data.modifiedDate } : {}), ...(reimportOf ? { reimportOf } : {}) });
      qc.invalidateQueries({ queryKey: getListProjectProposalImportsQueryKey(projectId) });
      toast({ title: `${imp.rows.length} row${imp.rows.length === 1 ? '' : 's'} imported for review`, description: reimportOf ? 'Review differences against the earlier import.' : 'Nothing is generated until you review matches.' });
      setLocation(`/imports/${imp.id}`);
    } catch (e) {
      setImportErr(e); setImporting(false); setConfirmed(false);
      if ((e as { status?: number } | null)?.status === 409) void preview.refetch();
    }
  };

  // Status: list success proves a live authenticated read; list failure or failed admin test shows the error.
  const status = conn.state === 'fail' ? 'fail' : conn.state === 'ok' || list.isSuccess ? 'ok' : list.isError ? 'fail' : 'checking';

  return (
    <div className="max-w-4xl fade-up">
      <Link href={preset ? `/import?project=${preset}${reimportOf ? `&compare=${reimportOf}` : ''}` : '/import'} className="text-[12.5px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1" data-testid="link-back"><ArrowLeft className="h-3.5 w-3.5" /> Import options</Link>
      <p className="page-eyebrow mt-3">Import from D-Tools Cloud</p>
      <h1 className="page-title mt-1">{reimportOf ? 'Compare a revised Cloud project' : 'Pick a Cloud project, review, then import'}</h1>
      <p className="page-sub mt-1 max-w-xl">Read-only. This app never writes to D-Tools. Preview has no side effects; importing creates a proposal import you review before any new rack is generated. Prices are not transferred.</p>

      <section className="mt-6 list-surface border p-4 flex flex-wrap items-center gap-3" data-testid="panel-connection">
        <span className={cn('inline-flex items-center gap-1.5 text-[12.5px] font-medium', status === 'ok' ? 'text-[hsl(var(--ok))]' : status === 'fail' ? 'text-destructive' : 'text-muted-foreground')} data-testid="status-connection">
          {status === 'ok' ? <CheckCircle2 className="h-4 w-4" /> : status === 'fail' ? <CloudOff className="h-4 w-4" /> : <Loader2 className="h-4 w-4 animate-spin" />}
          {status === 'ok' ? 'Connected to D-Tools Cloud' : status === 'fail' ? 'Not connected' : 'Checking connection'}
        </span>
        {conn.state === 'fail' && <span className="text-[12px] text-muted-foreground">{conn.e ? cloudError(conn.e).detail : conn.msg}</span>}
        <span className="flex-1" />
        {isAdmin ? (
          <button onClick={() => void runTest()} disabled={conn.state === 'testing'} className="h-8 px-2.5 rounded-md btn-plain text-[12.5px] inline-flex items-center gap-1.5 disabled:opacity-50" data-testid="button-test-connection">
            {conn.state === 'testing' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />} Test connection
          </button>
        ) : <span className="text-[11.5px] text-muted-foreground">Admins manage the server-held connection.</span>}
      </section>

      <div className="mt-4 grid md:grid-cols-[1fr_1.15fr] gap-4">
        <section className="list-surface border p-4 min-w-0">
          <h2 className="text-[13px] font-semibold">1. Cloud project</h2>
          <div className="mt-3 relative">
            <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input className={cn(inputCls, 'pl-8')} placeholder="Search name or number" value={q} onChange={(e) => setQ(e.target.value)} maxLength={100} data-testid="input-cloud-search" />
          </div>
          <div className="mt-3">
            {list.isLoading ? <div className="space-y-2">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="h-11 rounded-[8px] skeleton-shimmer" />)}</div>
              : list.isError ? <ErrorPanel e={list.error} onRetry={() => void list.refetch()} testid="error-cloud-projects" />
              : !list.data?.projects.length ? <p className="text-[12.5px] text-muted-foreground py-6 text-center" data-testid="text-cloud-empty">{search ? `No Cloud projects match "${search}".` : 'No Cloud projects found.'}</p>
              : (
                <ul className={cn('divide-y rounded-[10px] border bg-card', list.isFetching && 'opacity-60')}>
                  {list.data.projects.map((p) => (
                    <li key={p.id}>
                      <button onClick={() => choose(p.id)} aria-pressed={cloudId === p.id} className={cn('w-full text-left px-3 py-2 transition-colors', cloudId === p.id ? 'bg-accent' : 'hover:bg-muted/50')} data-testid={`button-cloud-project-${p.id}`}>
                        <div className="text-[13px] font-medium truncate">{p.name}</div>
                        <div className="text-[11.5px] text-muted-foreground font-mono truncate">{[p.number, p.stage, `Modified ${fmtDate(p.modifiedDate)}`].filter(Boolean).join(' · ')}</div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            {list.data && list.data.totalProjects > 0 && (
              <div className="mt-2 flex items-center justify-between text-[11.5px] text-muted-foreground">
                <span data-testid="text-cloud-count">{list.data.totalProjects} project{list.data.totalProjects === 1 ? '' : 's'}</span>
                <span className="inline-flex items-center gap-1">
                  <button disabled={page <= 1} onClick={() => setPage(page - 1)} className="h-7 w-7 grid place-items-center rounded-md btn-plain disabled:opacity-40" aria-label="Previous page" data-testid="button-cloud-prev"><ChevronLeft className="h-3.5 w-3.5" /></button>
                  {page} / {totalPages}
                  <button disabled={page >= totalPages} onClick={() => setPage(page + 1)} className="h-7 w-7 grid place-items-center rounded-md btn-plain disabled:opacity-40" aria-label="Next page" data-testid="button-cloud-next"><ChevronRight className="h-3.5 w-3.5" /></button>
                </span>
              </div>
            )}
          </div>
        </section>

        <section className="list-surface border p-4 min-w-0">
          <h2 className="text-[13px] font-semibold">2. Equipment preview</h2>
          {!cloudId ? <p className="mt-6 mb-6 text-[12.5px] text-muted-foreground text-center">Select a Cloud project to preview its equipment.</p>
            : preview.isLoading ? <div className="mt-3 space-y-2">{[0, 1, 2, 3].map((i) => <div key={i} className="h-8 rounded-[8px] skeleton-shimmer" />)}</div>
            : preview.isError ? <div className="mt-3"><ErrorPanel e={preview.error} onRetry={() => void preview.refetch()} testid="error-cloud-preview" /></div>
            : preview.data && (
              <div className="mt-3" data-testid="panel-cloud-preview">
                <p className="text-[12.5px]"><span className="font-medium" data-testid="text-preview-name">{preview.data.project.name}</span> <span className="text-muted-foreground">· {preview.data.rows.length} equipment row{preview.data.rows.length === 1 ? '' : 's'} · modified {fmtDate(preview.data.modifiedDate)}</span></p>
                {preview.data.warnings.length > 0 && <ul className="mt-2 rounded-[10px] border border-[hsl(var(--warn)/.5)] bg-[hsl(var(--warn)/.08)] p-2 pl-6 list-disc text-[12px] text-muted-foreground" data-testid="list-preview-warnings">{preview.data.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
                {preview.data.rows.length ? (
                  <div className="mt-2 max-h-72 overflow-auto rounded-[10px] border bg-card">
                    <table className="w-full text-[12px]">
                      <thead className="sticky top-0 bg-muted/80 backdrop-blur text-muted-foreground"><tr><th className="text-left font-medium px-2 py-1.5">Manufacturer</th><th className="text-left font-medium px-2">Model</th><th className="text-right font-medium px-2">Qty</th><th className="text-left font-medium px-2">Location</th></tr></thead>
                      <tbody className="divide-y">{preview.data.rows.map((r) => (
                        <tr key={r.id} data-testid={`row-preview-${r.id}`}><td className="px-2 py-1.5 truncate max-w-[110px]">{r.manufacturer || '—'}</td><td className="px-2 font-mono truncate max-w-[140px]">{r.model}</td><td className="px-2 text-right font-mono">{r.quantity}</td><td className="px-2 truncate max-w-[110px] text-muted-foreground">{r.location || '—'}</td></tr>
                      ))}</tbody>
                    </table>
                  </div>
                ) : reimportOf
                  ? <p className="mt-3 text-[12.5px] rounded-[10px] border border-[hsl(var(--warn)/.5)] bg-[hsl(var(--warn)/.08)] p-2" data-testid="text-preview-empty-reimport">This Cloud project now has no equipment rows. Creating the comparison marks every prior row as removed; you acknowledge each removal in review. No rack is changed.</p>
                  : <p className="mt-3 text-[12.5px] text-muted-foreground" data-testid="text-preview-empty">No equipment items in this Cloud project. Nothing to import.</p>}
              </div>
            )}
        </section>
      </div>

      <section className="mt-4 list-surface border p-4">
        <h2 className="text-[13px] font-semibold">3. Import into project</h2>
        {!reimportOf && (
          <div className="seg text-[12.5px] mt-3" role="tablist">
            {(['existing', 'new'] as const).map((m) => (
              <button key={m} role="tab" aria-selected={mode === m} disabled={importing} onClick={() => setMode(m)} className={cn('h-7 px-2.5', mode === m ? 'seg-on font-medium' : 'text-muted-foreground hover:text-foreground')} data-testid={`tab-project-${m}`}>
                {m === 'existing' ? 'Existing project' : 'New project'}
              </button>
            ))}
          </div>
        )}
        {mode === 'new' && !reimportOf ? (
          <div className="mt-3 grid sm:grid-cols-2 gap-3 max-w-2xl">
            <Field label="Project name" error={npTouched && npMissing.name ? 'Required' : undefined}><input className={inputCls} maxLength={200} value={np.name} onChange={(e) => setNp({ ...np, name: e.target.value })} data-testid="input-new-project-name" /></Field>
            <Field label="Client" error={npTouched && npMissing.clientName ? 'Required' : undefined}><input className={inputCls} maxLength={200} value={np.clientName} onChange={(e) => setNp({ ...np, clientName: e.target.value })} data-testid="input-new-project-client" /></Field>
            <div className="sm:col-span-2"><Field label="Job address" error={npTouched && npMissing.jobAddress ? 'Required' : undefined}><input className={inputCls} maxLength={500} value={np.jobAddress} onChange={(e) => setNp({ ...np, jobAddress: e.target.value })} data-testid="input-new-project-address" /></Field></div>
            {npErr && <p className="sm:col-span-2 text-[12px] text-destructive" role="alert" data-testid="text-new-project-error">{npErr}</p>}
            <div className="sm:col-span-2"><button onClick={() => void createLocal()} disabled={createProject.isPending} className="h-8 px-3 rounded-md btn-plain text-[12.5px] inline-flex items-center gap-1.5 disabled:opacity-50" data-testid="button-create-local-project">{createProject.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderPlus className="h-3.5 w-3.5" />} Create local project</button></div>
          </div>
        ) : (
        <div className="mt-3 max-w-md">
          <Field label="Local project">
            {projects.isLoading ? <div className="h-8 rounded-[8px] skeleton-shimmer" /> : (
              <select value={projectId} onChange={(e) => setProjectId(e.target.value)} disabled={importing || !!reimportOf} className={inputCls} data-testid="select-project">
                <option value="">Choose a project</option>
                {active.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.clientName}</option>)}
              </select>
            )}
          </Field>
          {projects.isError && <p className="text-[12px] text-destructive mt-1">Projects did not load. <button className="underline" onClick={() => projects.refetch()} data-testid="button-retry-projects">Retry</button></p>}
          {!projects.isLoading && !active.length && <p className="text-[12px] text-muted-foreground mt-1">No active projects. <button className="underline" onClick={() => setMode('new')} data-testid="button-switch-new-project">Create one here</button>.</p>}
        </div>
        )}
        <label className="mt-3 flex items-start gap-2 text-[12.5px]">
          <input type="checkbox" className="mt-0.5" checked={confirmed} disabled={!canConfirm || preview.isFetching} onChange={(e) => setConfirmed(e.target.checked)} data-testid="checkbox-confirm-import" />
          <span>I reviewed this preview. Create a {reimportOf ? 'comparison against the earlier import' : 'new proposal import'} for review. Existing racks and imports are not overwritten, and nothing is written back to D-Tools.</span>
        </label>
        {importErr != null && <div className="mt-3"><ErrorPanel e={importErr} onRetry={() => { void preview.refetch(); setImportErr(null); }} testid="error-cloud-import" /></div>}
        <div className="mt-4 flex justify-end">
          <button onClick={() => void doImport()} disabled={!canConfirm || preview.isFetching || !projectId || !confirmed || importing} className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium disabled:opacity-50 inline-flex items-center gap-1.5" data-testid="button-create-cloud-import">
            {importing && <Loader2 className="h-3.5 w-3.5 animate-spin" />} {reimportOf ? 'Create comparison' : 'Create reviewed import'}
          </button>
        </div>
      </section>
    </div>
  );
}
