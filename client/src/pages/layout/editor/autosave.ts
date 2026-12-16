// Autosave (LAY-43): about a second after each change the whole plan is saved with the version it started from.
// If someone else saved since, the server says so (409) and the editor shows the conflict bar instead of
// overwriting; a failed save retries by itself after a few seconds (longer each time, up to half a minute).
import { useEffect } from 'react';
import { ApiError, put } from '@/lib/api';
import type { PlanDoc } from '@shared/layout/types';
import { API } from '../api';
import { ed, getState, subscribe } from './store';

const DEBOUNCE_MS = 900;

export function useAutosave(planId: string) {
  useEffect(() => {
    let closed = false;
    let finalDoc: PlanDoc | null = null;
    const url = `${API}/plans/${planId}`;
    const flush = (doc: PlanDoc, expectedVersion: number) => {
      void put(url, { expectedVersion, doc }).catch(() => undefined);
    };
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inflight = false;
    let again = false;
    let failures = 0;
    const schedule = (ms: number) => {
      if (closed) return;
      if (timer) clearTimeout(timer);
      const { session } = getState();
      timer = setTimeout(() => { if (!closed && getState().session === session) void save(); }, ms);
    };
    const save = async () => {
      const s = getState();
      if (s.planId !== planId || !s.doc || s.readOnly || s.saveState === 'conflict' || s.saveState === 'saved') return;
      if (inflight) {
        again = true;
        return;
      }
      inflight = true;
      const current = () => !closed && getState().session === s.session;
      const atRev = s.rev;
      ed.setSave('saving');
      try {
        const out = await put<{ version: number }>(url, { expectedVersion: s.baseVersion, doc: s.doc });
        if (!current()) {
          // The user left during a save. Only the original plan can receive its later edits.
          if (closed && finalDoc) flush(finalDoc, out.version);
          return;
        }
        failures = 0;
        ed.saved(out.version, atRev);
      } catch (err) {
        if (!current()) return;
        if (err instanceof ApiError && err.status === 409 && err.code === 'stale') {
          const body = await fetchCurrent(s.planId);
          if (!current()) return;
          ed.setSave('conflict', { version: body?.version ?? s.baseVersion, updatedByName: body?.updatedByName ?? null, message: err.message });
        } else {
          failures += 1;
          ed.setSave('error');
          schedule(Math.min(30_000, 3000 * 2 ** (failures - 1)));
        }
      } finally {
        inflight = false;
        if (again && current()) {
          again = false;
          if (getState().saveState === 'dirty') schedule(0);
        }
      }
    };
    const unsub = subscribe((s, prev) => {
      if (s.planId === planId && s.rev !== prev.rev && s.saveState === 'dirty') schedule(DEBOUNCE_MS);
    });
    const beforeUnload = (e: BeforeUnloadEvent) => {
      const st = getState().saveState;
      if (st === 'dirty' || st === 'saving' || st === 'error') e.preventDefault();
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      closed = true;
      unsub();
      if (timer) clearTimeout(timer);
      window.removeEventListener('beforeunload', beforeUnload);
      // Leaving the editor inside the app: send what is left now.
      const s = getState();
      if (s.planId === planId && s.doc && !s.readOnly && (s.saveState === 'dirty' || s.saveState === 'error')) {
        if (inflight) finalDoc = s.doc;
        else flush(s.doc, s.baseVersion);
      }
    };
  }, [planId]);
}

async function fetchCurrent(planId: string): Promise<{ version: number; updatedByName: string | null } | null> {
  try {
    const r = await fetch(`${API}/plans/${planId}`, { credentials: 'same-origin' });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}
