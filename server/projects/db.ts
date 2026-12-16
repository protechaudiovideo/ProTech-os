// Projects runs on ProTech OS's database pool; its tables are in the `projects` schema (shared/schema/projects.ts).
import { getDb, getPool } from "../db";

export const db = getDb();
export const pool = getPool();
