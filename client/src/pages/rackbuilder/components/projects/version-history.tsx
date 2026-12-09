import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Eye, History, Lock, RotateCcw } from 'lucide-react';
import {
  getGetRackVersionQueryKey, getListRackVersionsQueryKey, useGetRackVersion, useListRackVersions, useRestoreRackVersion,
  type SavedRack,
} from '@/pages/rackbuilder/api';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useToast } from '@/hooks/use-toast';
import { errMessage, fmtWhen, fromApiDoc, httpStatus, poeBudget } from '@/pages/rackbuilder/lib/projects/adapters';
import { cn } from '@/lib/utils';
import { ErrorBox, RackMini, SkeletonRows, Tag, TotalsGrid } from './bits';

interface Props {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  rackId: string;
  currentVersion: number;
  approvedVersion: number | null;
  dirty: boolean;
  /** Called with the new head after a successful restore. */
  onRestored: (r: SavedRack) => void;
  /** Called on 409 so the page can refresh its view of the head. */
  onConflict: () => void;
}

export function VersionHistory(p: Props) {
  const list = useListRackVersions(p.rackId, { query: { enabled: p.open && !!p.rackId, queryKey: getListRackVersionsQueryKey(p.rackId) } });
  const [viewing, setViewing] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const restore = useRestoreRackVersion();
  const qc = useQueryClient();
  const { toast } = useToast();
  const versions = [...(list.data ?? [])].sort((a, b) => b.version - a.version);

  const doRestore = (version: number) => {
    const rackAtCall = p.rackId;
    restore.mutate({ id: rackAtCall, data: { version, expectedVersion: p.currentVersion } }, {
      onSuccess: (r) => {
        qc.invalidateQueries({ queryKey: getListRackVersionsQueryKey(rackAtCall) });
        if (rackAtCall !== p.rackId) return;
        toast({ title: `Restored v${version}`, description: `Saved as new version v${r.currentVersion}. Earlier versions are unchanged.` });
        setViewing(null);
        p.onRestored(r);
      },
      onError: (e) => {
        if (httpStatus(e) === 409) {
          toast({ title: 'Restore not applied', description: 'Someone saved a newer version first. Reloaded history; nothing was overwritten.', variant: 'destructive' });
          qc.invalidateQueries({ queryKey: getListRackVersionsQueryKey(rackAtCall) });
          p.onConflict();
        } else toast({ title: 'Restore failed', description: errMessage(e), variant: 'destructive' });
      },
      onSettled: () => setConfirm(null),
    });
  };

  return (
    <>
      <Sheet open={p.open} onOpenChange={p.onOpenChange}>
        <SheetContent side="right" className="w-[380px] sm:max-w-[420px] p-0 flex flex-col">
          <SheetHeader className="px-4 pt-4 pb-3 border-b">
            <SheetTitle className="flex items-center gap-2"><History className="h-4 w-4" /> Version history</SheetTitle>
            <SheetDescription>Every save is an immutable snapshot. Restoring creates a new version; nothing is deleted.</SheetDescription>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
            {list.isLoading ? <SkeletonRows n={5} /> : list.isError ? <ErrorBox message={`History could not load: ${errMessage(list.error)}`} onRetry={() => list.refetch()} /> : versions.length === 0 ? (
              <p className="text-[12.5px] text-muted-foreground p-3">No versions returned.</p>
            ) : versions.map((v) => {
              const errs = v.findings.filter((f) => f.severity === 'error').length;
              const isHead = v.version === p.currentVersion;
              return (
                <div key={v.id} className={cn('rounded-md border bg-card px-3 py-2', isHead && 'border-primary/50')} data-testid={`row-version-${v.version}`}>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-mono font-semibold text-[13px]">v{v.version}</span>
                    {isHead && <Tag tone="primary">Current</Tag>}
                    {v.approved && <Tag tone="ok"><Lock className="h-2.5 w-2.5" /> Approved{v.version === p.approvedVersion ? '' : ' (earlier)'}</Tag>}
                    {p.approvedVersion != null && v.version > p.approvedVersion && <Tag tone="warn">As-built</Tag>}
                    {v.unverifiedDraft && <Tag tone="warn">Unverified</Tag>}
                    {errs > 0 && <Tag tone="bad">{errs} err</Tag>}
                  </div>
                  <div className="mt-1 text-[11.5px] text-muted-foreground">
                    {fmtWhen(v.createdAt)} · <span className="text-foreground/80">{v.actorEmail || v.actorId}</span> · {v.source === 'ai' ? 'AI' : 'person'}
                  </div>
                  {v.approvedAt && <div className="text-[11px] text-muted-foreground">Approved {fmtWhen(v.approvedAt)}{v.approvedById ? ` by ${v.approvedById}` : ''}</div>}
                  <div className="mt-1.5 flex gap-1.5">
                    <button onClick={() => setViewing(v.version)} className="h-7 px-2 rounded border text-[11.5px] inline-flex items-center gap-1 hover:bg-muted" data-testid={`button-view-version-${v.version}`}><Eye className="h-3 w-3" /> View</button>
                    {!isHead && <button onClick={() => setConfirm(v.version)} disabled={restore.isPending} className="h-7 px-2 rounded border text-[11.5px] inline-flex items-center gap-1 hover:bg-muted disabled:opacity-40" data-testid={`button-restore-version-${v.version}`}><RotateCcw className="h-3 w-3" /> Restore</button>}
                  </div>
                </div>
              );
            })}
          </div>
        </SheetContent>
      </Sheet>

      <VersionViewer rackId={p.rackId} version={viewing} onClose={() => setViewing(null)} isHead={(viewing ?? -1) === p.currentVersion} onRestore={(v) => setConfirm(v)} />

      <AlertDialog open={confirm != null} onOpenChange={(o) => !o && !restore.isPending && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore v{confirm} as a new version?</AlertDialogTitle>
            <AlertDialogDescription>
              The server copies v{confirm} into a new version after v{p.currentVersion}. No history is removed.
              {p.approvedVersion != null && ` Approved v${p.approvedVersion} stays approved; the restored copy is an as-built change and admins are notified.`}
              {p.dirty && ' You have unsaved edits in the editor. They will be replaced in the editor; a recovery copy stays in this browser under the current version.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={restore.isPending} data-testid="button-restore-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); if (confirm != null) doRestore(confirm); }} disabled={restore.isPending} data-testid="button-restore-confirm">
              {restore.isPending ? 'Restoring...' : p.dirty ? 'Discard edits and restore' : 'Restore'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export function VersionViewer({ rackId, version, onClose, isHead, onRestore }: { rackId: string; version: number | null; onClose: () => void; isHead: boolean; onRestore: (v: number) => void }) {
  const open = version != null;
  const q = useGetRackVersion(rackId, version ?? 0, { query: { enabled: open, queryKey: getGetRackVersionQueryKey(rackId, version ?? 0) } });
  const v = q.data && q.data.version === version ? q.data : undefined;
  const doc = v ? fromApiDoc(v.doc) : null;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-4xl max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Snapshot v{version} {v?.approved && <Tag tone="ok"><Lock className="h-2.5 w-2.5" /> Approved</Tag>}</DialogTitle>
          <DialogDescription>{v ? `Saved ${fmtWhen(v.createdAt)} by ${v.actorEmail || v.actorId} (${v.source === 'ai' ? 'AI' : 'person'}). Read-only.` : 'Loading snapshot...'}</DialogDescription>
        </DialogHeader>
        {q.isError ? <ErrorBox message={`Snapshot could not load: ${errMessage(q.error)}`} onRetry={() => q.refetch()} /> : !v || !doc ? <SkeletonRows n={3} /> : (
          <div className="grid md:grid-cols-[auto_1fr] gap-4">
            <RackMini doc={doc} snapshots={v.deviceSnapshots} uPx={Math.max(5, Math.min(12, Math.floor(480 / doc.rack.heightU)))} width={190} />
            <div className="min-w-0 space-y-3">
              <div className="text-[13px]"><b>{doc.rack.name}</b> <span className="text-muted-foreground font-mono text-[12px]">{doc.rack.heightU}U · {doc.rack.depthIn}" · {doc.rack.type}</span></div>
              <TotalsGrid totals={v.totals} poe={poeBudget(v)} capacityU={doc.rack.heightU} className="md:grid-cols-3" />
              {v.findings.length > 0 && (
                <ul className="space-y-1 text-[12px]">
                  {v.findings.map((f, i) => <li key={i} className={f.severity === 'error' ? 'text-destructive' : 'text-[hsl(32_80%_34%)] dark:text-[hsl(38_90%_62%)]'}><span className="font-mono text-[10.5px] uppercase mr-1.5">{f.severity}</span>{f.message}</li>)}
                </ul>
              )}
              <div className="rounded-md border overflow-hidden text-[12px]">
                {doc.devices.length === 0 ? <p className="p-3 text-muted-foreground">Empty rack.</p> : [...doc.devices].sort((a, b) => b.uBottom - a.uBottom).map((d) => {
                  const s = v.deviceSnapshots.find((x) => x.id === d.modelId);
                  return (
                    <div key={d.id} className="flex items-center gap-2 px-3 py-1.5 border-b last:border-b-0">
                      <span className="font-mono w-10 text-muted-foreground">U{d.uBottom}</span>
                      <span className="flex-1 min-w-0 truncate">{d.name}<span className="text-muted-foreground"> · {s ? `${s.manufacturer ?? ''} ${s.model}`.trim() : d.modelId}</span></span>
                      {s?.missing && <Tag tone="bad">Unresolved ID</Tag>}
                      {s?.archived && <Tag tone="warn">Archived</Tag>}
                      {s && !s.verified && !s.missing && <Tag>Unverified spec</Tag>}
                    </div>
                  );
                })}
              </div>
              {!isHead && version != null && (
                <div className="flex justify-end">
                  <button onClick={() => onRestore(version)} className="h-8 px-3 rounded-[8px] btn-primary text-[12.5px] font-medium inline-flex items-center gap-1.5" data-testid="button-viewer-restore"><RotateCcw className="h-3.5 w-3.5" /> Restore this version</button>
                </div>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
