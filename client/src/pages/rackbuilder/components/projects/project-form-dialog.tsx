import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetProjectQueryKey, getListProjectsQueryKey, useCreateProject, useUpdateProject, type Project,
} from '@/pages/rackbuilder/api';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { errMessage, httpStatus } from '@/pages/rackbuilder/lib/projects/adapters';
import { Field, inputCls } from './bits';

interface Props {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  project?: Project;
  onSaved?: (p: Project) => void;
}

const empty = { name: '', clientName: '', jobAddress: '', dtoolsProjectNumber: '', notes: '' };

export function ProjectFormDialog({ open, onOpenChange, project, onSaved }: Props) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const create = useCreateProject();
  const update = useUpdateProject();
  const [f, setF] = useState(empty);
  const [err, setErr] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErr(null); setConflict(false); setTouched(false);
    setF(project ? {
      name: project.name, clientName: project.clientName, jobAddress: project.jobAddress,
      dtoolsProjectNumber: project.dtoolsProjectNumber ?? '', notes: project.notes,
    } : empty);
    // Only re-init when the dialog opens or a different project is targeted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, project?.id]);

  const missing = { name: !f.name.trim(), clientName: !f.clientName.trim(), jobAddress: !f.jobAddress.trim() };
  const invalid = missing.name || missing.clientName || missing.jobAddress;
  const pending = create.isPending || update.isPending;

  const submit = () => {
    setTouched(true);
    if (invalid || pending) return;
    const body = {
      name: f.name.trim(), clientName: f.clientName.trim(), jobAddress: f.jobAddress.trim(),
      dtoolsProjectNumber: f.dtoolsProjectNumber.trim() || null, notes: f.notes,
    };
    const done = (p: Project) => {
      qc.invalidateQueries({ queryKey: getListProjectsQueryKey() });
      qc.setQueryData(getGetProjectQueryKey(p.id), p);
      toast({ title: project ? 'Project updated' : 'Project created', description: p.name });
      onOpenChange(false);
      onSaved?.(p);
    };
    const fail = (e: unknown) => {
      if (httpStatus(e) === 409) { setConflict(true); setErr('Someone else changed this project since you opened it. Your edits are still in the form.'); }
      else setErr(errMessage(e));
    };
    if (project) update.mutate({ id: project.id, data: { expectedRevision: project.revision, ...body } }, { onSuccess: done, onError: fail });
    else create.mutate({ data: body }, { onSuccess: done, onError: fail });
  };

  const reloadLatest = async () => {
    if (!project) return;
    await qc.invalidateQueries({ queryKey: getGetProjectQueryKey(project.id) });
    setConflict(false);
    setErr('Latest project loaded. Your form text was kept; review and save again to apply it on top of the latest revision.');
  };

  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{project ? 'Edit project details' : 'New project'}</DialogTitle>
          <DialogDescription>{project ? `Revision ${project.revision}. Status is changed separately by an admin.` : 'Racks are added after the project exists.'}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <Field label="Project name" error={touched && missing.name ? 'Required' : undefined}>
            <input className={inputCls} value={f.name} onChange={set('name')} maxLength={200} autoFocus data-testid="input-project-name" />
          </Field>
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Client" error={touched && missing.clientName ? 'Required' : undefined}>
              <input className={inputCls} value={f.clientName} onChange={set('clientName')} maxLength={200} data-testid="input-client-name" />
            </Field>
            <Field label="D-Tools project number" hint="Optional">
              <input className={`${inputCls} font-mono`} value={f.dtoolsProjectNumber} onChange={set('dtoolsProjectNumber')} maxLength={100} data-testid="input-dtools-number" />
            </Field>
          </div>
          <Field label="Job address" error={touched && missing.jobAddress ? 'Required' : undefined}>
            <input className={inputCls} value={f.jobAddress} onChange={set('jobAddress')} maxLength={500} data-testid="input-job-address" />
          </Field>
          <Field label="Notes">
            <textarea className={`${inputCls} h-24 py-1.5 resize-y`} value={f.notes} onChange={set('notes')} maxLength={10000} data-testid="input-project-notes" />
          </Field>
          {err && (
            <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-[12px]" role="alert" data-testid="text-project-form-error">
              {err}
              {conflict && <button type="button" onClick={reloadLatest} className="ml-2 underline font-medium" data-testid="button-project-reload">Load latest revision</button>}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={() => onOpenChange(false)} disabled={pending} className="h-8 px-3 rounded-md border text-[12.5px] hover:bg-muted" data-testid="button-project-cancel">Cancel</button>
            <button type="submit" disabled={pending} className="h-8 px-3 rounded-[8px] btn-primary text-[12.5px] font-medium disabled:opacity-50" data-testid="button-project-submit">
              {pending ? 'Saving...' : project ? 'Save details' : 'Create project'}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
