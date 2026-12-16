import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { FILE_APPS } from '../datamove/files/apps';
import { env } from '../env';

// Match the launch inventory using only this environment's database and store.
// No file contents, names, URLs or folder paths are returned.
export async function referencedKeys(db: Db) {
  const keys = new Set<string>();
  for (const app of FILE_APPS) {
    const refs = await app.references(db);
    for (const key of refs.keys.keys()) keys.add(key);
  }
  const {rows} = await db.execute<{key:string|null}>(sql`
    select storage_key as key from core.files
    union all select storage_key from core.drive_items where status = 'ready'
    union all select storage_key from layout.plan_files where status = 'ready'
    union all select storage_key from datamove.files
    union all select storage_key from sign.uploads
    union all select 'proposals/' || storage_key from proposals.assets
    union all select audio_file_key from proposals.consultations
    union all select diagnostic->>'screenshotKey' from balances.runs
  `);
  for (const {key} of rows) if (key) keys.add(key);
  return keys;
}

type Page = {blobs: {pathname:string}[], hasMore:boolean, cursor?:string};
const labels = new Map([['protrack','Package Track'],['projects','Projects'],['inventory','Inventory'],['sign','Sign'],
  ['drive','Files'],['layout','Floor Plan Design'],['core','Platform'],['proposals','Proposals'],['photos','Photos'],
  ['balances','Account Balances'],['rackbuilder','Rack Builder'],['consultations','Consultations']]);

export async function matchReferences(keys: Set<string>, page: (cursor?:string)=>Promise<Page>) {
  const missing = new Set(keys);
  let cursor: string|undefined;
  for (let i=0; i<100; i++) {
    const result = await page(cursor);
    for (const blob of result.blobs) missing.delete(blob.pathname);
    if (!result.hasMore || !missing.size) {
      const grouped = new Map<string,number>();
      for (const key of missing) {
        const name = labels.get(key.split('/')[0]!) ?? 'Other';
        grouped.set(name,(grouped.get(name)??0)+1);
      }
      return {total:keys.size, missing:missing.size, groups:Array.from(grouped,([name,count])=>({name,count}))};
    }
    if (!result.cursor || cursor===result.cursor) break;
    cursor=result.cursor;
  }
  throw new Error('Incomplete file listing.');
}

export async function reviewStorage(db: Db) {
  const token = env().BLOB_READ_WRITE_TOKEN;
  if (!token) throw new Error('Private storage is unavailable.');
  const {list} = await import('@vercel/blob');
  const keys = await db.transaction(tx=>referencedKeys(tx),{accessMode:'read only',isolationLevel:'repeatable read'});
  const abortSignal = AbortSignal.timeout(42_000);
  return matchReferences(keys,cursor=>list({token, cursor, limit:1000, abortSignal}));
}
