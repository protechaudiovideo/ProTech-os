import type {
  DeviceSnapshot, ProjectStatus, RackDoc as ApiRackDoc, RackVersion, SummaryTotals,
} from '@/pages/rackbuilder/api';
import type { RackDoc } from '@/pages/rackbuilder/lib/rack/types';

/** Local editor doc -> API doc. Extra/unknown fields are carried through untouched. */
export function toApiDoc(doc: RackDoc): ApiRackDoc {
  return {
    ...(doc as unknown as ApiRackDoc),
    version: 1,
    rack: { ...doc.rack },
    devices: doc.devices.map((d) => ({ ...d })),
  };
}

/** API doc -> local editor doc. Extra/unknown fields are carried through untouched. */
export function fromApiDoc(doc: ApiRackDoc): RackDoc {
  return {
    ...(doc as unknown as RackDoc),
    version: 1,
    rack: { ...doc.rack },
    devices: doc.devices.map((d) => ({ ...d })),
  };
}

export const docKey = (d: RackDoc) => JSON.stringify(d);

export function httpStatus(e: unknown): number | undefined {
  const s = (e as { status?: unknown } | null)?.status;
  return typeof s === 'number' ? s : undefined;
}

export function errMessage(e: unknown): string {
  return (e as Error | null)?.message || 'Request failed';
}

export const STATUS_LABEL: Record<ProjectStatus, string> = {
  preliminary: 'Preliminary',
  design: 'Design',
  approved: 'Approved',
  'as-built': 'As-built',
};

export const STATUS_ORDER: ProjectStatus[] = ['preliminary', 'design', 'approved', 'as-built'];

/** Power/network devices that could supply PoE. Accessories and other gear are not counted as unknown. */
function budgetCapable(s: DeviceSnapshot): boolean {
  const t = `${s.category ?? ''} ${s.model}`.toLowerCase();
  if (/switch|poe|injector|midspan/.test(t)) return true;
  if (/network|power/.test(s.category?.toLowerCase() ?? '')) return true;
  return (s.networkPorts ?? 0) > 0;
}

export interface PoeBudget { known: number; unknownSources: number }

/** PoE budget from version snapshots: counted per placement whose device reports a budget. */
export function poeBudget(v: Pick<RackVersion, 'doc' | 'deviceSnapshots'>): PoeBudget {
  const byId = new Map<string, DeviceSnapshot>(v.deviceSnapshots.map((s) => [s.id, s]));
  let known = 0;
  let unknownSources = 0;
  for (const p of v.doc.devices) {
    const s = byId.get(p.modelId);
    if (!s || s.missing) { unknownSources++; continue; }
    if (s.poeBudgetW != null) known += s.poeBudgetW;
    else if (budgetCapable(s)) unknownSources++;
  }
  return { known, unknownSources };
}

export function sumBudgets(list: PoeBudget[]): PoeBudget {
  return list.reduce((a, b) => ({ known: a.known + b.known, unknownSources: a.unknownSources + b.unknownSources }), { known: 0, unknownSources: 0 });
}

export const fmtNum = (n: number) => (Number.isInteger(n) ? n.toLocaleString() : n.toLocaleString(undefined, { maximumFractionDigits: 1 }));

export type { SummaryTotals };

export function fmtWhen(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
