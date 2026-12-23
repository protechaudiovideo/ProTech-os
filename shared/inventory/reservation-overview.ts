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
  roomStock?: Array<{ projectId:string; projectName:string; reserved:number; pulled:number }>;
  pending: Array<{
    projectId: string;
    projectName: string;
    projectItemId: string;
    itemName: string;
    quantity: number;
  }>;
};
