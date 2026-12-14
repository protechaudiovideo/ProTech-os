// /layout/plans/:id: loads the plan into the editor, fills the space under the shell header (and above the phone's
// tab bar), autosaves, and resolves a save conflict (load their version, or keep mine on top of theirs).
import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { get } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { API, useLayoutAccess, type PlanView } from '../api';
import { ed, getState, useEditor } from './store';
import { useAutosave } from './autosave';
import Editor from './Editor';

/** The shell's page padding is for scrolling pages; the editor fills the page edge to edge while it is open. */
function useFullBleed() {
  useEffect(() => {
    const main = document.querySelector<HTMLElement>('[data-shell-main]');
    if (!main) return;
    const before = main.getAttribute('style');
    main.style.padding = '0';
    main.style.overflow = 'hidden';
    return () => {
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

  const height = 'h-[calc(100dvh-3.5rem-var(--shell-bottom-bar,0px))]';
  if (error) {
    return (
      <div className="p-6">
        <p className="text-body text-ink">{error}</p>
        <Link href="/" className="mt-2 inline-block text-small text-brand">Back to plans</Link>
      </div>
    );
  }
  if (!view || !loaded) return <div className={`${height} flex items-center justify-center text-small text-ink-muted`}>Loading the plan…</div>;
  const backHref = view.job ? `/jobs/${view.job.id}` : '/';
  return (
    <div className={height}>
      <Editor backHref={backHref} jobName={view.job ? [view.job.name, view.job.customerName].filter(Boolean).join(' · ') : null} onReload={() => void reload()} onKeepMine={keepMine} />
    </div>
  );
}
