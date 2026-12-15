// /layout/plans/:id: loads the plan, autosaves, and resolves a save conflict.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { get } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { API, useLayoutAccess, type PlanView } from '../api';
import { ed, getState, useEditor } from './store';
import { useAutosave } from './autosave';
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
  const qc = useQueryClient();
  const { toast } = useToast();
  const [view, setView] = useState<PlanView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loaded = useEditor((s) => s.planId === planId && !!s.doc);
  const started = useRef(false);

  useFullBleed();
  useAutosave();

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    get<PlanView>(`${API}/plans/${planId}`)
      .then((v) => {
        setView(v);
        ed.load(v, !canEdit);
      })
      .catch((e: Error) => setError(e.message));
    return () => {
      void qc.invalidateQueries({ queryKey: ['layout-home'] });
      void qc.invalidateQueries({ queryKey: ['layout-job'] });
    };
  }, [planId, canEdit, qc]);

  useEffect(() => () => ed.reset(), []);

  async function reload() {
    try {
      const v = await get<PlanView>(`${API}/plans/${planId}`);
      setView(v);
      ed.load(v, !canEdit, true);
    } catch (e) {
      toast({ title: 'Could not load the plan', description: (e as Error).message, variant: 'destructive' });
    }
  }
  function keepMine() {
    const c = getState().conflict;
    if (c) ed.rebase(c.version);
  }

  if (error) {
    return (
      <div className="p-6">
        <p className="text-body text-ink">{error}</p>
        <Link href="/" className="mt-2 inline-block text-small text-brand">Back to plans</Link>
      </div>
    );
  }
  if (!view || !loaded) return <div className="flex h-full items-center justify-center text-small text-ink-muted">Loading the plan…</div>;
  const backHref = view.job ? `/jobs/${view.job.id}` : '/';
  return (
    <Editor backHref={backHref} jobName={view.job ? [view.job.name, view.job.customerName].filter(Boolean).join(' · ') : null} onReload={() => void reload()} onKeepMine={keepMine} />
  );
}
