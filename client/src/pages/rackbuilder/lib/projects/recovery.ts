import type { RackDoc } from '@/pages/rackbuilder/lib/rack/types';

/** Browser-only recovery copies of unsaved server-rack edits. Never uploaded automatically. */
const PREFIX = 'protech.rackbuilder.recovery.v1';

export const recoveryKey = (rackId: string, version: number) => `${PREFIX}.${rackId}.v${version}`;

export interface RecoveryEntry { doc: RackDoc; savedAt: string; baseVersion: number }

export function readRecovery(rackId: string, version: number): RecoveryEntry | null {
  try {
    const raw = localStorage.getItem(recoveryKey(rackId, version));
    if (!raw) return null;
    const e = JSON.parse(raw) as RecoveryEntry;
    if (!e?.doc?.rack || !Array.isArray(e.doc.devices)) return null;
    return e;
  } catch {
    return null;
  }
}

export function writeRecovery(rackId: string, version: number, doc: RackDoc): boolean {
  try {
    localStorage.setItem(recoveryKey(rackId, version), JSON.stringify({ doc, savedAt: new Date().toISOString(), baseVersion: version }));
    return true;
  } catch {
    return false;
  }
}

export function clearRecovery(rackId: string, version: number) {
  try { localStorage.removeItem(recoveryKey(rackId, version)); } catch { /* best effort */ }
}

/** Any older-version recovery copies for this rack (e.g. left behind after a conflict). */
export function listRecoveries(rackId: string): { version: number; entry: RecoveryEntry }[] {
  const out: { version: number; entry: RecoveryEntry }[] = [];
  try {
    const p = `${PREFIX}.${rackId}.v`;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(p)) continue;
      const v = Number(k.slice(p.length));
      const e = Number.isFinite(v) ? readRecovery(rackId, v) : null;
      if (e) out.push({ version: v, entry: e });
    }
  } catch { /* ignore */ }
  return out.sort((a, b) => b.version - a.version);
}
