import { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { Archive, LayoutTemplate, Pencil, Play, Plus, RotateCcw, Save } from 'lucide-react';
import type { SavedRack } from '@/pages/rackbuilder/api';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { RackPreview } from '@/pages/rackbuilder/components/proposal/rack-preview';
import { PreviewReview } from '@/pages/rackbuilder/components/standards/preview-review';
import { ProjectSelect, RackPicker, fieldCls, useActiveProjects } from '@/pages/rackbuilder/components/standards/rack-picker';
import { useToast } from '@/hooks/use-toast';
import { useMe } from '@/pages/rackbuilder/lib/auth';
import { errMessage, fmtWhen, httpStatus } from '@/pages/rackbuilder/lib/projects/adapters';
import {
  useAcceptPlan, useDeleteTemplate, useSaveTemplate, useStandards, useTemplatePreview, useTemplates, useUpdateStandards,
  type LayoutPreview, type RackTemplate,
} from '@/pages/rackbuilder/lib/standards-api';

const btn = 'h-9 px-3 rounded-[8px] text-[13px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50';
const parseNums = (s: string) => s.split(/[,\s]+/).filter(Boolean).map(Number).filter((n) => Number.isInteger(n) && n > 0);
const parseList = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

export default function StandardsPage() {
  const me = useMe();
  const isAdmin = me.role === 'admin';
  const [editing, setEditing] = useState<RackTemplate | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [applying, setApplying] = useState<RackTemplate | null>(null);
  const [removing, setRemoving] = useState<RackTemplate | null>(null);
  const templates = useTemplates();
  const del = useDeleteTemplate();
  const { toast } = useToast();

  return (
    <div>
      <div className="flex flex-wrap items-end gap-3 justify-between">
        <div>
          <p className="page-eyebrow">Standards</p>
          <h1 className="page-title mt-1">How this team builds a rack</h1>
          <p className="mt-1 text-sm text-muted-foreground max-w-xl">Shared rules every layout preview follows, and templates to start new racks from. {isAdmin ? 'You can change both.' : 'Admins maintain these; you can apply templates.'}</p>
        </div>
        {isAdmin && <button onClick={() => { setEditing(null); setFormOpen(true); }} className={`${btn} btn-primary`} data-testid="button-new-template"><Plus className="h-4 w-4" /> Template from saved rack</button>}
      </div>

      <StandardsCard isAdmin={isAdmin} />

      <h2 className="mt-8 text-[15px] font-semibold">Templates</h2>
      <div className="mt-2 list-surface border overflow-hidden">
        {templates.isLoading ? (
          <div className="divide-y">{[0, 1, 2].map((i) => <div key={i} className="h-16 px-4 flex items-center"><div className="h-4 w-56 rounded bg-muted skeleton-shimmer" /></div>)}</div>
        ) : templates.isError ? (
          <div className="py-12 text-center" role="alert">
            <p className="font-medium">Templates did not load.</p><p className="text-sm text-muted-foreground mt-1">{errMessage(templates.error)}</p>
            <button onClick={() => templates.refetch()} className={`${btn} btn-plain mt-4`} data-testid="button-retry-templates"><RotateCcw className="h-4 w-4" /> Retry</button>
          </div>
        ) : (templates.data ?? []).length === 0 ? (
          <div className="py-14 text-center m-3 empty-state px-6">
            <LayoutTemplate className="mx-auto h-5 w-5 mb-3" />
            <p className="font-medium">No templates yet.</p>
            <p className="text-sm text-muted-foreground mt-1">{isAdmin ? 'Save a finished rack as a template so the team can start from it.' : 'An admin has not published a template.'}</p>
          </div>
        ) : (
          <ul className="divide-y">
            {templates.data!.map((t) => (
              <li key={t.id} className="px-4 py-3 flex flex-wrap items-center gap-3" data-testid={`row-template-${t.id}`}>
                <div className="min-w-0 flex-1">
                  <div className="font-medium" data-testid={`text-template-name-${t.id}`}>{t.name}</div>
                  <div className="text-[12.5px] text-muted-foreground truncate">{t.description || 'No description'}</div>
                </div>
                <span className="font-mono tnum text-[12px] text-muted-foreground">{t.doc.rack.heightU}U / {t.doc.devices.length} devices / {fmtWhen(t.updatedAt)}</span>
                <button onClick={() => setApplying(t)} className={`${btn} btn-plain`} data-testid={`button-apply-template-${t.id}`}><Play className="h-3.5 w-3.5" /> Apply</button>
                {isAdmin && <>
                  <button onClick={() => { setEditing(t); setFormOpen(true); }} aria-label="Edit" className="h-8 w-8 inline-flex items-center justify-center rounded hover:bg-muted" data-testid={`button-edit-template-${t.id}`}><Pencil className="h-3.5 w-3.5" /></button>
                  <button onClick={() => setRemoving(t)} aria-label="Archive" className="h-8 w-8 inline-flex items-center justify-center rounded hover:bg-destructive/10 hover:text-destructive" data-testid={`button-archive-template-${t.id}`}><Archive className="h-3.5 w-3.5" /></button>
                </>}
              </li>
            ))}
          </ul>
        )}
      </div>

      {isAdmin && <TemplateFormDialog open={formOpen} onOpenChange={setFormOpen} template={editing} />}
      <ApplyTemplateDialog template={applying} onClose={() => setApplying(null)} />
      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>It is hidden from the list and cannot seed new previews. The record is kept, and racks already created from it are not affected.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-archive-template">Cancel</AlertDialogCancel>
            <AlertDialogAction data-testid="button-confirm-archive-template" onClick={() => removing && del.mutate(removing.id, {
              onSuccess: () => { toast({ title: 'Template archived' }); setRemoving(null); },
              onError: (e) => toast({ title: 'Not archived', description: errMessage(e), variant: 'destructive' }),
            })}>Archive</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function StandardsCard({ isAdmin }: { isAdmin: boolean }) {
  const q = useStandards();
  const upd = useUpdateStandards();
  const { toast } = useToast();
  const [gap, setGap] = useState('0');
  const [reserved, setReserved] = useState('');
  const [groups, setGroups] = useState('');
  const [heavy, setHeavy] = useState(true);
  const s = q.data;
  useEffect(() => {
    if (!s) return;
    setGap(String(s.ventilationGapU)); setReserved(s.reservedU.join(', ')); setGroups(s.groupOrder.join(', ')); setHeavy(s.heavyLow);
  }, [s]);

  if (q.isLoading) return <div className="mt-5 list-surface border p-5"><div className="h-4 w-72 rounded bg-muted skeleton-shimmer" /><div className="mt-3 h-9 rounded bg-muted skeleton-shimmer" /></div>;
  if (q.isError || !s) return (
    <div className="mt-5 list-surface border p-5" role="alert">
      <p className="font-medium">Team standards did not load.</p><p className="text-sm text-muted-foreground">{errMessage(q.error)}</p>
      <button onClick={() => q.refetch()} className={`${btn} btn-plain mt-3`} data-testid="button-retry-standards"><RotateCcw className="h-4 w-4" /> Retry</button>
    </div>
  );
  const save = () => upd.mutate({ expectedRevision: s.revision, ventilationGapU: Math.max(0, Math.floor(Number(gap) || 0)), reservedU: parseNums(reserved), groupOrder: parseList(groups), heavyLow: heavy }, {
    onSuccess: () => toast({ title: 'Standards saved', description: 'New previews use these rules.' }),
    onError: (e) => {
      if (httpStatus(e) === 409) { q.refetch(); toast({ title: 'Someone else changed the standards', description: 'Reloaded the latest. Review and save again.', variant: 'destructive' }); }
      else toast({ title: 'Not saved', description: errMessage(e), variant: 'destructive' });
    },
  });
  const ro = !isAdmin;
  return (
    <section className="mt-5 list-surface border p-5" data-testid="section-standards">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold">Team standards</h2>
        <span className="font-mono text-[11.5px] text-muted-foreground" data-testid="text-standards-revision">rev {s.revision} / {fmtWhen(s.updatedAt)}</span>
      </div>
      <div className="mt-4 grid md:grid-cols-4 gap-3">
        <label className="text-[12px] font-medium space-y-1"><span>Ventilation gap (U)</span><input type="number" min={0} value={gap} disabled={ro} onChange={(e) => setGap(e.target.value)} className={fieldCls} data-testid="input-vent-gap" /></label>
        <label className="text-[12px] font-medium space-y-1"><span>Reserved U positions</span><input value={reserved} disabled={ro} onChange={(e) => setReserved(e.target.value)} placeholder="e.g. 1, 42" className={fieldCls} data-testid="input-reserved-u" /></label>
        <label className="text-[12px] font-medium space-y-1 md:col-span-2"><span>Group order, top to bottom</span><input value={groups} disabled={ro} onChange={(e) => setGroups(e.target.value)} placeholder="Network, Video, Audio, Power" className={fieldCls} data-testid="input-group-order" /></label>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3 justify-between">
        <label className="text-[13px] inline-flex items-center gap-2"><input type="checkbox" checked={heavy} disabled={ro} onChange={(e) => setHeavy(e.target.checked)} data-testid="checkbox-heavy-low" /> Keep heavy equipment low</label>
        {isAdmin && <button onClick={save} disabled={upd.isPending} className={`${btn} btn-primary`} data-testid="button-save-standards"><Save className="h-4 w-4" /> {upd.isPending ? 'Saving' : 'Save standards'}</button>}
      </div>
    </section>
  );
}

function TemplateFormDialog({ open, onOpenChange, template }: { open: boolean; onOpenChange: (o: boolean) => void; template: RackTemplate | null }) {
  const { projects, isLoading } = useActiveProjects();
  const save = useSaveTemplate();
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [pid, setPid] = useState('');
  const [rack, setRack] = useState<SavedRack | null>(null);
  useEffect(() => {
    if (!open) return;
    setName(template?.name ?? ''); setDesc(template?.description ?? ''); setPid(''); setRack(null);
  }, [open, template]);
  const doc = rack?.current.doc ?? template?.doc;
  const submit = () => {
    if (!doc || !name.trim()) return;
    save.mutate({ id: template?.id, data: { name: name.trim(), description: desc.trim(), doc } }, {
      onSuccess: () => { toast({ title: template ? 'Template updated' : 'Template saved' }); onOpenChange(false); },
      onError: (e) => toast({ title: 'Not saved', description: errMessage(e), variant: 'destructive' }),
    });
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{template ? 'Edit template' : 'Save a rack as a template'}</DialogTitle>
          <DialogDescription>{template ? 'Rename it, or replace its layout with a saved rack.' : 'Pick a saved rack. Its layout becomes the starting point.'}</DialogDescription>
        </DialogHeader>
        <div className="grid md:grid-cols-[1fr_auto] gap-4">
          <div className="space-y-3">
            <label className="block text-[12px] font-medium space-y-1"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} className={fieldCls} data-testid="input-template-name" /></label>
            <label className="block text-[12px] font-medium space-y-1"><span>Description</span><textarea value={desc} onChange={(e) => setDesc(e.target.value)} rows={3} className={`${fieldCls} h-auto py-2`} data-testid="input-template-description" /></label>
            <div className="text-[12px] font-medium space-y-1"><span>{template ? 'Replace layout from (optional)' : 'Source rack'}</span>
              {isLoading ? <div className="h-9 rounded bg-muted skeleton-shimmer" /> : <RackPicker projects={projects} projectId={pid} rackId={rack?.id ?? ''} onProject={setPid} onRack={setRack} />}
            </div>
          </div>
          <div className="hidden md:block w-[200px]">{doc ? <RackPreview doc={doc} snapshots={rack?.current.deviceSnapshots} uPx={9} /> : <div className="h-full min-h-40 empty-state" />}</div>
        </div>
        <DialogFooter>
          <button onClick={() => onOpenChange(false)} className={`${btn} btn-plain`} data-testid="button-cancel-template">Cancel</button>
          <button onClick={submit} disabled={!doc || !name.trim() || save.isPending} className={`${btn} btn-primary`} data-testid="button-save-template">{save.isPending ? 'Saving' : 'Save template'}</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ApplyTemplateDialog({ template, onClose }: { template: RackTemplate | null; onClose: () => void }) {
  const { projects, isLoading } = useActiveProjects();
  const previewM = useTemplatePreview();
  const create = useAcceptPlan();
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const [pid, setPid] = useState('');
  const [name, setName] = useState('');
  const [preview, setPreview] = useState<LayoutPreview | null>(null);
  useEffect(() => { if (template) { setPid(''); setName(template.name); setPreview(null); } }, [template]);

  const runPreview = () => template && previewM.mutate({ templateId: template.id, name: name.trim() || undefined }, {
    onSuccess: setPreview, onError: (e) => toast({ title: 'Preview failed', description: errMessage(e), variant: 'destructive' }),
  });
  const accept = () => preview && pid && create.mutate({ planId: preview.planId, data: { projectId: pid, expectedVersion: 0, unverifiedDraft: !preview.valid } }, {
    onSuccess: (r) => { toast({ title: 'Rack created from template', description: preview.unplaced.length ? 'Unplaced items are waiting in the rack tray.' : undefined }); onClose(); setLocation(`/projects/${pid}/racks/${r.rackId}`); },
    onError: (e) => {
      if (httpStatus(e) === 409) { setPreview(null); toast({ title: 'Preview is stale', description: 'Standards or the template changed. Preview again.', variant: 'destructive' }); }
      else toast({ title: 'Rack not created', description: errMessage(e), variant: 'destructive' });
    },
  });
  return (
    <Dialog open={!!template} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Apply {template?.name}</DialogTitle>
          <DialogDescription>Preview first. Nothing is saved until you create the rack.</DialogDescription>
        </DialogHeader>
        <div className="grid sm:grid-cols-[1fr_1fr_auto] gap-2 items-end">
          <label className="text-[12px] font-medium space-y-1"><span>Project</span>{isLoading ? <div className="h-9 rounded bg-muted skeleton-shimmer" /> : <ProjectSelect projects={projects} value={pid} onChange={setPid} />}</label>
          <label className="text-[12px] font-medium space-y-1"><span>Rack name</span><input value={name} onChange={(e) => { setName(e.target.value); setPreview(null); }} className={fieldCls} data-testid="input-apply-name" /></label>
          <button onClick={runPreview} disabled={previewM.isPending} className={`${btn} btn-plain`} data-testid="button-preview-template">{previewM.isPending ? 'Previewing' : preview ? 'Re-preview' : 'Preview'}</button>
        </div>
        {previewM.isPending && <div className="h-48 rounded-lg bg-muted skeleton-shimmer" />}
        {preview && !previewM.isPending && <PreviewReview preview={preview} />}
        <DialogFooter>
          <button onClick={onClose} className={`${btn} btn-plain`} data-testid="button-cancel-apply">Cancel</button>
          <button onClick={accept} disabled={!preview || !pid || create.isPending} className={`${btn} btn-primary`} data-testid="button-create-from-template">{create.isPending ? 'Creating' : 'Create new rack'}</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
