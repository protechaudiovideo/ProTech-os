// Autosave (LAY-43): about a second after each change the whole plan is saved with the version it started from.
// If someone else saved since, the server says so (409) and the editor shows the conflict bar instead of
// overwriting; a failed save retries by itself after a few seconds (longer each time, up to half a minute).
import { useEffect } from 'react';
import { ApiError, put } from '@/lib/api';
import { API } from '../api';
import { ed, getState, subscribe } from './store';

const DEBOUNCE_MS = 900;

export function useAutosave() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inflight = false;
    let again = false;
    let failures = 0;
    const schedule = (ms: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(save, ms);
    };
    const save = async () => {
      const s = getState();
      if (!s.doc || s.readOnly || s.saveState === 'conflict' || s.saveState === 'saved') return;
      if (inflight) {
        again = true;
        return;
      }
      inflight = true;
      const atRev = s.rev;
      ed.setSave('saving');
      try {
        const out = await put<{ version: number }>(`${API}/plans/${s.planId}`, { expectedVersion: s.baseVersion, doc: s.doc });
        failures = 0;
        ed.saved(out.version, atRev);
      } catch (err) {
        if (err instanceof ApiError && err.status === 409 && err.code === 'stale') {
          const body = await fetchCurrent(s.planId);
          ed.setSave('conflict', { version: body?.version ?? s.baseVersion, updatedByName: body?.updatedByName ?? null, message: err.message });
        } else {
          failures += 1;
          ed.setSave('error');
          schedule(Math.min(30_000, 3000 * 2 ** (failures - 1)));
        }
      } finally {
        inflight = false;
        if (again) {
          again = false;
          if (getState().saveState === 'dirty') schedule(0);
        }
      }
    };
    const unsub = subscribe((s, prev) => {
      if (s.rev !== prev.rev && s.saveState === 'dirty') schedule(DEBOUNCE_MS);
    });
    const beforeUnload = (e: BeforeUnloadEvent) => {
      const st = getState().saveState;
      if (st === 'dirty' || st === 'saving' || st === 'error') e.preventDefault();
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
      window.removeEventListener('beforeunload', beforeUnload);
      // Leaving the editor inside the app: send what is left now.
      const s = getState();
      if (s.doc && !s.readOnly && (s.saveState === 'dirty' || s.saveState === 'error')) {
        void put(`${API}/plans/${s.planId}`, { expectedVersion: s.baseVersion, doc: s.doc }).catch(() => undefined);
      }
    };
  }, []);
}

async function fetchCurrent(planId: string): Promise<{ version: number; updatedByName: string | null } | null> {
  try {
    const r = await fetch(`${API}/plans/${planId}`, { credentials: 'same-origin' });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}
