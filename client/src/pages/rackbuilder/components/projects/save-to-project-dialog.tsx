import { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import {
  getListProjectsQueryKey, useCreateProject, useCreateProjectRack, useListProjects, type Project,
} from '@/pages/rackbuilder/api';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { errMessage, httpStatus, toApiDoc } from '@/pages/rackbuilder/lib/projects/adapters';
import type { RackDoc } from '@/pages/rackbuilder/lib/rack/types';
import { cn } from '@/lib/utils';
import { Field, StatusBadge, inputCls } from './bits';

interface Props {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  doc: RackDoc;
  errors: number;
  excluded: number;
}

/** Files the browser draft into a project as a new rack. The local draft itself is left untouched. */
export function SaveToProjectDialog({ open, onOpenChange, doc, errors, excluded }: Props) {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [q, setQ] = useState('');
  const [pick, setPick] = useState<string | null>(null);
  const [np, setNp] = useState({ name: '', clientName: '', jobAddress: '', dtoolsProjectNumber: '' });
  const [unverifiedOk, setUnverifiedOk] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [createdProject, setCreatedProject] = useState<Project | null>(null);
  const list = useListProjects({ q: q.trim() || undefined });
  const createP = useCreateProject();
  const createR = useCreateProjectRack();
  const needsUnverified = errors > 0 || excluded > 0 || !!doc.isSample;

  useEffect(() => {
    if (open) { setErr(null); setUnverifiedOk(false); setCreatedProject(null); setPick(null); }
  }, [open]);

  const busy = createP.isPending || createR.isPending;
  const newValid = np.name.trim() && np.clientName.trim() && np.jobAddress.trim();

  const addRack = (projectId: string, unverified: boolean) => {
    createR.mutate({ id: projectId, data: { expectedVersion: 0, doc: toApiDoc(doc), unverifiedDraft: unverified } }, {
      onSuccess: (r) => {
        qc.invalidateQueries({ queryKey: getListProjectsQueryKey() });
        toast({ title: 'Saved to project', description: `Version 1${unverified ? ' (unverified draft)' : ''}. Your browser draft is unchanged.` });
        onOpenChange(false);
        setLocation(`/projects/${projectId}/racks/${r.id}`);
      },
      onError: (e) => {
        if ((httpStatus(e) === 400 || httpStatus(e) === 422) && !unverified) setErr(`The server rejected this rack: ${errMessage(e)}. Tick "save as unverified draft" to file it with its current issues.`);
        else setErr(errMessage(e));
      },
    });
  };

  const submit = () => {
    setErr(null);
    if (needsUnverified && !unverifiedOk) { setErr('Confirm saving as an unverified draft first.'); return; }
    const unv = needsUnverified || unverifiedOk;
    if (mode === 'existing') {
      if (!pick) { setErr('Choose a project.'); return; }
      addRack(pick, unv);
    } else if (createdProject) {
      addRack(createdProject.id, unv);
    } else {
      if (!newValid) { setErr('Project name, client and job address are required.'); return; }
      createP.mutate({ data: { name: np.name.trim(), clientName: np.clientName.trim(), jobAddress: np.jobAddress.trim(), dtoolsProjectNumber: np.dtoolsProjectNumber.trim() || null } }, {
        onSuccess: (p) => { setCreatedProject(p); qc.invalidateQueries({ queryKey: getListProjectsQueryKey() }); addRack(p.id, unv); },
        onError: (e) => setErr(`Project not created: ${errMessage(e)}`),
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Save "{doc.rack.name}" to a project</DialogTitle>
          <DialogDescription>Creates a new rack with version 1 on the server. The draft in this browser stays as it is.</DialogDescription>
        </DialogHeader>
        <div className="inline-flex rounded-md border bg-muted/50 p-0.5 text-[12px] w-fit" role="tablist">
          {(['existing', 'new'] as const).map((m) => (
            <button key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)} disabled={!!createdProject} className={cn('h-7 px-2.5 rounded', mode === m ? 'bg-card shadow-sm font-medium' : 'text-muted-foreground')} data-testid={`tab-save-${m}`}>
              {m === 'existing' ? 'Existing project' : 'New project'}
            </button>
          ))}
        </div>
        {mode === 'existing' ? (
          <div className="space-y-2">
            <input type="search" className={inputCls} placeholder="Search projects" value={q} onChange={(e) => setQ(e.target.value)} data-testid="input-save-search" />
            <div className="max-h-56 overflow-y-auto rounded-md border divide-y">
              {list.isLoading ? <div className="p-3 text-[12px] text-muted-foreground">Loading projects...</div>
                : list.isError ? <div className="p-3 text-[12px] text-destructive">Projects could not load. <button className="underline" onClick={() => list.refetch()}>Retry</button></div>
                : !list.data?.length ? <div className="p-3 text-[12px] text-muted-foreground">No projects found. Switch to "New project".</div>
                : list.data.map((p) => (
                  <button key={p.id} onClick={() => setPick(p.id)} className={cn('w-full text-left px-3 py-2 flex items-center gap-2', pick === p.id ? 'bg-accent' : 'hover:bg-muted')} data-testid={`option-project-${p.id}`}>
                    <span className="flex-1 min-w-0"><span className="block text-[13px] font-medium truncate">{p.name}</span><span className="block text-[11px] text-muted-foreground truncate">{p.clientName} · {p.racks.length} rack{p.racks.length === 1 ? '' : 's'}</span></span>
                    <StatusBadge status={p.status} />
                  </button>
                ))}
            </div>
          </div>
        ) : createdProject ? (
          <p className="text-[12.5px] rounded-md border bg-muted/50 px-3 py-2">Project "{createdProject.name}" was created. Adding the rack again will use it.</p>
        ) : (
          <div className="grid gap-2.5">
            <Field label="Project name"><input className={inputCls} value={np.name} onChange={(e) => setNp({ ...np, name: e.target.value })} maxLength={200} data-testid="input-new-project-name" /></Field>
            <div className="grid sm:grid-cols-2 gap-2.5">
              <Field label="Client"><input className={inputCls} value={np.clientName} onChange={(e) => setNp({ ...np, clientName: e.target.value })} maxLength={200} data-testid="input-new-project-client" /></Field>
              <Field label="D-Tools number" hint="Optional"><input className={`${inputCls} font-mono`} value={np.dtoolsProjectNumber} onChange={(e) => setNp({ ...np, dtoolsProjectNumber: e.target.value })} maxLength={100} data-testid="input-new-project-dtools" /></Field>
            </div>
            <Field label="Job address"><input className={inputCls} value={np.jobAddress} onChange={(e) => setNp({ ...np, jobAddress: e.target.value })} maxLength={500} data-testid="input-new-project-address" /></Field>
          </div>
        )}
        {needsUnverified && (
          <label className="flex gap-2 items-start rounded-md border border-[hsl(var(--warn)/.6)] bg-[hsl(var(--warn)/.1)] px-3 py-2 text-[12px]">
            <input type="checkbox" checked={unverifiedOk} onChange={(e) => setUnverifiedOk(e.target.checked)} className="mt-0.5" data-testid="checkbox-unverified" />
            <span>
              <b>Save as explicit unverified draft.</b>{' '}
              {[errors ? `${errors} validation error${errors === 1 ? '' : 's'}` : '', excluded ? `${excluded} placement${excluded === 1 ? '' : 's'} with legacy or unknown IDs` : '', doc.isSample ? 'this is the legacy sample rack' : ''].filter(Boolean).join(', ')}.
              {' '}Placements are kept exactly as-is and not matched to library devices. Unverified drafts cannot be approved.
            </span>
          </label>
        )}
        {err && <p className="text-[12px] text-destructive" role="alert" data-testid="text-save-project-error">{err}</p>}
        <div className="flex justify-end gap-2">
          <button onClick={() => onOpenChange(false)} disabled={busy} className="h-8 px-3 rounded-md border text-[12.5px]" data-testid="button-save-project-cancel">Cancel</button>
          <button onClick={submit} disabled={busy} className="h-8 px-3 rounded-[8px] btn-primary text-[12.5px] font-medium disabled:opacity-50" data-testid="button-save-project-confirm">
            {busy ? 'Saving...' : mode === 'new' && !createdProject ? 'Create project and save rack' : 'Save rack to project'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
