// Rack Builder runs on ProTech OS's database pool. The app's code used one shared `db` (and `pool` for the
// artwork worker's session lock); these point at ProTech OS's. Tables live in the `rackbuilder` schema.
import { getDb, getPool } from '../db';

export const db = getDb();
export const pool = { connect: () => getPool().connect() };
export * from '@shared/schema/rackbuilder';
