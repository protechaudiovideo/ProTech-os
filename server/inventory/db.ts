// Inventory runs on ProTech OS's database pool; its tables are in the `inventory` schema (shared/schema/inventory.ts).
import { getDb, getPool } from "../db";

export const db = getDb();
export const pool = getPool();
