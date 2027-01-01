import type { PowerInfo } from './power-data/types';

/** Read-only evidence from the public product page. Never part of a product write. */
export interface ManufacturerSpecs {
  status: 'pending' | 'ready' | 'review';
  fields: Record<string, string>;
  url: string | null;
  dataSheetUrl?: string;
  checkedAt: string | null;
  reason?: string;
  power?: PowerInfo;
  portReview?: PortReview;
  rack?: Partial<Record<'rackUnits' | 'depthIn' | 'weightLb' | 'networkPorts' | 'outletCount' | 'poeBudgetW', number>>;
}

/** Unconfirmed cable groups, never a set of assignable ports. */
export interface PortReview {
  status: 'review';
  groups: PortEvidence[];
  conflicts: string[];
}
export interface PortEvidence {
  kind: import('./signal-types').SignalKind | 'network' | 'power';
  direction: 'in' | 'out' | 'unknown';
  count: number;
  face?: 'front' | 'rear' | 'side';
  label: string;
  field: string;
  value: string;
  source: 'page' | 'sheet' | 'unresolved';
}
