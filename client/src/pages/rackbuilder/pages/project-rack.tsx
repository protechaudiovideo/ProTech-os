import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, BadgeCheck, CloudUpload, History, Lock, LockOpen } from 'lucide-react';
import {
  getGetProjectQueryKey, getGetSavedRackQueryKey, getListChangeNotificationsQueryKey, getListProjectsQueryKey, getListRackVersionsQueryKey,
  useApproveRack, useGetProject, useGetSavedRack, useSaveRack, type SavedRack,
} from '@/pages/rackbuilder/api';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { ErrorBox, SkeletonRows, Tag } from '@/pages/rackbuilder/components/projects/bits';
import { VersionHistory, VersionViewer } from '@/pages/rackbuilder/components/projects/version-history';
import { LayoutTray } from '@/pages/rackbuilder/components/standards/layout-tray';
import { trayKey } from '@/pages/rackbuilder/lib/standards-api';
import { useToast } from '@/hooks/use-toast';
import { useUnsavedGuard } from '@/pages/rackbuilder/hooks/use-unsaved-guard';
import { useMe } from '@/pages/rackbuilder/lib/auth';
import { docKey, errMessage, fmtWhen, fromApiDoc, httpStatus, toApiDoc } from '@/pages/rackbuilder/lib/projects/adapters';
import { clearRecovery, listRecoveries, readRecovery, writeRecovery, type RecoveryEntry } from '@/pages/rackbuilder/lib/projects/recovery';
import { registerSnapshots, setCapturedScope } from '@/pages/rackbuilder/lib/rack/library';
import type { RackDoc } from '@/pages/rackbuilder/lib/rack/types';
import { cn } from '@/lib/utils';
import Editor, { type EditorStatus } from '@/pages/rackbuilder/pages/editor';

interface Base { version: number; approvedVersion: number | null; doc: RackDoc; unverified: boolean; savedAt: string; actor: string }

const baseFrom = (r: SavedRack): Base => ({
  version: r.currentVersion, approvedVersion: r.approvedVersion, doc: fromApiDoc(r.current.doc),
  unverified: r.current.unverifiedDraft, savedAt: r.current.createdAt, actor: r.current.actorEmail,
});

type SaveUi = { kind: 'idle' } | { kind: 'saving' } | { kind: 'error'; message: string } | { kind: 'conflict'; latest?: number };

export default function ProjectRackPage() {
  const { pid = '', rid = '' } = useParams<{ pid: string; rid: string }>();
  const me = useMe();
  const isAdmin = me.role === 'admin';
  const qc = useQueryClient();
  const { toast } = useToast();
  const rackQ = useGetSavedRack(rid);
  const projectQ = useGetProject(pid);
  const save = useSaveRack();
  const approve = useApproveRack();

  const [base, setBase] = useState<Base | null>(null);
  const [seed, setSeed] = useState<{ doc: RackDoc; nonce: number } | null>(null);
  const [work, setWork] = useState<RackDoc | null>(null);
  const [status, setStatus] = useState<EditorStatus>({ errors: 0, warnings: 0, excluded: 0, pending: true });
  const [saveUi, setSaveUi] = useState<SaveUi>({ kind: 'idle' });
  const [unlocked, setUnlocked] = useState(false);
  const [recovery, setRecovery] = useState<RecoveryEntry | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [unverifiedAsk, setUnverifiedAsk] = useState<null | { reason: string }>(null);
  const [overwriteAsk, setOverwriteAsk] = useState(false);
  const [reloadAsk, setReloadAsk] = useState(false);
  const [approveAsk, setApproveAsk] = useState(false);
  const [viewLatest, setViewLatest] = useState<number | null>(null);

  const ridRef = useRef(rid);
  ridRef.current = rid;
  const initFor = useRef<string | null>(null);

  // Reset when navigating between racks (stale state must not leak across ids).
  useEffect(() => {
    if (initFor.current && initFor.current !== rid) {
      initFor.current = null;
      setBase(null); setSeed(null); setWork(null); setSaveUi({ kind: 'idle' }); setUnlocked(false); setRecovery(null);
    }
  }, [rid]);

  const data = rackQ.data && rackQ.data.id === rid ? rackQ.data : undefined;
  // Captured snapshots of the saved head take precedence over live library records for stored placements.
  const capturedFor = base?.version;
  useMemo(() => { if (data && (capturedFor == null || data.currentVersion === capturedFor)) { registerSnapshots(data.current.deviceSnapshots); setCapturedScope(data.current.deviceSnapshots); } }, [data, capturedFor]);
  useEffect(() => () => setCapturedScope(null), []);

  // Init once per rack id; later refetches never overwrite the working doc.
  useEffect(() => {
    if (!data || initFor.current === rid) return;
    initFor.current = rid;
    const b = baseFrom(data);
    setBase(b);
    setSeed({ doc: b.doc, nonce: Date.now() });
    setWork(b.doc);
    // Recovery copies survive browser Back/reload (which cannot be blocked). Prefer one for the current head; else the newest older one.
    const rec = readRecovery(rid, b.version) ?? listRecoveries(rid).find((x) => x.version < b.version)?.entry ?? null;
    setRecovery(rec && docKey(rec.doc) !== docKey(b.doc) ? rec : null);
  }, [data, rid]);

  const workRef = useRef(work);
  workRef.current = work;
  const dirty = !!(base && work && docKey(work) !== docKey(base.doc));
  useUnsavedGuard(dirty);

  // Browser-only recovery copy, keyed per rack + base version. Never uploaded automatically.
  useEffect(() => {
    if (!base || !work || initFor.current !== rid) return;
    if (dirty) writeRecovery(rid, base.version, work);
    else if (!recovery) clearRecovery(rid, base.version);
  }, [work, base, dirty, rid, recovery]);

  // ProTech OS: Rack Builder "view" access can open racks but not change them.
  const viewOnly = me.role === 'view';
  const locked = viewOnly ? 'View-only access: ask an admin for Rack Builder edit access to change racks.'
    : base?.approvedVersion != null && !unlocked
    ? `Approved v${base.approvedVersion} is locked. Choose "Edit as-built" to record field changes as new versions; the approval is preserved.`
    : null;

  const refreshAround = useCallback(() => {
    qc.invalidateQueries({ queryKey: getGetProjectQueryKey(pid) });
    qc.invalidateQueries({ queryKey: getListProjectsQueryKey() });
    qc.invalidateQueries({ queryKey: getListRackVersionsQueryKey(rid) });
    qc.invalidateQueries({ queryKey: getListChangeNotificationsQueryKey() });
    qc.invalidateQueries({ queryKey: trayKey(rid) });
  }, [qc, pid, rid]);

  const applyServerHead = useCallback((r: SavedRack, opts: { reseed: boolean }) => {
    const b = baseFrom(r);
    qc.setQueryData(getGetSavedRackQueryKey(r.id), r);
    registerSnapshots(r.current.deviceSnapshots); setCapturedScope(r.current.deviceSnapshots);
    setBase(b);
    if (opts.reseed) { setSeed({ doc: b.doc, nonce: Date.now() }); setWork(b.doc); }
    setSaveUi({ kind: 'idle' });
  }, [qc]);

  const doSave = useCallback((unverifiedDraft: boolean, expectedVersion?: number) => {
    if (!base || !work) return;
    const rackAtCall = rid;
    const sent = work;
    const fromVersion = base.version;
    setSaveUi({ kind: 'saving' });
    save.mutate({ id: rackAtCall, data: { expectedVersion: expectedVersion ?? fromVersion, doc: toApiDoc(sent), unverifiedDraft } }, {
      onSuccess: (r) => {
        if (ridRef.current !== rackAtCall) return; // navigated away: ignore stale response
        clearRecovery(rackAtCall, fromVersion);
        const serverDoc = fromApiDoc(r.current.doc);
        // If the user kept editing during the request, keep their newer work; otherwise adopt the server's normalized doc.
        const untouched = workRef.current === sent;
        qc.setQueryData(getGetSavedRackQueryKey(r.id), r);
        registerSnapshots(r.current.deviceSnapshots); setCapturedScope(r.current.deviceSnapshots);
        setBase(baseFrom(r));
        if (untouched && docKey(serverDoc) !== docKey(sent)) { setSeed({ doc: serverDoc, nonce: Date.now() }); setWork(serverDoc); }
        setRecovery(null);
        setSaveUi({ kind: 'idle' });
        refreshAround();
        toast({ title: `Saved v${r.currentVersion}`, description: r.approvedVersion != null ? `As-built change recorded. Approved v${r.approvedVersion} is unchanged; admins are notified.` : unverifiedDraft ? 'Saved as an unverified draft. It cannot be approved until errors are fixed.' : undefined });
      },
      onError: (e) => {
        if (ridRef.current !== rackAtCall) return;
        const st = httpStatus(e);
        if (st === 409) {
          setSaveUi({ kind: 'conflict' });
          rackQ.refetch().then((res) => {
            if (ridRef.current === rackAtCall && res.data) setSaveUi((s) => (s.kind === 'conflict' ? { kind: 'conflict', latest: res.data.currentVersion } : s));
          });
        } else if ((st === 400 || st === 422) && !unverifiedDraft) {
          setSaveUi({ kind: 'error', message: errMessage(e) });
          setUnverifiedAsk({ reason: `The server rejected the rack as-is: ${errMessage(e)}` });
        } else setSaveUi({ kind: 'error', message: errMessage(e) });
      },
    });
  }, [base, work, rid, save, qc, refreshAround, toast, rackQ]);

  const requestSave = useCallback(() => {
    if (!base || !dirty || saveUi.kind === 'saving' || saveUi.kind === 'conflict' || locked) return;
    if (status.errors > 0 || status.excluded > 0) {
      setUnverifiedAsk({ reason: `${status.errors ? `${status.errors} validation error${status.errors === 1 ? '' : 's'}` : ''}${status.errors && status.excluded ? ' and ' : ''}${status.excluded ? `${status.excluded} placement${status.excluded === 1 ? '' : 's'} not in the current library (legacy, archived or unknown IDs)` : ''}.` });
      return;
    }
    doSave(false);
  }, [base, dirty, saveUi.kind, locked, status, doSave]);

  // Ctrl/Cmd+S
  const saveRef = useRef(requestSave);
  saveRef.current = requestSave;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveRef.current(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const current = data?.current;
  const headErrors = current ? current.findings.filter((f) => f.severity === 'error').length : 0;
  const approveBlock = !isAdmin ? 'Admin only'
    : dirty ? 'Save or discard edits first'
    : !base || !current ? 'Loading'
    : current.version !== base.version ? 'Reload the latest version first'
    : base.approvedVersion === base.version ? 'Current version is already approved'
    : current.unverifiedDraft ? 'Unverified drafts cannot be approved'
    : headErrors > 0 ? `${headErrors} validation error${headErrors === 1 ? '' : 's'} on the saved version`
    : null;

  const doApprove = () => {
    if (!base) return;
    const rackAtCall = rid;
    approve.mutate({ id: rackAtCall, data: { expectedVersion: base.version } }, {
      onSuccess: (r) => {
        if (ridRef.current !== rackAtCall) return;
        applyServerHead(r, { reseed: false });
        setUnlocked(false);
        refreshAround();
        toast({ title: `Approved v${r.approvedVersion ?? r.currentVersion}`, description: 'This snapshot is now locked. Later field changes are recorded as as-built versions.' });
      },
      onError: (e) => {
        if (ridRef.current !== rackAtCall) return;
        toast({ title: 'Not approved', description: httpStatus(e) === 409 ? 'The rack changed or has errors on the server. Nothing was changed.' : errMessage(e), variant: 'destructive' });
        rackQ.refetch();
      },
      onSettled: () => setApproveAsk(false),
    });
  };

  const reloadLatest = () => {
    const d = rackQ.data;
    if (!d || d.id !== rid) return;
    // Keep the old recovery copy (keyed to the old version) so the discarded edits stay retrievable from this browser.
    applyServerHead(d, { reseed: true });
    setRecovery(null);
    toast({ title: `Loaded v${d.currentVersion}`, description: base ? `Your unsaved edits remain in browser recovery for v${base.version}.` : undefined });
  };

  if (rackQ.isError && !data) {
    return (
      <div className="min-h-[100dvh] canvas-grid p-6">
        <div className="max-w-xl space-y-3">
          <Link href={`/projects/${pid}`} className="text-[12.5px] text-muted-foreground inline-flex items-center gap-1" data-testid="link-back-project"><ArrowLeft className="h-3.5 w-3.5" /> Project</Link>
          <ErrorBox message={httpStatus(rackQ.error) === 404 ? 'This rack does not exist or you do not have access.' : `Rack could not load: ${errMessage(rackQ.error)}`} onRetry={() => rackQ.refetch()} />
        </div>
      </div>
    );
  }
  if (!base || !seed || !data) {
    return <div className="min-h-[100dvh] bg-background"><div className="h-12 border-b bg-card" /><div className="p-8 max-w-3xl"><SkeletonRows n={3} /></div></div>;
  }

  const projectName = projectQ.data?.name;
  const isAsBuilt = base.approvedVersion != null && base.version > base.approvedVersion;

  const titleSlot = (
    <div className="flex items-center gap-1.5 min-w-0">
      <Link href={`/projects/${pid}`} className="h-7 px-1.5 rounded text-[11.5px] text-muted-foreground hover:bg-muted hover:text-foreground inline-flex items-center gap-1 max-w-[90px] md:max-w-[120px] xl:max-w-[180px] max-md:h-10" title={projectName} data-testid="link-back-project">
        <ArrowLeft className="h-3 w-3 shrink-0" /><span className="truncate">{projectName ?? 'Project'}</span>
      </Link>
      <Tag>v{base.version}</Tag>
      {base.approvedVersion === base.version && <Tag tone="ok"><Lock className="h-2.5 w-2.5" /> Approved</Tag>}
      {isAsBuilt && <Tag tone="warn">As-built · approved v{base.approvedVersion}</Tag>}
      {base.unverified && <Tag tone="warn">Unverified draft</Tag>}
      {base.approvedVersion != null && (
        unlocked
          ? <button onClick={() => setUnlocked(false)} disabled={dirty} title={dirty ? 'Save or discard edits first' : 'Lock again'} className="h-7 px-2 rounded-md border text-[11.5px] inline-flex items-center gap-1 hover:bg-muted disabled:opacity-40" data-testid="button-relock"><LockOpen className="h-3 w-3" /> Editing as-built</button>
          : <button onClick={() => setUnlocked(true)} className="h-7 px-2 rounded-md border border-[hsl(var(--warn)/.6)] bg-[hsl(var(--warn)/.1)] text-[11.5px] font-medium inline-flex items-center gap-1" data-testid="button-edit-as-built"><LockOpen className="h-3 w-3" /> Edit as-built</button>
      )}
    </div>
  );

  const saveSlot = (
    <div className="flex items-center gap-1">
      <span className={cn('text-[11.5px] px-1.5 hidden xl:inline', saveUi.kind === 'error' || saveUi.kind === 'conflict' ? 'text-destructive' : dirty ? 'text-[hsl(32_80%_36%)] dark:text-[hsl(38_90%_62%)]' : 'text-muted-foreground')} data-testid="status-server-save" role="status">
        {saveUi.kind === 'saving' ? 'Saving...' : saveUi.kind === 'conflict' ? 'Conflict: not saved' : saveUi.kind === 'error' ? 'Save failed' : dirty ? 'Unsaved changes' : `Saved v${base.version} · ${fmtWhen(base.savedAt)}`}
      </span>
      <button
        onClick={requestSave}
        disabled={!dirty || saveUi.kind === 'saving' || saveUi.kind === 'conflict' || !!locked}
        className="shrink-0 h-8 max-md:h-10 px-2.5 rounded-[8px] btn-primary text-[12.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
        title={locked ? 'Locked' : 'Save to project (Ctrl+S)'}
        data-testid="button-save-server"
      >
        <CloudUpload className="h-3.5 w-3.5" /> {saveUi.kind === 'saving' ? 'Saving' : isAsBuilt || (base.approvedVersion != null) ? 'Save as-built' : 'Save'}
      </button>
      <button onClick={() => setHistoryOpen(true)} className="shrink-0 h-8 w-8 max-md:h-10 max-md:w-10 inline-flex items-center justify-center rounded-md hover:bg-muted" title="Version history" aria-label="Version history" data-testid="button-history"><History className="h-4 w-4" /></button>
      {isAdmin && (
        <button onClick={() => setApproveAsk(true)} disabled={!!approveBlock} title={approveBlock ?? 'Approve current version'} className="h-8 px-2 rounded-md border text-[12px] inline-flex items-center gap-1 hover:bg-muted disabled:opacity-40" data-testid="button-approve">
          <BadgeCheck className="h-3.5 w-3.5" /> <span className="hidden xl:inline">Approve</span>
        </button>
      )}
    </div>
  );

  const banner = (
    <div className="relative z-30 space-y-0">
      {saveUi.kind === 'conflict' && (
        <div className="flex flex-wrap items-center gap-2 border-b border-destructive/40 bg-destructive/10 px-3 py-2 text-[12px]" role="alert" data-testid="banner-conflict">
          <AlertTriangle className="h-4 w-4 text-destructive" />
          <span className="flex-1 min-w-[240px]">
            <b>Not saved.</b> {saveUi.latest ? `v${saveUi.latest} was saved by someone else after your v${base.version}.` : 'A newer version was saved by someone else.'} Your edits are still here and in browser recovery. Nothing was overwritten.
          </span>
          {saveUi.latest && <button onClick={() => setViewLatest(saveUi.latest ?? null)} className="h-7 px-2 rounded border bg-card hover:bg-muted" data-testid="button-conflict-view">View v{saveUi.latest}</button>}
          <button onClick={() => setReloadAsk(true)} disabled={!saveUi.latest} className="h-7 px-2 rounded border bg-card hover:bg-muted disabled:opacity-40" data-testid="button-conflict-reload">Load latest</button>
          <button onClick={() => setOverwriteAsk(true)} disabled={!saveUi.latest} className="h-7 px-2 rounded bg-destructive text-destructive-foreground disabled:opacity-40" data-testid="button-conflict-overwrite">Save mine on top</button>
        </div>
      )}
      {saveUi.kind === 'error' && (
        <div className="flex items-center gap-2 border-b border-destructive/40 bg-destructive/10 px-3 py-1.5 text-[12px]" role="alert" data-testid="banner-save-error">
          <span className="flex-1">Save failed: {saveUi.message}. Edits are kept here and in browser recovery.</span>
          <button onClick={() => { setSaveUi({ kind: 'idle' }); requestSave(); }} className="h-7 px-2 rounded border bg-card" data-testid="button-save-retry">Retry</button>
        </div>
      )}
      {recovery && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[hsl(var(--warn)/.55)] bg-[hsl(var(--warn)/.12)] px-3 py-1.5 text-[12px]" role="status" data-testid="banner-recovery">
          <span className="flex-1 min-w-[240px]">Unsaved edits to v{recovery.baseVersion} were found in this browser ({fmtWhen(recovery.savedAt)}). They were not uploaded.{recovery.baseVersion !== base.version && ` The rack is now at v${base.version}; restoring puts your older-based edits in the editor, and saving them would replace v${base.version} as the next version.`}</span>
          <button onClick={() => { setSeed({ doc: recovery.doc, nonce: Date.now() }); setWork(recovery.doc); setRecovery(null); if (base.approvedVersion != null) setUnlocked(true); }} className="h-7 px-2 rounded bg-primary text-primary-foreground" data-testid="button-recovery-restore">Restore into editor</button>
          <button onClick={() => { clearRecovery(rid, recovery.baseVersion); setRecovery(null); }} className="h-7 px-2 rounded border bg-card" data-testid="button-recovery-discard">Discard</button>
        </div>
      )}
      <LayoutTray
        rackId={rid}
        version={base.version}
        blocked={locked ? 'Unlock as-built editing to place tray items.' : dirty ? 'Save or discard your edits before placing from the tray.' : saveUi.kind === 'saving' ? 'Saving...' : data.currentVersion !== base.version ? 'Load the latest version first.' : null}
        onPlaced={() => { rackQ.refetch().then((res) => { if (res.data && ridRef.current === rid) { applyServerHead(res.data, { reseed: true }); refreshAround(); } }); }}
      />
      {locked && (
        <div className="flex items-center gap-2 border-b bg-card px-3 py-1.5 text-[12px] text-muted-foreground" data-testid="banner-locked"><Lock className="h-3.5 w-3.5" /> {locked}</div>
      )}
    </div>
  );

  return (
    <>
      <Editor
        key={`${rid}:${seed.nonce}`}
        initialDoc={seed.doc}
        locked={locked}
        onDocChange={setWork}
        onStatus={setStatus}
        saveSlot={saveSlot}
        titleSlot={titleSlot}
        banner={banner}
        hideNew
      />
      <VersionHistory
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        rackId={rid}
        currentVersion={base.version}
        approvedVersion={base.approvedVersion}
        dirty={dirty}
        onRestored={(r) => { if (base && dirty) writeRecovery(rid, base.version, work ?? base.doc); applyServerHead(r, { reseed: true }); refreshAround(); }}
        onConflict={() => { rackQ.refetch().then((res) => { if (res.data && ridRef.current === rid) setSaveUi(dirty ? { kind: 'conflict', latest: res.data.currentVersion } : { kind: 'idle' }); if (res.data && !dirty && ridRef.current === rid) applyServerHead(res.data, { reseed: true }); }); }}
      />
      <VersionViewer rackId={rid} version={viewLatest} onClose={() => setViewLatest(null)} isHead onRestore={() => undefined} />

      <AlertDialog open={!!unverifiedAsk} onOpenChange={(o) => !o && setUnverifiedAsk(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Save as an unverified draft?</AlertDialogTitle>
            <AlertDialogDescription>
              {unverifiedAsk?.reason} The version will be marked as an explicit unverified draft. It keeps every placement exactly as-is and cannot be approved until the issues are fixed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-unverified-cancel">Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setUnverifiedAsk(null); doSave(true); }} data-testid="button-unverified-confirm">Save unverified draft</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={overwriteAsk} onOpenChange={setOverwriteAsk}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Save your edits on top of v{saveUi.kind === 'conflict' ? saveUi.latest : ''}?</AlertDialogTitle>
            <AlertDialogDescription>
              Your version becomes the new current version and replaces the other person's layout going forward. Their v{saveUi.kind === 'conflict' ? saveUi.latest : ''} stays in history and can be restored. Consider viewing it first.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-overwrite-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (saveUi.kind !== 'conflict' || !saveUi.latest) return;
                const unv = status.errors > 0 || status.excluded > 0;
                doSave(unv, saveUi.latest);
              }}
              data-testid="button-overwrite-confirm"
            >Save on top{status.errors > 0 || status.excluded > 0 ? ' (unverified)' : ''}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={reloadAsk} onOpenChange={setReloadAsk}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Load the latest version?</AlertDialogTitle>
            <AlertDialogDescription>The editor switches to the server's latest version. Your unsaved edits leave the editor but stay in this browser's recovery storage for v{base.version}.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-reload-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={reloadLatest} data-testid="button-reload-confirm">Load latest</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={approveAsk} onOpenChange={(o) => !approve.isPending && setApproveAsk(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Approve v{base.version}?</AlertDialogTitle>
            <AlertDialogDescription>
              The v{base.version} snapshot becomes locked and permanent. Later saves are recorded as as-built versions and notify admins.
              {status.warnings > 0 ? ` It has ${status.warnings} warning${status.warnings === 1 ? '' : 's'}.` : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={approve.isPending} data-testid="button-approve-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); doApprove(); }} disabled={approve.isPending} data-testid="button-approve-confirm">{approve.isPending ? 'Approving...' : 'Approve'}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
