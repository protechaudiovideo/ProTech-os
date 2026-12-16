// Timeclock runs on ProTech OS's database pool; its tables are in the `timeclock` schema
// (shared/schema/timeclock.ts). Raw SQL names the schema (e.g. LOCK TABLE timeclock.time_entries).
import { getDb } from "../db";

export const db = getDb();
