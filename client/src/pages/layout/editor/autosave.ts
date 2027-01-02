// Autosave (LAY-43): about a second after each change the whole plan is saved with the version it started from.
// If someone else saved since, the server says so (409) and the editor shows the conflict bar instead of
// overwriting; a failed save retries by itself after a few seconds (longer each time, up to half a minute).
import { useEffect, useRef } from 'react';
import { ApiError, put } from '@/lib/api';
import type { PlanDoc } from '@shared/layout/types';
import { API } from '../api';
import { ed, getState, subscribe } from './store';

const DEBOUNCE_MS = 900;

// A route change must never discard a rejected PUT or write a paused Save As
// back to the source. Keep the drawing only in this tab's memory. Recovery is
// scoped to the same user, plan and job, after a fresh authorized plan read.
type ExitDraft = { doc: PlanDoc; jobId: string | null; pending: Promise<void> };
const drafts = new Map<string, ExitDraft>();
const draftKey = (userId: string, planId: string) => JSON.stringify([userId, planId]);
const warn = (event: BeforeUnloadEvent) => event.preventDefault();

function forget(key: string) {
  drafts.delete(key);
  if (!drafts.size) window.removeEventListener('beforeunload', warn);
}

export function waitForExitSave(userId: string, planId: string) {
  return drafts.get(draftKey(userId, planId))?.pending;
}

export function recoverExitDraft(userId: string, planId: string, jobId: string | null) {
  const key = draftKey(userId, planId);
  const draft = drafts.get(key);
  if (!draft || draft.jobId !== jobId) return null;
  forget(key);
  return draft.doc;
}

export function useAutosave(planId: string, userId: string, canEdit: boolean, onRecovery: () => void) {
  const paused = useRef(false);
  const copied = useRef(false);
  const resume = useRef(() => {});
  const pending = useRef(Promise.resolve());
  const opening = useRef<number | null>(null);
  useEffect(() => {
    let closed = false;
    const url = `${API}/plans/${planId}`;
    const putDoc = (doc: PlanDoc, expectedVersion: number) =>
      put<{ version: number }>(url, { expectedVersion, openingVersion: opening.current ?? expectedVersion, doc });
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inflight: { rev: number; request: Promise<{ version: number }> } | null = null;
    let again = false;
    let failures = 0;
    const schedule = (ms: number) => {
      if (closed || paused.current) return;
      if (timer) clearTimeout(timer);
      const { session } = getState();
      timer = setTimeout(() => { if (!closed && getState().session === session) void save(); }, ms);
    };
    const save = async () => {
      const s = getState();
      if (paused.current || s.planId !== planId || !s.doc || s.readOnly || s.saveState === 'conflict' || s.saveState === 'saved') return;
      if (inflight) {
        again = true;
        return;
      }
      let finished!: () => void;
      pending.current = new Promise<void>(resolve => { finished = resolve; });
      const current = () => !closed && getState().session === s.session;
      const atRev = s.rev;
      ed.setSave('saving');
      try {
        inflight = { rev: atRev, request: putDoc(s.doc, s.baseVersion) };
        const out = await inflight.request;
        if (!current()) return;
        failures = 0;
        ed.saved(out.version, atRev);
      } catch (err) {
        if (!current()) return;
        if (err instanceof ApiError && err.status === 409 && (err.code === 'stale' || err.code === 'issued')) {
          const body = await fetchCurrent(s.planId);
          if (!current()) return;
          ed.setSave('conflict', {
            version: body?.version ?? s.baseVersion, updatedByName: body?.updatedByName ?? null,
            issued: err.code === 'issued' || body?.issued, message: err.message,
          });
        } else {
          failures += 1;
          ed.setSave('error');
          schedule(Math.min(30_000, 3000 * 2 ** (failures - 1)));
        }
      } finally {
        inflight = null;
        finished();
        if (again && current()) {
          again = false;
          if (getState().saveState === 'dirty') schedule(0);
        }
      }
    };
    resume.current = () => {
      if (!paused.current) return;
      paused.current = false;
      const { saveState } = getState();
      if (saveState === 'dirty' || saveState === 'error') schedule(DEBOUNCE_MS);
    };
    const unsub = subscribe((s, prev) => {
      if (s.planId === planId && s.session !== prev.session) opening.current = s.baseVersion;
      if (s.planId === planId && s.rev !== prev.rev && s.saveState === 'dirty') schedule(DEBOUNCE_MS);
    });
    const beforeUnload = (e: BeforeUnloadEvent) => {
      const st = getState().saveState;
      if (st === 'dirty' || st === 'saving' || st === 'error' || st === 'conflict') e.preventDefault();
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      closed = true;
      unsub();
      if (timer) clearTimeout(timer);
      window.removeEventListener('beforeunload', beforeUnload);
      const s = getState();
      if (!userId || !canEdit || copied.current || s.planId !== planId || !s.doc || s.saveState === 'saved') return;
      const key = draftKey(userId, planId);
      const doc = s.doc;
      const flight = inflight;
      const hold = paused.current || s.saveState === 'conflict' || s.readOnly;
      async function saveOnExit() {
        let version = s.baseVersion;
        if (flight) {
          version = (await flight.request).version;
          if (flight.rev === s.rev) return true;
        }
        if (hold) return false;
        await putDoc(doc, version);
        return true;
      }
      const draft: ExitDraft = { doc, jobId: s.jobId, pending: Promise.resolve() };
      drafts.set(key, draft);
      window.addEventListener('beforeunload', warn);
      draft.pending = saveOnExit().catch(() => false).then(saved => {
        if (drafts.get(key) !== draft) return;
        if (saved) forget(key);
        else onRecovery();
      });
    };
  }, [planId, userId, canEdit]);

  // Save As sends the current document directly to the new draft. Keep the
  // debounce and the navigation flush paused until cancellation or unmount.
  return {
    waitForSave: () => pending.current,
    pause: () => { paused.current = true; },
    resume: () => resume.current(),
    copied: () => { copied.current = true; },
  };
}


async function fetchCurrent(planId: string): Promise<{ version: number; updatedByName: string | null; issued?: boolean } | null> {
  try {
    const r = await fetch(`${API}/plans/${planId}`, { credentials: 'same-origin' });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}
