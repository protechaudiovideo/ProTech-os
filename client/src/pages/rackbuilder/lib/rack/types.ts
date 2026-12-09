export type Category = 'networking' | 'amplification' | 'control' | 'power' | 'accessories';
export type RackType = 'wall' | 'floor' | 'swing';
export type FaceStyle = 'device' | 'blank' | 'vent' | 'shelf' | 'panel';

export interface DeviceModel {
  id: string;
  category: Category;
  name: string;
  /** Generic descriptor; sample library entries are not real product specs. */
  manufacturer: string;
  ru: number;
  /** null = unknown. Never coerce unknown to zero. */
  depthIn: number | null;
  watts?: number | null;
  face: FaceStyle;
  verified: boolean;
  /** db = ProTech library record; sample = legacy Phase 1 generic item; missing = not found in the loaded library. */
  source: 'db' | 'sample' | 'missing';
  categoryLabel?: string;
  /** Accepted photo-derived front panel drawing URL (pinned per saved version). Absent = schematic face. */
  artworkUrl?: string | null;
}

export interface Rack {
  id: string;
  name: string;
  heightU: number;
  type: RackType;
  depthIn: number;
}

export interface PlacedDevice {
  id: string;
  modelId: string;
  name: string;
  /** Lowest U occupied (U1 = bottom of rack). */
  uBottom: number;
}

export interface RackDoc {
  version: 1;
  rack: Rack;
  devices: PlacedDevice[];
  isSample?: boolean;
}

export interface PlacementResult {
  ok: boolean;
  reason?: string;
  warning?: string;
}

export const CATEGORY_LABEL: Record<Category, string> = {
  networking: 'Networking',
  amplification: 'Amplification',
  control: 'Control & Signal',
  power: 'Power',
  accessories: 'Accessories',
};

export const RACK_TYPE_LABEL: Record<RackType, string> = {
  wall: 'Wall mount',
  floor: 'Floor standing',
  swing: 'Swing-out wall',
};
