import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppBack } from '@/shell/AppBack';
import { useQueryClient } from '@tanstack/react-query';
import { mediaBoxDocSchema, type MediaBoxDoc } from '@shared/media-box';
import type { MediaBoxView } from '@shared/media-box-api';
import { ApiError, post, put } from '@/lib/api';
import { boxesApi } from './mediaBoxData';

interface Draft { name: string; doc: MediaBoxDoc }
export type Operation = 'lock' | 'unlock' | 'duplicate' | 'restore';
type SaveStatus = 'Saved' | 'Saving…' | 'Not saved' | 'Conflict' | 'Checking…';

// Serialize autosaves per editor. The response advances the version token but
// never overwrites edits made while a request was outstanding.
export function useMediaBoxDocument(initial: MediaBoxView, historical: boolean, canEdit: boolean) {
  const qc = useQueryClient();
  const back = useAppBack();
  const [record, setRecord] = useState(initial);
  const [draft, setDraft] = useState<Draft>({ name: initial.name, doc: initial.doc });
  const [status, setStatus] = useState<SaveStatus>('Saved');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState<Draft[]>([]);
  const [redo, setRedo] = useState<Draft[]>([]);
  const previous = useRef(record);
  const pending = useRef<Draft | null>(null);
  const chain = useRef<Promise<boolean>>(Promise.resolve(true));
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const blocked = useRef(false);
  const readOnly = !canEdit || historical || record.locked || busy;
  const url = boxesApi + '/' + initial.id;
  const adopt = useCallback((result: MediaBoxView) => {
    previous.current = result;
    qc.setQueryData(['media-box', result.id, null], result);
    void qc.invalidateQueries({ queryKey: ['media-history', result.id] });
    void qc.invalidateQueries({ queryKey: ['media-box-list'] });
    setRecord(result);
  }, [qc]);

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const send = async () => {
      if (blocked.current) return false;
      const next = pending.current;
      if (!next) return true;
      const check = mediaBoxDocSchema.safeParse(next.doc);
      if (!check.success || !next.name.trim()) {
        const detail = check.error?.issues[0];
        setError(!next.name.trim() ? 'Enter a box name.' : 'Check ' + detail?.path.join(' · ') + '. ' + detail?.message);
        setStatus('Not saved');
        return false;
      }
      pending.current = null;
      setStatus('Saving…');
      try {
        const saved = await put<MediaBoxView>(url, { expectedVersion: previous.current.version, name: next.name.trim(), doc: check.data });
        adopt(saved);
        setStatus(pending.current ? 'Checking…' : 'Saved');
        setError('');
        return true;
      } catch (e) {
        pending.current ??= next;
        blocked.current = e instanceof ApiError && e.status === 409 && e.code === 'stale';
        setStatus(blocked.current ? 'Conflict' : 'Not saved');
        setError((e as Error).message);
        return false;
      }
    };
    chain.current = chain.current.then(send, send);
    return chain.current;
  }, [url, adopt]);

  useEffect(() => () => { if (pending.current) void flush(); }, [flush]);
  const discarding = useRef(false);
  const leaving = useRef(false);
  const resumingHistory = useRef(false);
  useEffect(() => {
    if (status === 'Saved') return;
    const warn = (e: BeforeUnloadEvent) => { if (!discarding.current) e.preventDefault(); };
    // Flush before following in-app links and shell back gestures. A storage,
    // validation or version failure leaves the draft on screen for recovery.
    const here = window.location.href;
    const historyState = window.history.state;
    const guard = (event: Event, follow: () => void) => {
      if (leaving.current || discarding.current) return;
      event.preventDefault();
      event.stopPropagation();
      void flush().then(ok => {
        if (ok && !leaving.current && !pending.current && window.location.href === here) {
          leaving.current = true;
          try { follow(); } finally { leaving.current = false; }
        }
      });
    };
    const onLink = (event: MouseEvent) => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.defaultPrevented) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (link && link.target !== '_blank' && !link.download && link.origin === window.location.origin)
        guard(event, () => link.click());
    };
    const onBack = (event: Event) => { if (back) guard(event, back); };
    // A native Back action can run before the shell. Preserve the current
    // editor until the server accepts this version, then resume the traversal.
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    const traverse = (event: Event) => {
      if (discarding.current || resumingHistory.current || window.location.href === here) return;
      if (event.type === 'currententrychange' && (event as Event & { navigationType: string }).navigationType !== 'traverse') return;
      event.stopImmediatePropagation();
      window.history.pushState(historyState, '', here);
      guard(event, () => { resumingHistory.current = true; window.history.back(); });
    };
    navigation?.addEventListener('currententrychange', traverse);
    window.addEventListener('popstate', traverse, true);
    window.addEventListener('beforeunload', warn);
    window.addEventListener('protech:before-app-back', onBack);
    document.addEventListener('click', onLink, true);
    return () => {
      navigation?.removeEventListener('currententrychange', traverse);
      window.removeEventListener('popstate', traverse, true);
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('protech:before-app-back', onBack);
      document.removeEventListener('click', onLink, true);
    };
  }, [status, back, flush]);

  function discard() {
    clearTimeout(timer.current);
    pending.current = null;
    discarding.current = true;
  }

  const apply = (next: Draft) => {
    resumingHistory.current = false;
    setDraft(next);
    pending.current = next;
    clearTimeout(timer.current);
    if (blocked.current) return;
    setStatus('Checking…');
    timer.current = setTimeout(() => void flush(), 800);
  };
  function change(next: MediaBoxDoc, name = draft.name) {
    if (readOnly) return;
    setUndo(stack => [...stack.slice(-49), draft]);
    setRedo([]);
    // Any physical change on an endpoint invalidates a previous cable test.
    const moved = new Set<string>();
    for (const item of next.items) {
      const old = draft.doc.items.find(i => i.id === item.id);
      if (!old || old === item) continue;
      if (old.x !== item.x || old.y !== item.y || old.z !== item.z || old.rotation !== item.rotation ||
        old.width !== item.width || old.height !== item.height || old.depth !== item.depth ||
        old.sourceKey !== item.sourceKey || old.unit !== item.unit || old.ports !== item.ports) moved.add(item.id);
    }
    const connections = next.connections.map(c => c.tested && (moved.has(c.from.itemId) || moved.has(c.to.itemId))
      ? { ...c, tested: false } : c);
    apply({ name, doc: { ...next, connections } });
  }
  function step(back: boolean) {
    const to = back ? undo.at(-1) : redo.at(-1);
    if (!to || readOnly) return;
    setUndo(stack => back ? stack.slice(0, -1) : [...stack, draft]);
    setRedo(stack => back ? [...stack, draft] : stack.slice(0, -1));
    apply(to);
  }

  async function operate(action: Operation, name?: string) {
    if (busy) return;
    setBusy(true);
    try {
      if (!(await flush())) return;
      const result = await post<MediaBoxView>(url + '/' + action, {
        expectedVersion: previous.current.version,
        ...(action === 'duplicate' || action === 'restore' ? { version: previous.current.viewingVersion } : {}),
        ...(action === 'duplicate' ? { name } : {}),
      });
      if (action === 'lock' || action === 'unlock') void qc.invalidateQueries({ queryKey: ['media-library', result.jobId] });
      if (action !== 'duplicate') {
        adopt(result);
        setDraft({ name: result.name, doc: result.doc });
        setUndo([]);
        setRedo([]);
        setError('');
      } else {
        qc.setQueryData(['media-box', result.id, null], result);
        void qc.invalidateQueries({ queryKey: ['media-box-list'] });
      }
      return result;
    } finally {
      setBusy(false);
    }
  }
  return { ...draft, record, busy, status, error, readOnly, change, canUndo: !!undo.length, canRedo: !!redo.length, step, flush, operate, discard };
}
