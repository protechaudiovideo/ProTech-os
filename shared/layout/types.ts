// Layout (docs/features/layout.md): the design plan document, as the standalone ProTech Layout app stored it,
// minus what ProTech OS keeps elsewhere (the plan's name and job are columns; the PDFs are layout.plan_files rows).
// Coordinates are PDF points from the page's top-left, with the page's own rotation applied (what people see).

export type Pt = [number, number];

export interface LegendPos { x: number; y: number; scale: number; visible: boolean }

export interface Floor {
  id: string;
  name: string;
  /** layout.plan_files id */
  fileId: string;
  /** 0-based page in the PDF */
  pageIndex: number;
  /** page size as displayed (rotation applied), PDF points */
  widthPt: number;
  heightPt: number;
  /** source page rotation (0/90/180/270) */
  rotation: number;
  /** drawing scale, set from a known length (LAY-06) */
  ptsPerFt?: number;
  legend: LegendPos;
}

export interface Device {
  id: string;
  floorId: string;
  type: string;
  /** centre, page points from top-left */
  x: number;
  y: number;
  /** degrees */
  rot: number;
  /** multiplier (1 = default) */
  size: number;
  /** Drawing proportions are independent of measured equipment dimensions. */
  stretchX?: number;
  stretchY?: number;
  plate?: import('./plate').Plate;
  equipment?: import('./equipment').EquipmentLinks;
  photoIds?: string[];
  mediaBoxId?: string;
  mediaBoxVersion?: number;
  label?: string;
  wireLabel?: string;
  note?: string;
  status?: 'planned' | 'done';
  /** auto-placed, needs review (LAY-20) */
  flagged?: boolean;
}

export interface Room {
  id: string;
  floorId: string;
  name: string;
  /** Original stamp on the PDF. Avoid drawing a second copy over it. */
  printedName?: string;
  /** A recognized name without a reliable enclosure awaits a manual outline. */
  points: Pt[];
}

export interface Cable { id: string; floorId: string; points: Pt[]; color: string; label?: string }

export interface PlanDoc {
  /** document format, for later changes */
  schema: 1;
  /** title block address (defaults to the job's address) */
  address: string;
  /** "Created by" on the title block */
  designer: string;
  /** project-wide icon size (LAY-15) */
  iconScale: number;
  /** Total home area for residential placement across all sheets, in square feet. */
  homeSqft?: number;
  floors: Floor[];
  devices: Device[];
  rooms: Room[];
  cables: Cable[];
}

export function emptyDoc(fields: Partial<Pick<PlanDoc, 'address' | 'designer'>> = {}): PlanDoc {
  return { schema: 1, address: fields.address ?? '', designer: fields.designer ?? '', iconScale: 1, floors: [], devices: [], rooms: [], cables: [] };
}

/** A plan PDF as the editor sees it. */
export interface PlanFileInfo { id: string; name: string; size: number; pageCount: number; status: 'uploading' | 'ready' }

/** The job a plan belongs to (Rack Builder's JobInfo). */
export interface LayoutJob {
  id: string; name: string; number: string | null; status: string; customerId: string | null; customerName: string | null; address: string | null;
}

export interface PlanEdition {
  status?: 'current' | 'draft' | 'previous';
  issued?: boolean;
  folder?: string;
  /** A plan with no parent starts its own series. */
  seriesId?: string;
}

export interface PlanSummary extends PlanEdition {
  id: string; name: string; coreProjectId: string; version: number; floors: number; devices: number; updatedAt: string; updatedByName: string | null;
}

export interface PlanView extends PlanEdition {
  id: string;
  name: string;
  version: number;
  doc: PlanDoc;
  files: PlanFileInfo[];
  job: LayoutJob | null;
  updatedAt: string;
  updatedByName: string | null;
}

export interface LayoutHome { jobs: { job: LayoutJob; plans: PlanSummary[] }[] }

/** How the browser sends a plan PDF: through the server (small), or straight to private Blob (big). */
export type LayoutUploadPlan =
  | { id: string; mode: 'server'; url: string }
  | { id: string; mode: 'direct'; pathname: string; clientToken: string; completeUrl: string };

/** Plan PDFs up to 4 MB go through the server (Vercel's request limit); bigger ones straight to Blob. */
export const LAYOUT_SERVER_UPLOAD_BYTES = 4 * 1024 * 1024;
/** Largest plan PDF (scanned plan sets can be big). */
export const LAYOUT_MAX_FILE_BYTES = 200 * 1024 * 1024;
