/** One Projects equipment line. A staged line has a confirmed stock deduction. */
export type ProjectStockLine = {
  projectId: string;
  projectName: string;
  projectItemId: string;
  itemName: string;
  quantity: number;
  status: "reserved" | "review" | "staged";
  room: string | null;
  sku: string | null;
  inventoryItemId: string | null;
  locationName: string | null;
  onHand: number | null;
  available: number | null;
  inBinReady: string | null;
  pickupLocation1: string | null;
  updatedAt: string | null;
  /** Eligibility based on line state. Editing also requires Projects edit and a person. */
  canStage: boolean;
  canUndo: boolean;
  stagedAt: string | null;
  reason: string | null;
};

/** Physical stock in Inventory project folders and separate, unfulfilled Projects demand. */
export type ReservationOverview = {
  folders: Array<{
    id: string;
    name: string;
    locationId: string;
    locationSlug: string | null;
    slug: string | null;
    lineCount: number;
    unitCount: number;
    /** Physical rows whose original folder cannot be identified. */
    unknownCount: number;
    links: Array<{ projectId: string; projectName: string; lineCount: number }>;
  }>;
  connected: boolean;
  /** Omitted without the Projects connection and read access. */
  stockLines?: ProjectStockLine[];
  roomStock?: Array<{ projectId:string; projectName:string; reserved:number; pulled:number }>;
  pending: Array<{
    projectId: string;
    projectName: string;
    projectItemId: string;
    itemName: string;
    quantity: number;
  }>;
};
