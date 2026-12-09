import { useMemo, useState } from 'react';
import { Link, useLocation, useParams } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Archive, Copy, Download, FileInput, Lock, Pencil, Plus, SquarePen } from 'lucide-react';
import {
  getGetProjectQueryKey, getListProjectsQueryKey, useArchiveProject, useCreateProjectRack, useDuplicateProject,
  useGetProject, useListDevices, useSetProjectStatus, type ProjectStatus, type SavedRack,
} from '@/pages/rackbuilder/api';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorBox, Field, RackMini, SkeletonRows, StatusBadge, Tag, TotalsGrid, inputCls } from '@/pages/rackbuilder/components/projects/bits';
import { ProposalImportsSection } from '@/pages/rackbuilder/components/proposal/imports-section';
import { NewRackDialog } from '@/pages/rackbuilder/components/rack/new-rack-dialog';
import { ProjectFormDialog } from '@/pages/rackbuilder/components/projects/project-form-dialog';
import { ExportDialog } from '@/pages/rackbuilder/components/projects/export-dialog';
import { useToast } from '@/hooks/use-toast';
import { useMe } from '@/pages/rackbuilder/lib/auth';
import { STATUS_LABEL, STATUS_ORDER, errMessage, fmtWhen, fromApiDoc, httpStatus, poeBudget, sumBudgets, toApiDoc } from '@/pages/rackbuilder/lib/projects/adapters';
import { createRack, type NewRackInput } from '@/pages/rackbuilder/lib/rack/actions';
import { registerDbDevices } from '@/pages/rackbuilder/lib/rack/library';
import { cn } from '@/lib/utils';

export default function ProjectDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const me = useMe();
  const canEdit = me.role !== 'view';
  const isAdmin = me.role === 'admin';
  const qc = useQueryClient();
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const q = useGetProject(id);
  const devicesQ = useListDevices();
  const project = q.data;

  useMemo(() => {
    registerDbDevices(devicesQ.data ?? []);
  }, [project, devicesQ.data]);

  const [focus, setFocus] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [dupOpen, setDupOpen] = useState(false);
  const [dupName, setDupName] = useState('');
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [newRackOpen, setNewRackOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [statusPending, setStatusPending] = useState<ProjectStatus | null>(null);

  const duplicate = useDuplicateProject();
  const archive = useArchiveProject();
  const setStatus = useSetProjectStatus();
  const createRackM = useCreateProjectRack();

  const refresh = () => {
    qc.invalidateQueries({ queryKey: getGetProjectQueryKey(id) });
    qc.invalidateQueries({ queryKey: getListProjectsQueryKey() });
  };
  const conflictToast = (e: unknown, what: string) => {
    if (httpStatus(e) === 409) {
      toast({ title: `${what} not applied`, description: 'The project changed on the server or its racks do not meet the requirement. Latest data reloaded; nothing was overwritten.', variant: 'destructive' });
      refresh();
    } else toast({ title: `${what} failed`, description: errMessage(e), variant: 'destructive' });
  };

  const budget = useMemo(() => (project ? sumBudgets(project.racks.map((r) => poeBudget(r.current))) : undefined), [project]);
  const capacity = project?.racks.reduce((a, r) => a + r.current.doc.rack.heightU, 0);

  if (q.isLoading) return <div className="max-w-6xl"><SkeletonRows n={3} /></div>;
  if (q.isError || !project) {
    const nf = httpStatus(q.error) === 404;
    return (
      <div className="max-w-3xl space-y-3">
        <Link href="/projects" className="text-[12.5px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1" data-testid="link-back-projects"><ArrowLeft className="h-3.5 w-3.5" /> Projects</Link>
        <ErrorBox message={nf ? 'This project does not exist or you do not have access.' : `Project could not load: ${errMessage(q.error)}`} onRetry={nf ? undefined : () => q.refetch()} />
      </div>
    );
  }

  const approveReady = project.racks.length > 0 && project.racks.every((r) => r.approvedVersion != null && r.approvedVersion === r.currentVersion && !r.current.findings.some((f) => f.severity === 'error'));
  const focused = project.racks.find((r) => r.id === focus) ?? null;

  const addRack = (i: NewRackInput) => {
    createRackM.mutate({ id: project.id, data: { expectedVersion: 0, doc: toApiDoc(createRack(i)), unverifiedDraft: false } }, {
      onSuccess: (r) => { setNewRackOpen(false); refresh(); setLocation(`/projects/${project.id}/racks/${r.id}`); },
      onError: (e) => toast({ title: 'Rack not created', description: errMessage(e), variant: 'destructive' }),
    });
  };

  return (
    <div className="max-w-[1400px]">
      <Link href="/projects" className="text-[12.5px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1" data-testid="link-back-projects"><ArrowLeft className="h-3.5 w-3.5" /> Projects</Link>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-2xl font-semibold tracking-tight" data-testid="text-project-name">{project.name}</h1>
            <StatusBadge status={project.status} />
            {project.archived && <Tag>Archived</Tag>}
          </div>
          <p className="text-[13px] mt-1"><span className="font-medium">{project.clientName}</span><span className="text-muted-foreground"> · {project.jobAddress}</span></p>
          <p className="text-[11.5px] text-muted-foreground mt-0.5 font-mono">D-Tools {project.dtoolsProjectNumber || 'not set'} · rev {project.revision} · updated {fmtWhen(project.updatedAt)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button onClick={() => setExportOpen(true)} disabled={!project.racks.length} className="h-8 px-2.5 rounded-md border bg-card text-[12.5px] inline-flex items-center gap-1.5 hover:bg-muted disabled:opacity-40" data-testid="button-export-pdf"><Download className="h-3.5 w-3.5" /> Export PDF</button>
          {canEdit && !project.archived && <Link href={`/import?project=${project.id}`} className="h-8 px-2.5 rounded-md border bg-card text-[12.5px] inline-flex items-center gap-1.5 hover:bg-muted" data-testid="link-import-proposal"><FileInput className="h-3.5 w-3.5" /> Import proposal</Link>}
          {canEdit && <button onClick={() => setEditOpen(true)} disabled={project.archived} className="h-8 px-2.5 rounded-md border bg-card text-[12.5px] inline-flex items-center gap-1.5 hover:bg-muted disabled:opacity-40" data-testid="button-edit-project"><Pencil className="h-3.5 w-3.5" /> Edit details</button>}
          {canEdit && <button onClick={() => { setDupName(`${project.name} (copy)`); setDupOpen(true); }} className="h-8 px-2.5 rounded-md border bg-card text-[12.5px] inline-flex items-center gap-1.5 hover:bg-muted" data-testid="button-duplicate-project"><Copy className="h-3.5 w-3.5" /> Duplicate</button>}
          {isAdmin && (
            <>
              <select
                value={project.status}
                disabled={setStatus.isPending || project.archived}
                onChange={(e) => setStatusPending(e.target.value as ProjectStatus)}
                className="h-8 rounded-md border bg-card px-2 text-[12.5px]"
                aria-label="Project status (admin)"
                data-testid="select-project-status"
              >
                {STATUS_ORDER.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}{s === 'approved' && !approveReady ? ' (racks not ready)' : ''}</option>)}
              </select>
              {!project.archived && <button onClick={() => setArchiveOpen(true)} className="h-8 px-2.5 rounded-md border bg-card text-[12.5px] inline-flex items-center gap-1.5 hover:bg-destructive/10 hover:text-destructive" data-testid="button-archive-project"><Archive className="h-3.5 w-3.5" /> Archive</button>}
            </>
          )}
        </div>
      </div>
      {project.notes && <p className="mt-3 max-w-3xl text-[13px] whitespace-pre-wrap text-foreground/85 border-l-2 border-primary/40 pl-3" data-testid="text-project-notes">{project.notes}</p>}

      <section className="mt-5">
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-[11px] uppercase tracking-[0.14em] font-semibold text-muted-foreground">Project totals · {project.racks.length} rack{project.racks.length === 1 ? '' : 's'}</h2>
          <span className="text-[11px] text-muted-foreground">Known values only. Unknown specs are counted, never treated as zero.</span>
        </div>
        <TotalsGrid totals={project.totals} poe={budget} capacityU={capacity} />
      </section>

      <section className="mt-6">
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-[11px] uppercase tracking-[0.14em] font-semibold text-muted-foreground">Racks</h2>
          {canEdit && <button onClick={() => setNewRackOpen(true)} disabled={project.archived || createRackM.isPending} className="h-8 px-2.5 rounded-[8px] btn-primary text-[12.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-40" data-testid="button-add-rack"><Plus className="h-3.5 w-3.5" /> Add rack</button>}
        </div>
        {project.racks.length === 0 ? (
          <div className="empty-state px-6 py-10 text-center text-[13px]">
            <p className="font-medium">No racks in this project yet.</p>
            <p className="text-muted-foreground mt-1">Add a rack here, or file your browser draft from the editor with "Save to project".</p>
          </div>
        ) : (
          <div className="flex gap-3 overflow-x-auto pb-3 canvas-grid rounded-lg border p-3" data-testid="list-racks">
            {project.racks.map((r) => (
              <RackCard key={r.id} rack={r} projectId={project.id} focused={focus === r.id} onFocus={() => setFocus(focus === r.id ? null : r.id)} />
            ))}
          </div>
        )}
        {focused && <FocusedRack rack={focused} projectId={project.id} />}
      </section>

      <ProposalImportsSection projectId={project.id} />

      <ProjectFormDialog open={editOpen} onOpenChange={setEditOpen} project={project} />
      <ExportDialog project={project} open={exportOpen} onOpenChange={setExportOpen} />
      <NewRackDialog open={newRackOpen} onOpenChange={setNewRackOpen} populatedCount={0} onCreate={addRack} />

      <Dialog open={dupOpen} onOpenChange={(o) => !duplicate.isPending && setDupOpen(o)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Duplicate project</DialogTitle>
            <DialogDescription>Every rack's current version is copied as a new version 1. Approvals and history are not copied.</DialogDescription>
          </DialogHeader>
          <Field label="New project name"><input className={inputCls} value={dupName} maxLength={200} onChange={(e) => setDupName(e.target.value)} data-testid="input-duplicate-name" /></Field>
          <div className="flex justify-end gap-2">
            <button onClick={() => setDupOpen(false)} className="h-8 px-3 rounded-md border text-[12.5px]" data-testid="button-duplicate-cancel">Cancel</button>
            <button
              disabled={!dupName.trim() || duplicate.isPending}
              onClick={() => duplicate.mutate({ id: project.id, data: { name: dupName.trim() } }, {
                onSuccess: (p) => { setDupOpen(false); qc.invalidateQueries({ queryKey: getListProjectsQueryKey() }); toast({ title: 'Project duplicated', description: p.name }); setLocation(`/projects/${p.id}`); },
                onError: (e) => toast({ title: 'Duplicate failed', description: errMessage(e), variant: 'destructive' }),
              })}
              className="h-8 px-3 rounded-[8px] btn-primary text-[12.5px] font-medium disabled:opacity-50"
              data-testid="button-duplicate-confirm"
            >{duplicate.isPending ? 'Duplicating...' : 'Duplicate'}</button>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={archiveOpen} onOpenChange={setArchiveOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive "{project.name}"?</AlertDialogTitle>
            <AlertDialogDescription>The project leaves the active list. Racks and all version history are kept and remain viewable under Archived.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-archive-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => archive.mutate({ id: project.id, params: { expectedRevision: project.revision } }, {
                onSuccess: () => {
                  // Archived detail intentionally 404s: leave first, drop the detail cache without refetching, refresh lists only.
                  const key = getGetProjectQueryKey(project.id);
                  setLocation('/projects');
                  qc.cancelQueries({ queryKey: key });
                  qc.removeQueries({ queryKey: key, exact: true });
                  qc.invalidateQueries({ queryKey: getListProjectsQueryKey() });
                  toast({ title: 'Project archived', description: `${project.name} is under the Archived tab.` });
                },
                onError: (e) => conflictToast(e, 'Archive'),
              })}
              data-testid="button-archive-confirm"
            >Archive</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!statusPending} onOpenChange={(o) => !o && setStatusPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Set status to {statusPending ? STATUS_LABEL[statusPending] : ''}?</AlertDialogTitle>
            <AlertDialogDescription>
              {statusPending === 'approved'
                ? approveReady ? 'Every rack has its current version approved without errors.' : 'Approved requires each rack\'s current version to be approved and error-free. The server will reject this until then.'
                : 'Project status is visible to the whole team.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-status-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => statusPending && setStatus.mutate({ id: project.id, data: { expectedRevision: project.revision, status: statusPending } }, {
                onSuccess: (p) => { qc.setQueryData(getGetProjectQueryKey(p.id), p); qc.invalidateQueries({ queryKey: getListProjectsQueryKey() }); toast({ title: `Status: ${STATUS_LABEL[p.status]}` }); },
                onError: (e) => conflictToast(e, 'Status change'),
                onSettled: () => setStatusPending(null),
              })}
              data-testid="button-status-confirm"
            >Set status</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function rackBadges(r: SavedRack) {
  const errs = r.current.findings.filter((f) => f.severity === 'error').length;
  const warns = r.current.findings.length - errs;
  return (
    <div className="flex flex-wrap gap-1">
      <Tag tone="muted">v{r.currentVersion}</Tag>
      {r.approvedVersion != null && (r.approvedVersion === r.currentVersion
        ? <Tag tone="ok"><Lock className="h-2.5 w-2.5" /> Approved</Tag>
        : <Tag tone="warn" title={`Approved v${r.approvedVersion} is preserved`}>As-built · approved v{r.approvedVersion}</Tag>)}
      {r.current.unverifiedDraft && <Tag tone="warn">Unverified draft</Tag>}
      {errs > 0 && <Tag tone="bad">{errs} error{errs === 1 ? '' : 's'}</Tag>}
      {warns > 0 && <Tag tone="warn">{warns} warning{warns === 1 ? '' : 's'}</Tag>}
    </div>
  );
}

function RackCard({ rack, projectId, focused, onFocus }: { rack: SavedRack; projectId: string; focused: boolean; onFocus: () => void }) {
  const doc = fromApiDoc(rack.current.doc);
  const t = rack.current.totals;
  return (
    <div className={cn('shrink-0 w-[230px] rounded-lg border bg-card p-3 flex flex-col gap-2 transition-shadow', focused ? 'ring-2 ring-primary shadow-md' : 'hover:shadow-md')} data-testid={`card-rack-${rack.id}`}>
      <button onClick={onFocus} className="text-left" aria-pressed={focused} data-testid={`button-focus-rack-${rack.id}`}>
        <div className="font-medium text-[13.5px] truncate">{doc.rack.name}</div>
        <div className="text-[11px] text-muted-foreground font-mono">{doc.rack.heightU}U · {doc.rack.depthIn}" · {doc.devices.length} items</div>
      </button>
      <button onClick={onFocus} className="self-center" aria-label={`Focus ${doc.rack.name}`} data-testid={`button-focus-elevation-${rack.id}`}>
        <RackMini doc={doc} snapshots={rack.current.deviceSnapshots} uPx={Math.max(4, Math.min(8, Math.floor(300 / doc.rack.heightU)))} width={150} />
      </button>
      {rackBadges(rack)}
      <div className="text-[11px] font-mono tnum text-muted-foreground leading-snug">
        {t.knownRu}U{t.unknownRu ? ` +${t.unknownRu}?` : ''} · {t.knownWatts}W{t.unknownWatts ? ` +${t.unknownWatts}?` : ''} · {t.knownWeightLb}lb{t.unknownWeight ? ` +${t.unknownWeight}?` : ''}
      </div>
      <Link href={`/projects/${projectId}/racks/${rack.id}`} className="h-8 rounded-[8px] btn-primary text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5" data-testid={`link-open-rack-${rack.id}`}>
        <SquarePen className="h-3.5 w-3.5" /> Open in editor
      </Link>
    </div>
  );
}

function FocusedRack({ rack, projectId }: { rack: SavedRack; projectId: string }) {
  const v = rack.current;
  const unresolved = v.deviceSnapshots.filter((s) => s.missing || s.archived);
  return (
    <div className="mt-3 rounded-lg border bg-card p-4" data-testid="panel-focused-rack">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-semibold">{v.doc.rack.name}</div>
          <div className="text-[11.5px] text-muted-foreground">v{v.version} saved {fmtWhen(v.createdAt)} by {v.actorEmail} ({v.source === 'ai' ? 'AI' : 'person'})</div>
        </div>
        <Link href={`/projects/${projectId}/racks/${rack.id}`} className="h-8 px-3 rounded-md border text-[12.5px] inline-flex items-center gap-1.5 hover:bg-muted" data-testid="link-focused-open"><SquarePen className="h-3.5 w-3.5" /> Edit this rack</Link>
      </div>
      <TotalsGrid className="mt-3" totals={v.totals} poe={poeBudget(v)} capacityU={v.doc.rack.heightU} />
      {v.findings.length > 0 && (
        <ul className="mt-3 space-y-1 text-[12px]">
          {v.findings.map((f, i) => (
            <li key={i} className={cn('flex gap-2', f.severity === 'error' ? 'text-destructive' : 'text-[hsl(32_80%_34%)] dark:text-[hsl(38_90%_62%)]')}><span className="font-mono uppercase text-[10.5px] mt-[2px]">{f.severity}</span>{f.message}</li>
          ))}
        </ul>
      )}
      {unresolved.length > 0 && <p className="mt-3 text-[11.5px] text-muted-foreground">{unresolved.length} device{unresolved.length === 1 ? '' : 's'} shown from this version's saved snapshot because the library record is archived or missing.</p>}
    </div>
  );
}
