// /layout/plans/:id: loads the plan, autosaves, and resolves a save conflict.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { get } from '@/lib/api';
import { LoadError } from '@/components/load-error';
import { Button } from '@/components/ui/button';
import { ToastAction } from '@/components/ui/toast';
import { useAuth } from '@/hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { API, useLayoutAccess, type PlanSummary, type PlanView } from '../api';
import { ed, getState, useEditor } from './store';
import { recoverExitDraft, useAutosave, waitForExitSave } from './autosave';
import Editor from './Editor';

/** Let the shell's flex column allocate the space below its actual header (including the notch). */
function useFullBleed() {
  useLayoutEffect(() => {
    const main = document.querySelector<HTMLElement>('[data-shell-main]');
    const column = main?.parentElement;
    if (!main || !column) return;
    const before = main.getAttribute('style');
    const previousHeight = column.style.height;
    column.style.height = '100dvh';
    main.style.padding = '0 env(safe-area-inset-right) var(--shell-bottom-inset, 0px) env(safe-area-inset-left)';
    main.style.overflow = 'hidden';
    return () => {
      column.style.height = previousHeight;
      if (before === null) main.removeAttribute('style');
      else main.setAttribute('style', before);
    };
  }, []);
}

export default function EditorPage({ planId }: { planId: string }) {
  const { canEdit } = useLayoutAccess();
  const { user } = useAuth();
  const [sourceRack, setSourceRack] = useState<string | null>(null);
  const qc = useQueryClient();
  const { toast } = useToast();
  const [view, setView] = useState<PlanView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loaded = useEditor((s) => s.planId === planId && !!s.doc);
  const request = useRef(0);
  const [attempt, retry] = useState(0);

  useFullBleed();
  const [, navigate] = useLocation();
  const userId = user?.id ?? '';
  const autosave = useAutosave(planId, userId, canEdit, () => {
    toast({
      title: 'Floor plan edits are unsaved',
      description: 'Reopen the plan in this tab to recover your changes before closing it.',
      action: <ToastAction altText="Reopen floor plan" onClick={() => navigate('/plans/' + planId)}>Reopen</ToastAction>,
      duration: 15000,
    });
  });

  useEffect(() => {
    // The editor store is shared. A slow previous visit must never replace this plan.
    const token = ++request.current;
    setError(null);
    Promise.resolve(waitForExitSave(userId, planId))
      .then(() => get<PlanView>(`${API}/plans/${planId}`))
      .then((v) => {
        if (request.current !== token) return;
        setView(v);
        const local = canEdit && recoverExitDraft(userId, v.id, v.job?.id ?? null);
        ed.load(local ? { ...v, doc: local } : v, !canEdit || !!v.issued);
        if (local) {
          ed.setSave('conflict', {
            version: v.version, updatedByName: v.updatedByName, issued: v.issued,
            message: 'Recovered unsaved changes from this tab. Save a draft to keep them separately.',
          });
          return;
        }
        // This is only a selection on a plan the user could already open.
        // Never edit the document or follow an arbitrary return URL.
        const query = new URLSearchParams(window.location.search);
        const target = query.get('device') ?? query.get('deviceId');
        if (!target) return;
        const device = v.doc.devices.find(d => d.id === target);
        const rack = query.get('rack');
        if (rack && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(rack)) setSourceRack(rack);
        if (!device || (query.has('version') && query.get('version') !== String(v.version))) {
          toast({ title: 'The floor plan changed', description: rack ? 'Reopen the connection in Wiring to check the current location.' : 'Reopen the item in Projects to check its location.' });
          return;
        }
        ed.setFloor(device.floorId);
        ed.setSel({ devices: [device.id] });
      })
      .catch((e: Error) => { if (request.current === token) setError(e.message); });
    return () => {
      request.current++;
      void qc.invalidateQueries({ queryKey: ['layout-home'] });
      void qc.invalidateQueries({ queryKey: ['layout-job'] });
    };
  }, [planId, userId, canEdit, qc, attempt]);

  useEffect(() => () => ed.reset(), []);

  async function reload() {
    const token = ++request.current;
    const { rev } = getState();
    try {
      const v = await get<PlanView>(`${API}/plans/${planId}`);
      if (token !== request.current || rev !== getState().rev) return;
      setView(v);
      ed.load(v, !canEdit || !!v.issued, true);
    } catch (e) {
      if (token !== request.current) return;
      toast({ title: 'Could not load the plan', description: (e as Error).message, variant: 'destructive' });
    }
  }
  function issued(target: PlanSummary) {
    const current = getState();
    if (!view || !current.doc || current.planId !== target.id || view.id !== target.id) return;
    if (current.saveState !== 'saved') {
      ed.setSave('conflict', { ...target, message: 'The issued plan is locked. Save your latest changes as a separate draft.' });
      return;
    }
    // Protect the editor immediately, even if the readback of frozen markup fails.
    const locked = { ...view, ...target, doc: current.doc, files: current.files };
    setView(locked);
    ed.load(locked, true, true);
    void reload();
  }
  function keepMine() {
    request.current++;
    const c = getState().conflict;
    if (c && !c.issued) ed.rebase(c.version);
  }

  if (error) {
    return (
      <div className="p-6">
        <LoadError label="the plan" retry={() => retry((n) => n + 1)} />
        <Button asChild variant="link" size="inline" className="mt-2">
          <Link href="/" tabIndex={0}>Back to plans</Link>
        </Button>
      </div>
    );
  }
  if (!view || !loaded) return <div className="flex h-full items-center justify-center text-small text-ink-muted">Loading the plan…</div>;
  const backHref = sourceRack && (user?.access.rackbuilder ?? 'none') !== 'none'
    ? `~/rack-builder/racks/${sourceRack}?wiring=1`
    : view.job ? `/jobs/${view.job.id}` : '/';
  return (
    <Editor plan={view} autosave={{ ...autosave, issued, moved: folder => setView({ ...view, folder }) }} backHref={backHref} jobName={view.job ? [view.job.name, view.job.customerName].filter(Boolean).join(' · ') : null} onReload={() => void reload()} onKeepMine={keepMine} />
  );
}
