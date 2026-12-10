// ProTrack runs on ProTech OS's database pool; its tables are in the `protrack` schema (shared/schema/protrack.ts).
// The app's pool limits (TRK-098) are ProTech OS's: see server/db.ts.
import { getDb } from "../db";

export const db = getDb();
