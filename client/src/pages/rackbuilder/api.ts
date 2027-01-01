// Rack Builder (D-42): types and small helpers for the /api/rackbuilder routes.
import { useAuth } from '@/hooks/use-auth';
import { atLeast, type AccessLevel } from '@shared/modules';
import type { Check, DeviceSpec, RackDoc, RackSettings, Totals } from '@shared/rackbuilder-rules';

export const API = '/api/rackbuilder';

export interface Job { id: string; name: string; number: string | null; status: string; customerId: string | null; customerName: string | null; address: string | null }
export interface LockInfo { at: string; byId: string | null; byName: string | null; version: number }
export interface RackSummary {
  id: string; projectId: string; name: string; heightU: number; depthIn: number; type: string; version: number;
  deviceCount: number; ruUsed: number; locked: LockInfo | null; savedAt: string; savedBy: string;
}
export interface Home {
  jobs: { job: Job; racks: RackSummary[] }[];
  unlinked: { project: { id: string; name: string; clientName: string; jobAddress: string; dtoolsProjectNumber: string | null }; racks: RackSummary[] }[];
}
export interface JobLine {
  location?: string | null; product?: DeviceSpec; itemId: string; name: string; brand: string | null; model: string | null; qty: number;
  device: { id: string; manufacturer: string; model: string; category: string; ru: number | null } | null;
}
export interface JobPageData { job: Job; racks: RackSummary[]; equipment: { lines: JobLine[]; unmatched: number } }
export type Snapshot = DeviceSpec & { missing: boolean; artworkUrl?: string | null };
export interface RackView {
  id: string; version: number; viewingVersion: number; doc: RackDoc; specs: Snapshot[]; totals: Totals; checks: Check[];
  wiringRevision: string;
  wiring: import('@shared/rack-wiring').WiringPlan;
  floorLinks?: import('@shared/signal-floor-links').FloorLinks;
  settings: RackSettings; locked: LockInfo | null; job: Job | null;
  project: { id: string; name: string; clientName: string; jobAddress: string; dtoolsProjectNumber: string | null; coreProjectId: string | null };
  savedAt: string; savedBy: string;
  equipment?: { lines: JobLine[]; unmatched: number };
}
export interface Device extends DeviceSpec {
  manufacturer: string; category: string; favorite: boolean; archived: boolean; aliases: string[]; notes: string | null;
  rackMountable: boolean | null; artworkUrl: string | null; msrp?: number | null; dealerCost?: number | null;
}
export interface VersionRow {
  version: number; savedAt: string; savedBy: string; byBot: boolean; deviceCount: number; name: string; current: boolean;
  lockedForInstall: { at: string; byName: string | null } | null;
}

/** Rack Builder level from the ProTech OS role: view (look and print), edit (build, lock), manage (unlock, prices, settings). */
export function useRackAccess() {
  const { user } = useAuth();
  const level = (user?.access.rackbuilder ?? 'none') as AccessLevel;
  return { level, canEdit: atLeast(level, 'edit'), canManage: atLeast(level, 'manage') };
}

export const rackSize = (r: { heightU: number; type: string; depthIn: number }) =>
  `${r.heightU}U ${r.type === 'swing' ? 'swing' : r.type} · ${r.depthIn}" deep`;
export function powerLabel(d: Pick<DeviceSpec, 'power' | 'watts'>) {
  const watts = d.watts ?? d.power?.watts;
  if (watts == null) return 'Check power';
  const suffix: Partial<Record<NonNullable<DeviceSpec['power']>['basis'], string>> = {
    maximum: ' max', rated: ' rated', typical: ' typical', base: ' base', supply: ' DC', standby: ' idle', poe: ' PoE',
  };
  return watts + ' W' + (d.power ? suffix[d.power.basis] ?? '' : '');
}

export const deviceName = (d: { manufacturer: string | null; model: string }) => `${d.manufacturer ?? ''} ${d.model}`.trim();
export const shortDate = (iso: string) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
export const dateTime = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
export const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

export const CATEGORIES = [
  { value: 'power', label: 'Power' },
  { value: 'amplification', label: 'Amplifier' },
  { value: 'networking', label: 'Network' },
  { value: 'control', label: 'Control' },
  { value: 'source', label: 'Audio/video source' },
  { value: 'accessories', label: 'Shelf, blank or vent' },
] as const;
export const categoryLabel = (c: string | null) => CATEGORIES.find((x) => x.value === c)?.label ?? c ?? 'Other';

/** Colour by category, used on the elevation and the device list. */
export function categoryTone(c: string | null) {
  const v = (c ?? '').toLowerCase();
  if (/power|ups|pdu/.test(v)) return 'bg-rose-100 border-rose-300 text-rose-950 dark:bg-rose-950/60 dark:border-rose-800 dark:text-rose-100';
  if (/amp/.test(v)) return 'bg-amber-100 border-amber-300 text-amber-950 dark:bg-amber-950/60 dark:border-amber-800 dark:text-amber-100';
  if (/network|switch|router|patch/.test(v)) return 'bg-sky-100 border-sky-300 text-sky-950 dark:bg-sky-950/60 dark:border-sky-800 dark:text-sky-100';
  if (/control/.test(v)) return 'bg-emerald-100 border-emerald-300 text-emerald-950 dark:bg-emerald-950/60 dark:border-emerald-800 dark:text-emerald-100';
  if (/blank|vent|access/.test(v)) return 'bg-zinc-200 border-zinc-300 text-zinc-800 dark:bg-zinc-800 dark:border-zinc-700 dark:text-zinc-200';
  return 'bg-violet-100 border-violet-300 text-violet-950 dark:bg-violet-950/60 dark:border-violet-800 dark:text-violet-100';
}
