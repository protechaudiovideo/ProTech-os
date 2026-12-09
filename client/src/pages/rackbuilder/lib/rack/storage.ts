import { createRack } from './actions';
import type { RackDoc } from './types';

export const DRAFT_KEY = 'protech.rackbuilder.draft.v1';

function isDoc(x: unknown): x is RackDoc {
  if (!x || typeof x !== 'object') return false;
  const d = x as RackDoc;
  return (
    d.version === 1 &&
    !!d.rack &&
    typeof d.rack.heightU === 'number' &&
    Array.isArray(d.devices) &&
    d.devices.every((v) => typeof v.id === 'string' && typeof v.uBottom === 'number' && typeof v.modelId === 'string')
  );
}

const fresh = () => createRack({ name: 'Untitled rack', heightU: 24, type: 'floor', depthIn: 20 });

export function loadDraft(): { doc: RackDoc; error?: string } {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return { doc: fresh() };
    const parsed = JSON.parse(raw);
    if (!isDoc(parsed)) {
      try { localStorage.setItem(`${DRAFT_KEY}.unreadable`, raw); } catch { /* best effort */ }
      return { doc: fresh(), error: `Saved draft was unreadable, so a blank rack was opened. A copy was kept in browser storage under "${DRAFT_KEY}.unreadable".` };
    }
    return { doc: parsed };
  } catch (e) {
    return { doc: fresh(), error: `Could not read browser storage: ${(e as Error).message}` };
  }
}

export function saveDraft(doc: RackDoc): { ok: true } | { ok: false; error: string } {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(doc));
    return { ok: true };
  } catch (e) {
    const err = e as DOMException;
    const quota = err?.name === 'QuotaExceededError';
    return { ok: false, error: quota ? 'Browser storage is full' : `Storage unavailable (${err?.name ?? 'error'})` };
  }
}
