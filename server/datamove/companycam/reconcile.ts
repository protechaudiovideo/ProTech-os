// Independent inventory and byte comparison. No import ledger or mutation capabilities.
import { createHash } from 'node:crypto';

type Project = { id:string; archived:boolean; count:number };
type Photo = { id:string; project_id?:string|null; status?:string|null; processing_status?:string|null };
type Stored = { id:string; project:string|null; key:string|null; size:number|null; digest:string|null; deleted:boolean };
type Reader<T extends Photo> = {
  projects: AsyncIterable<{id:string; archived?:boolean|null}>;
  photos: (project:string) => AsyncIterable<T>;
  stored: Stored[];
  local: (key:string) => Promise<Buffer|null>;
  source: (photo:T) => Promise<Buffer|null>;
};
const digest = (data:Buffer) => createHash('sha256').update(data).digest('hex');

export async function reconcile<T extends Photo>(roster:Project[], read:Reader<T>) {
  const issues: {reason:string; project:string|null; photo?:string}[] = [];
  const flag = (reason:string, project:string|null, photo?:string) => { issues.push({reason,project,photo}); };
  const projects = new Map(roster.map(p=>[p.id,p]));
  if (!roster.length || projects.size!==roster.length) throw Error('Missing or duplicate project inventory');
  const listed = new Set<string>();
  for await (const p of read.projects) {
    const id = String(p.id);
    if (listed.has(id)) throw Error('Unstable project pages');
    listed.add(id);
    const expected = projects.get(id);
    if (!expected) {
      flag('unexpected-project',id);
      projects.set(id,{id,archived:!!p.archived,count:-1});
    } else if (p.archived!=null && p.archived!==expected.archived) flag('archive-status',id);
  }
  const local = new Map(read.stored.map(r=>[r.id,r]));
  if (local.size!==read.stored.length) throw Error('Duplicate local references');
  const seen = new Set<string>();
  let verified=0;
  for (const p of projects.values()) {
    // Fetch archived projects explicitly even when omitted from the active listing.
    if (!listed.has(p.id) && !p.archived) flag('missing-active-project',p.id);
    let count=0;
    for await (const photo of read.photos(p.id)) {
      if (photo.status==='deleted') continue;
      const id=String(photo.id);
      if (!photo.id || seen.has(id)) throw Error('Invalid or duplicate source ID');
      seen.add(id);
      count++;
      const row=local.get(id);
      if (!row || row.deleted || !row.key) { flag('missing-local-original',p.id,id); continue; }
      if (row.project!==p.id || (photo.project_id!=null && String(photo.project_id)!==p.id)) {
        flag('wrong-project',p.id,id); continue;
      }
      if (['processing','pending'].includes(photo.processing_status??'')) { flag('pending',p.id,id); continue; }
      const bytes=await read.local(row.key).catch(()=>null);
      if (!bytes?.length || bytes.length!==row.size || digest(bytes)!==row.digest) {
        flag('unreadable-or-damaged',p.id,id); continue;
      }
      const source=await read.source(photo).catch(()=>null);
      if (!source?.length || digest(source)!==row.digest) { flag('source-unverified',p.id,id); continue; }
      verified++;
    }
    if (count!==p.count) flag('project-count',p.id);
  }
  for (const r of read.stored) if (!seen.has(r.id)) flag('local-only',r.project,r.id);
  if (!verified) flag('no-originals-verified',null);
  return {projects:projects.size, archived:roster.filter(p=>p.archived).length, sourcePhotos:seen.size,
    storedPhotos:local.size, verified, issues, complete:issues.length===0};
}
