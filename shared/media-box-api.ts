import type { MediaBoxDoc } from './media-box';

export interface MediaCatalogRow {
  id: string;
  name: string;
  brand?: string | null;
  model?: string | null;
  partNumber?: string | null;
  category?: string | null;
  productUrl?: string | null;
  manufacturerSpecs?: unknown;
  watts?: number | null;
  weightLb?: number | null;
  btu?: number | null;
  outlets?: number | null;
  networkPorts?: number | null;
  width?: number | null;
  height?: number | null;
  depth?: number | null;
  projectItemId?: string;
  location?: string | null;
  quantity?: number;
  reserved?: number[];
}
export interface MediaJobItem extends MediaCatalogRow {
  projectItemId: string;
  location: string | null;
  quantity: number;
}
export interface MediaBoxLibrary { catalog: MediaCatalogRow[]; equipment: MediaJobItem[] }
export interface MediaBoxSummary {
  id: string;
  jobId: string;
  boxModel: string;
  itemCount: number;
  job: { id: string; name: string; number: string | null; status: string; customerId: string | null; customerName: string | null; address: string | null };
  name: string;
  version: number;
  locked: boolean;
  lockedBy: string | null;
  updatedBy: string;
  updatedAt: string;
}
export interface MediaBoxView extends MediaBoxSummary {
  // Summary lock fields always describe the current head, even when an editor opens history.
  viewingVersion: number;
  viewingLockedBy: string | null;
  viewingCreatedAt: string;
  viewingCreatedBy: string;
  doc: MediaBoxDoc;
}
export interface MediaBoxHistory {
  lockedBy: string | null;
  version: number;
  createdBy: string;
  createdAt: string;
  action: 'create' | 'save' | 'restore' | 'duplicate' | 'lock' | 'unlock';
}
