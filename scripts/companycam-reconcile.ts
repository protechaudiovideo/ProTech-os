// Operator-only read-only check. See docs/features/companycam-reconcile.md.
import { readFile } from 'node:fs/promises';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, closeDb } from '../server/db';
import { getStorage } from '../server/platform/files';
import { companyCamToken } from '../server/datamove/companycam/connection';
import { CompanyCamClient, API_BASE_DEFAULT, PER_PAGE, renditions, type CcPhoto } from '../server/datamove/companycam/client';
import { reconcile } from '../server/datamove/companycam/reconcile';

const id=z.string().regex(/^[A-Za-z0-9_-]+$/);
const inventory=z.object({companyId:id,projects:z.array(z.object({id,archived:z.boolean(),count:z.number().int().nonnegative()})).min(1)});
async function main(){
  const file=process.argv[2];
  if(!file || process.env.COMPANYCAM_FAKE || !process.env.BLOB_READ_WRITE_TOKEN) throw Error();
  const expected=inventory.parse(JSON.parse(await readFile(file,'utf8')));
  const db=getDb();
  const token=await companyCamToken(db);
  const storage=getStorage();
  if(!token || storage.kind!=='blob') throw Error();
  const client=new CompanyCamClient(token,{base:API_BASE_DEFAULT});
  if(String((await client.company()).id)!==expected.companyId) throw Error();
  const stored=(await db.execute<{id:string;project:string|null;key:string|null;size:number|null;digest:string|null;deleted:boolean}>(sql`
    select regexp_replace(p.source_ref,'^companycam:photo:', '') as id, p.extra->'companycam'->>'projectId' as project,
           f.storage_key as key, f.size::float8 as size, f.sha256 as digest, p.deleted_at is not null as deleted
    from core.photos p left join core.files f on f.id=p.original_file_id and f.module='photos'
    where p.source='companycam'`)).rows;
  async function* projects(){
    for(let page=1;;page++){
      const result=await client.projects(page);
      yield* result;
      if(result.length<PER_PAGE) break;
    }
  }
  async function* photos(project:string):AsyncGenerator<CcPhoto>{
    let cursor:string|null=null;
    const visited=new Set<string>();
    do {
      const result=await client.projectPhotos(id.parse(project),cursor);
      yield* result.items;
      cursor=result.next;
      if(cursor && visited.has(cursor)) throw Error();
      if(cursor) visited.add(cursor);
    } while(cursor);
  }
  const report=await reconcile(expected.projects,{
    projects:projects(), photos, stored,
    local:key=>storage.get(key),
    source:async (photo:CcPhoto)=>{
      const url=renditions(photo).original;
      return url ? (await client.download(url)).data : null;
    }
  });
  console.log(JSON.stringify(report));
  if(!report.complete) process.exitCode=1;
}
main().catch(()=>{ console.error('Incomplete CompanyCam check. Verify inventory, configuration and read access before retrying.'); process.exitCode=2; }).finally(closeDb);
