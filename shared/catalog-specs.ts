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
  rack?: Partial<Record<'rackUnits' | 'depthIn' | 'weightLb' | 'networkPorts' | 'outletCount' | 'poeBudgetW', number>>;
}
