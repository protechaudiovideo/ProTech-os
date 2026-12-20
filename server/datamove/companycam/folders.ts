import { Router } from 'express';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { companycamProjects as ledger, customers, projects, properties, photos } from '@shared/schema';
import type { Db } from '../../db';
import { currentPrincipal, requireAdmin } from '../../access/middleware';
import { editsAllPhotos } from '../../photos/service';
import { conflict, forbidden, parseBody } from '../../lib/http';
import { sha256 } from '../../lib/crypto';
import { audit } from '../../core/audit';
import { normName } from '../../crm/matching';

const clean = (s?: string | null) => (s ?? '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g,' ').trim();
const abbreviations: Record<string,string> = {
  street:'st', road:'rd', avenue:'ave', lane:'ln', drive:'dr', boulevard:'blvd', court:'ct', place:'pl',
  north:'n', south:'s', east:'e', west:'w', circle:'cir', terrace:'ter', highway:'hwy', parkway:'pkwy',
  pennsylvania:'pa', 'new jersey':'nj', delaware:'de', apartment:'unit', apt:'unit',
};
const street = (s?: string|null) => clean(s).split(' ').map(w => Object.hasOwn(abbreviations,w) ? abbreviations[w] : w).join(' ');
const region = (s?: string|null) => abbreviations[clean(s)] ?? clean(s);
const zip = (s?: string|null) => (s ?? '').trim().slice(0,5);
const parts = (...s: (string|null|undefined)[]) => s.filter(Boolean).join(', ');
const source = sql<string>`${photos.extra}->'companycam'->>'projectId'`;

function groupBy<T, K>(items: T[], key: (item: T) => K) {
  const result = new Map<K,T[]>();
  for (const item of items) {
    const k = key(item);
    const bucket = result.get(k);
    if (bucket) bucket.push(item);
    else result.set(k,[item]);
  }
  return result;
}

const assignedNote = 'Assigned in Photos after recovery.';
const stale=()=>conflict('The folder or destination changed. Refresh and review the selection again.');
const undoSchema=z.object({id:z.number().int().positive(),revision:z.string().length(64)});

const labelText=z.string().trim().refine(v=>!/(https?:|www[.]|\/\/|[\u0000-\u001f])/i.test(v),'Use plain text without links');
const albumSchema=undoSchema.extend({
  title:z.string().max(150).pipe(labelText),site:z.string().max(300).pipe(labelText),company:z.boolean(),
});
async function preview(db: Db) {
  const [groups, people, sites, jobs, rows, overrides] = await Promise.all([
    db.select().from(ledger).where(sql`(${ledger.decision}='unassigned' and ${ledger.customerId} is null and ${ledger.jobId} is null) or
      (${ledger.decision}='resolved' and ${ledger.method}='picked' and ${ledger.note}=${assignedNote})`).orderBy(ledger.id),
    db.select({ id: customers.id, name: customers.displayName, company: customers.companyName,
      email: customers.email, phone: customers.phone, mobile: customers.mobile }).from(customers)
      .where(and(isNull(customers.mergedIntoId),isNull(customers.removedAt),eq(customers.isActive,true))).orderBy(customers.id),
    db.select({ id: properties.id, owner: properties.customerId, line: properties.address1, unit: properties.address2,
      city: properties.city, state: properties.state, zip: properties.postalCode }).from(properties).orderBy(properties.id),
    db.select({ id: projects.id, owner: projects.customerId, site: projects.propertyId, name: projects.name,
      number: projects.number }).from(projects).orderBy(projects.id),
    db.select({ source, id:photos.id, file:photos.originalFileId, ref:photos.sourceRef, updated:photos.updatedAt, deleted:photos.deletedAt,
      customer:photos.customerId, job:photos.jobId }).from(photos).where(eq(photos.source,'companycam')).orderBy(photos.id),
    db.select({source, folder:photos.folderOverride}).from(photos).where(sql`${photos.folderOverride} is not null`),
  ]);
  // Original-import assignment/undo operates on a whole, unchanged source group.
  // Never pull manually refiled photos back, or split a folder with new arrivals.
  const refiled = new Set(overrides.flatMap(r => [r.source, r.folder?.archiveId]));
  const byProject = groupBy(rows, p=>p.source);
  const addresses = groupBy(sites, s=>s.owner);
  const work = groupBy(jobs, j=>j.owner);
  const history = groups.flatMap(g=>{
    if(refiled.has(g.ccId) || g.decision!=='resolved' || !g.customerId || g.verifyState!=='done') return [];
    const files=byProject.get(g.ccId) ?? [];
    if(!files.length || files.length!==g.verifiedLocalCount || files.length!==g.verifiedCcCount ||
        files.some(f=>f.deleted || f.customer!==g.customerId || f.job!==g.jobId)) return [];
    const client=people.find(c=>c.id===g.customerId);
    const job=jobs.find(j=>j.id===g.jobId);
    const a=g.address??{};
    const label=[client?.name,job?.number,job?.name].filter(Boolean).join(' · ') || 'Archived client';
    return [{id:g.id,revision:sha256(JSON.stringify([g,files,label])),name:g.name||'Unnamed project',
      address:parts(a.street_address_1,a.street_address_2,a.city,a.state,a.postal_code),count:files.length,label,
      cc:g.ccId, customerId:g.customerId, jobId:g.jobId}];
  });
  function matchesLookup(customerId:string,jobId:string|null,lookup:string){
    const client=people.find(c=>c.id===customerId);
    const places=addresses.get(customerId)??[];
    return !!client && [client.name,client.company,...places.map(p=>p.line)].some(v=>v?.toLowerCase().includes(lookup.toLowerCase())) &&
      (!jobId || work.get(customerId)?.some(j=>j.id===jobId && (!j.site || places.some(p=>p.id===j.site))));
  }
  const albums = groups.flatMap(g=>{
    const files = byProject.get(g.ccId) ?? [];
    if (g.jobId || !files.length || g.verifyState!=='done' || files.length!==g.verifiedLocalCount ||
        files.length!==g.verifiedCcCount || files.some(f=>f.job || f.deleted || f.customer!==g.customerId)) return [];
    const a=g.address??{};
    return [{id:g.id, name:g.name || 'Unnamed project',
      address:parts(a.street_address_1,a.street_address_2,a.city,a.state,a.postal_code),
      client:g.customerId ? people.find(c=>c.id===g.customerId)?.name ?? 'Archived client' : null,
      title:g.photoFolder?.title ?? '', site:g.photoFolder?.site ?? '', company:g.photoFolder?.company ?? false,
      revision:sha256(JSON.stringify([g,files]))}];
  });
  const companyIds=new Set(groups.filter(g=>g.photoFolder?.company).map(g=>g.ccId));
  const companyCount=rows.filter(r=>!r.deleted&&!r.customer&&!r.job&&companyIds.has(r.source)).length;
  const result = groups.flatMap(g=>{
    if(refiled.has(g.ccId) || g.decision!=='unassigned'||g.photoFolder?.company) return [];
    const files = byProject.get(g.ccId) ?? [];
    if (!files.length || files.some(f=>f.customer || f.job || f.deleted) ||
        g.verifyState!=='done' || files.length!==g.verifiedLocalCount || files.length!==g.verifiedCcCount) return [];
    const a = g.address ?? {};
    const address = parts(a.street_address_1,a.street_address_2,a.city,a.state,a.postal_code);
    const n = normName(g.name);
    const base = normName(g.name.split(/\s(?:[-–—]|\()/)[0]);
    const line = street(a.street_address_1);
    const suggestions = people.flatMap(c=>{
      const places = addresses.get(c.id) ?? [];
      const tasks = work.get(c.id) ?? [];
      const names = [c.name,c.company].map(normName).filter(Boolean);
      const name = !!n && names.includes(n);
      const contact = !!(g.contact?.email && c.email && g.contact.email.trim().toLowerCase()===c.email.trim().toLowerCase()) ||
        !!(g.contact?.phone && [c.phone,c.mobile].some(p=>p && p.replace(/\D/g,'').slice(-10)===g.contact!.phone!.replace(/\D/g,'').slice(-10) && p.replace(/\D/g,'').length>=10));
      const sameStreet = places.filter(s=>line && street(s.line)===line);
      const exact = sameStreet.filter(s=> {
        const z = zip(a.postal_code), city = clean(a.city);
        return street(s.unit)===street(a.street_address_2) && (!a.state || !s.state || region(a.state)===region(s.state))
          && (!z || !s.zip || z===zip(s.zip)) && (!city || !s.city || city===clean(s.city))
          && ((z && z===zip(s.zip)) || (city && city===clean(s.city)));
      });
      const locality = places.some(s=>line && line.split(' ')[0]===street(s.line).split(' ')[0] &&
        ((a.postal_code && zip(a.postal_code)===zip(s.zip)) || (a.city && clean(a.city)===clean(s.city))));
      const words = base?.split(' ') ?? [];
      const related = names.some(v=>v && (v===base || words.some(w=>w.length>=4 && v.split(' ').includes(w)))) ||
        tasks.some(t=>n && normName(t.name)===n);
      if (!name && !related && !contact && !sameStreet.length && !locality) return [];
      const label = c.company && c.company!==c.name ? c.name+' · '+c.company : c.name;
      const siteLabel = (s: typeof sites[number])=>parts(s.line,s.unit,s.city,s.state,s.zip);
      const dest = (j:typeof jobs[number]|null, reason:string)=>({
        customerId:c.id, jobId:j?.id ?? null, label:j ? label+' / '+[j.number,j.name].filter(Boolean).join(' ') : label,
        address: j && !j.site ? 'No job site recorded' : (j?.site ? places.filter(s=>s.id===j.site) : places).map(siteLabel).join(' · '),reason,
      });
      const atSite = tasks.filter(j=>exact.some(s=>s.id===j.site));
      const strong = !!(name && exact.length===1 && n!.split(' ').length>=2 && /\d/.test(line) && !/[()]/.test(g.name));
      const reason = exact.length?'Address':name?'Name':contact?'Contact':'Review';
      return [dest(null,strong && !tasks.length?'Name and address':reason),
        ...tasks.filter(j=>!j.site || places.some(s=>s.id===j.site)).map(j=>dest(j,
          strong && atSite.length===1 && atSite[0]===j?'Name and address':atSite.includes(j)?'Address':'Review'))];
    });
    const ranked = ['Name and address','Address','Name','Contact','Review'];
    suggestions.sort((x,y)=>ranked.indexOf(x.reason)-ranked.indexOf(y.reason));
    // Never bulk-select a shared site or competing client.
    if (new Set(suggestions.filter(s=>s.reason!=='Review').map(s=>s.customerId)).size>1)
      for (const s of suggestions) if(s.reason==='Name and address') s.reason='Address';
    const revision = sha256(JSON.stringify([g.updatedAt,g.ccId,g.name,g.address,g.contact,files,suggestions]));
    return [{id:g.id,name:g.name || 'Unnamed project',address,count:files.length,revision,suggestions,files,cc:g.ccId}];
  });
  return {groups:result,albums,companyCount,history,matchesLookup,total:rows.filter(r=>!r.deleted&&!r.customer&&!r.job).length,
    assigned:rows.filter(r=>!r.deleted&&(r.customer||r.job)).length};
}

const selection = z.object({moves:z.array(z.object({id:z.number().int().positive(),revision:z.string().length(64),
  customerId:z.string().uuid(),jobId:z.string().uuid().nullable(),lookup:z.string().trim().min(3).max(100).optional()})).min(1).max(150)});
export function archiveFolders(db:Db) {
  const r=Router();
  r.use(requireAdmin,(req,_res,next)=>{
    if (!editsAllPhotos(currentPrincipal(req))) throw forbidden();
    next();
  });
  r.get('/',async (_req,res)=>{
    const data=await preview(db);
    res.set('Cache-Control','private, no-store').json({total:data.total,assigned:data.assigned,albums:data.albums,companyCount:data.companyCount,
      history:data.history.map(({cc,customerId,jobId,...entry})=>entry),groups:data.groups.map(({files,cc,...group})=>group)});
  });
  r.post('/',async (req,res)=>{
    const {moves}=parseBody(selection,req);
    const actor=currentPrincipal(req);

    if(new Set(moves.map(m=>m.id)).size!==moves.length) throw stale();
    const moved=await db.transaction(async tx=>{
      const {groups,matchesLookup}=await preview(tx);
      const updates=moves.map(m=>{
        const group=groups.find(g=>g.id===m.id);
        if(!group || group.revision!==m.revision || !(m.lookup ? matchesLookup(m.customerId,m.jobId,m.lookup) :
          group.suggestions.some(s=>s.customerId===m.customerId && s.jobId===m.jobId))) throw stale();
        return {id:m.id,customerId:m.customerId,jobId:m.jobId,cc:group.cc,ids:group.files.map(f=>f.id)};
      });
      const batch=JSON.stringify(updates);
      const input=sql`jsonb_to_recordset(${batch}::jsonb) as b(id int, cc text, "customerId" uuid, "jobId" uuid, ids uuid[])`;
      const changed=await tx.execute(sql`update core.photos p set customer_id=b."customerId",job_id=b."jobId",
        updated_at=now(),updated_by_id=${actor.userId} from ${input}
        where p.id=any(b.ids) and p.source='companycam' and p.extra->'companycam'->>'projectId'=b.cc
        and p.deleted_at is null and p.job_id is null and p.customer_id is null`);
      const linked=await tx.execute(sql`update datamove.companycam_projects c set customer_id=b."customerId",job_id=b."jobId",
        decision='resolved',method='picked',resolved_at=now(),resolved_by_name=${actor.name},updated_at=now(),
        note='Assigned in Photos after recovery.' from ${input}
        where c.id=b.id and c.cc_id=b.cc and c.decision='unassigned' and c.customer_id is null and c.job_id is null`);
      const count=updates.reduce((sum,g)=>sum+g.ids.length,0);
      if(changed.rowCount!==count || linked.rowCount!==updates.length) throw stale();
      await audit(tx,req,{module:'photos',action:'photo.archive_assigned',before:{customerId:null,jobId:null,decision:'unassigned'},after:{updates}});
      return count;
    },{isolationLevel:'serializable'});
    res.json({moved,projects:moves.length});
  });
  r.post('/album',async(req,res)=>{
    const {id,revision,...photoFolder}=parseBody(albumSchema,req);
    await db.transaction(async tx=>{
      const {albums}=await preview(tx);
      const album=albums.find(a=>a.id===id && a.revision===revision);
      if (!album || (album.client!==null && photoFolder.company)) throw stale();
      const changed=await tx.update(ledger).set({photoFolder,updatedAt:new Date()})
        .where(and(eq(ledger.id,id),isNull(ledger.jobId)));
      if(changed.rowCount!==1) throw stale();
      await audit(tx,req,{module:'photos',action:'photo.album_updated',
        before:{id,title:album.title,site:album.site,company:album.company},after:{id,...photoFolder}});
    },{isolationLevel:'serializable'});
    res.json({saved:true});
  });
  r.post('/undo',async(req,res)=>{
    const {id,revision}=parseBody(undoSchema,req);
    const actor=currentPrincipal(req);
    const restored=await db.transaction(async tx=>{
      const {history}=await preview(tx);
      const group=history.find(g=>g.id===id && g.revision===revision);
      if(!group) throw stale();
      const changes=await tx.execute(sql`update core.photos set customer_id=null,job_id=null,updated_at=now(),updated_by_id=${actor.userId}
        where source='companycam' and extra->'companycam'->>'projectId'=${group.cc} and deleted_at is null
        and customer_id=${group.customerId} and job_id is not distinct from ${group.jobId}::uuid`);
      const reset=await tx.update(ledger).set({customerId:null,jobId:null,decision:'unassigned',method:null,
        resolvedAt:null,resolvedByName:null,note:null,photoFolder:null,updatedAt:new Date()})
        .where(and(eq(ledger.id,id),eq(ledger.note,assignedNote),eq(ledger.decision,'resolved')));
      if(changes.rowCount!==group.count || reset.rowCount!==1) throw stale();
      await audit(tx,req,{module:'photos',action:'photo.archive_unassigned',
        before:{id,customerId:group.customerId,jobId:group.jobId,count:group.count},after:{id,decision:'unassigned'}});
      return group.count;
    },{isolationLevel:'serializable'});
    res.json({restored});
  });
  return r;
}
