import { withItemQuantity } from '@shared/protrack-titles';
// Drafts remain outside the legacy vendor/bot claim queue. All paid options are quotes only.
import { Router, type Request } from 'express';
import multer from 'multer';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { atLeast } from '@shared/modules';
import { files, OPEN_RETURN_STATUSES, purchaseReturns } from '@shared/schema';
import { packages } from '@shared/schema/protrack';
import type { Db } from '../db';
import { currentPrincipal, requireAdmin, requireUser } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import { badRequest, conflict, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { sha256 } from '../lib/crypto';
import { getStorage, saveFile } from '../platform/files';
import { getLedgerItem, searchLedger } from './ledger';
import { detectCarrier, normalizeTracking, protrackOwnerFor } from './tracking';
import { MAX_LABEL_BYTES, guardReturnLabel, readLabel } from './returns';
import { quoteReturn, ratesConfigured } from './return-rates';
import { returnsChannel, slackConfigured } from './native-slack';
export { slackReturnRoutes } from './native-slack';

// No generic /files grant, even for a purchasing bot. Only the guarded reprint route can read this file.
const labelNamespace = 'native_return_label';

const text = (n: number) => z.string().trim().max(n);
const address = z.object({
  name: text(120).min(1), street1: text(150).min(1), street2: text(150).optional(), city: text(100).min(1),
  state: text(2).toUpperCase().regex(/^[A-Z]{2}$/), zip: text(10).regex(/^\d{5}(-\d{4})?$/),
}).strict();
const dim = z.number().positive().max(300);
const parcel = z.object({
  to: address, weightOz: z.number().positive().max(2400), lengthIn: dim, widthIn: dim, heightIn: dim,
});
const requestFields = z.object({
  item: text(500).min(1), qty: z.number().int().min(1).max(10000).default(1),
  ledgerId: uuidParam.nullish(), purpose: z.enum(['refund','replacement','repair','service']).default('refund'),
  note: text(2000).optional(), vendor: text(200).optional(), orderNumber: text(140).optional(),
}).strict();
const patch = requestFields.extend({
  qty: requestFields.shape.qty.removeDefault(), purpose: requestFields.shape.purpose.removeDefault(),
  ...parcel.shape, reference: text(160), carrier: text(50), tracking: text(80),
  pirateCents: z.number().int().min(1).max(500000).nullable(), updatedAt: z.string(),
}).partial();
// Partial patches must not silently supply defaults from the create schema.
const rate = z.object({ carrier: text(100).min(1), service: text(130).min(1), amountCents: z.number().int().positive() });
type Details = z.infer<typeof requestFields> & z.infer<typeof patch> & {
  rates?: z.infer<typeof rate>[]; quotedAt?: string; approvedRate?: z.infer<typeof rate>;
  approvedBy?: string; approvedAt?: string; slackContext?: string; requestHash?: string;
};
type DraftRow = {
  id: string; requested_by: string; source: 'app'|'slack'; source_key: string|null;
  status: 'draft'|'approved'|'label_ready'|'shipped'|'closed'|'cancelled';
  details: Details; label_file_id: string|null; label_sha: string|null; package_status?: string;
  package_id: string|null; created_at: Date|string; updated_at: Date|string;
};
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
const manager = (p: Principal) => atLeast(p.access.purchasing ?? 'none', 'edit');
const requester = (p: Principal) => manager(p) || atLeast(p.access.protrack ?? 'none', 'edit');
const changed = () => conflict('This request changed. Refresh and review the latest details.');
const duplicate = () => conflict('A return is already open for this item.', 'duplicate_return');
const describe = (r: DraftRow, p: Principal) => {
  const { rates, approvedRate, approvedBy, approvedAt, quotedAt, pirateCents, to, slackContext, requestHash, ...basic } = r.details;
  const thread = r.source_key?.split(':').at(-1);
  return {
    ...basic, id: r.id, source: r.source, status: r.status, createdAt: new Date(r.created_at), updatedAt: new Date(r.updated_at),
    hasLabel: !!r.label_file_id && r.status !== 'cancelled', packageStatus: r.package_status,
    ...(manager(p) ? { rates, approvedRate, approvedAt, quotedAt, pirateCents, to, slackContext,
      slackUrl: r.source === 'slack' && thread ? 'https://protechaudiovideo.slack.com/archives/' + returnsChannel + '/p' + thread.replace('.', '') : undefined } : {}),
  };
};
async function load(db: Db|Tx, id: string, p: Principal, lock = false) {
  const { rows: [r] } = await db.execute<DraftRow>(sql`select * from purchasing.native_returns
    where id = ${id} ${manager(p) ? sql`` : sql`and requested_by = ${p.userId}`} ${lock ? sql`for update` : sql``}`);
  if (!r) throw notFound();
  return r;
}

async function lineFor(tx: Tx, d: Details, exceptId?: string) {
  if (!d.ledgerId) return null;
  const line = await getLedgerItem(tx, d.ledgerId);
  if (!line || line.needsReview || line.source==='gmail' || !['purchase', 'pickup'].includes(line.kind))
    throw badRequest('Choose a confirmed purchase or pickup.');
  if (line.qty != null && d.qty > line.qty) throw badRequest('Quantity exceeds the original purchase.');
  d.vendor = line.vendor;
  d.orderNumber = line.orderNumber ?? undefined;
  // Same transaction-scoped lock as requestReturn() for orders placed in Purchasing.
  const key = line.orderLineId ?? line.id;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 73))`);
  if (line.orderLineId) {
    const [open] = await tx.select({ id: purchaseReturns.id }).from(purchaseReturns).where(and(
      eq(purchaseReturns.orderLineId, line.orderLineId), inArray(purchaseReturns.status, [...OPEN_RETURN_STATUSES]))).limit(1);
    if (open) throw duplicate();
  }
  const { rows } = await tx.execute<{status:string;qty:number;purpose:string}>(sql`
    select status, (details->>'qty')::int qty, details->>'purpose' purpose from purchasing.native_returns
    where (ledger_id=${line.id} or order_line_id=${line.orderLineId}) and status <> 'cancelled'
    ${exceptId ? sql`and id<>${exceptId}` : sql``}`);
  if (rows.some(r => r.status !== 'closed')) throw duplicate();
  const refunded = rows.reduce((n,r) => n + (r.purpose === 'refund' ? r.qty : 0), 0);
  if (line.qty != null && d.qty + refunded > line.qty) throw badRequest('Quantity exceeds the remaining purchase.');
  return line.orderLineId;
}

const version = sql`greatest(clock_timestamp(), updated_at + interval '1 millisecond')`;
function invalidate(d: Details) {
  delete d.rates; delete d.quotedAt; delete d.approvedRate; delete d.approvedBy; delete d.approvedAt;
}
function quoteInput(d: Details) {
  if (!d.vendor?.trim() || !d.reference?.trim()) throw badRequest('Confirm the vendor and return or service reference.');
  const result = parcel.safeParse(d);
  if (!result.success) throw badRequest('Confirm the destination, packed weight and all three dimensions.');
  return result.data;
}

async function logChange(db: Db|Tx, req: Request, row: DraftRow, action: string) {
  await audit(db, req, { module:'purchasing', action:'native_return.'+action, entity:'native_return', entityId:row.id,
    after:{ status:row.status, purpose:row.details.purpose, qty:row.details.qty, rate:row.details.approvedRate } });
}

export function nativeReturnRoutes(db: Db) {
  const r = Router();
  r.use(requireUser, (req,res,next) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session' || !requester(p)) return next(forbidden());
    res.set('Cache-Control','private, no-store');
    next();
  });
  r.param('id', (_req,_res,next,id) => next(uuidParam.safeParse(id).success ? undefined : notFound()));
  r.get('/', async (req,res) => {
    const p = currentPrincipal(req);
    const {rows} = await db.execute<DraftRow>(sql`select n.*, p.status package_status from purchasing.native_returns n
      left join protrack.packages p on p.id=n.package_id
      ${manager(p) ? sql`` : sql`where n.requested_by=${p.userId}`}
      order by (n.status in ('closed','cancelled')), n.updated_at desc limit 250`);
    res.json({ items:rows.map(row=>describe(row,p)), canCreate:true, canManage:manager(p), canApprove:p.isAdmin,
      ratesConfigured:ratesConfigured(), slackConfigured:slackConfigured() });
  });
  r.get('/ledger', async (req,res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0,120) : '';
    const items = q.length >= 2 ? await searchLedger(db,q) : [];
    res.json({ items: items.filter(i=>!i.needsReview && i.source!=='gmail' && (i.qty==null || i.qty>0) &&
      ['pickup','purchase'].includes(i.kind)).map(({id,item,qty,vendor,sku,orderNumber,date}) =>
      ({id,item,qty,vendor,sku,orderNumber,date})) });
  });
  r.post('/', async (req,res) => {
    const p = currentPrincipal(req);
    const {requestId,...input} = parseBody(requestFields.extend({requestId:uuidParam.optional()}),req);
    const d:Details=input;
    const key=requestId ? 'app:'+p.userId+':'+requestId : null;
    const row = await db.transaction(async tx=>{
      if(key){
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 72))`);
        d.requestHash=sha256(JSON.stringify(input));
        const {rows:[previous]}=await tx.execute<DraftRow>(sql`select * from purchasing.native_returns where source_key=${key}`);
        if(previous){
          if(previous.details.requestHash!==d.requestHash) throw conflict('This request was already saved. Review the original.');
          return previous;
        }
      }
      const line = await lineFor(tx,d);
      const {rows:[created]} = await tx.execute<DraftRow>(sql`insert into purchasing.native_returns
        (requested_by,source,source_key,ledger_id,order_line_id,details) values
        (${p.userId},'app',${key},${d.ledgerId ?? null},${line},${JSON.stringify(d)}::jsonb) returning *`);
      await logChange(tx,req,created,'created');
      return created;
    });
    res.status(201).json({draft:describe(row,p)});
  });
  r.get('/:id/label', async (req,res)=>{
    const row = await load(db,String(req.params.id),currentPrincipal(req));
    if (!row.label_file_id || row.status==='cancelled') throw notFound();
    const [file] = await db.select().from(files).where(and(eq(files.id,row.label_file_id),eq(files.entityId,row.id),
      eq(files.entity,'native_return'),eq(files.module,labelNamespace)));
    if (!file) throw notFound();
    const bytes = await getStorage().get(file.storageKey);
    if (!bytes) throw notFound('The label file is unavailable.');
    res.set({'Content-Type':file.contentType, 'Content-Disposition':'inline; filename="'+file.filename+'"',
      'X-Content-Type-Options':'nosniff'}).send(bytes);
  });
  r.use((req,_res,next)=>next(manager(currentPrincipal(req)) ? undefined : forbidden()));
  async function change(req:Request, action:string, mutate:(tx:Tx,row:DraftRow,d:Details)=>Promise<void>) {
    const p = currentPrincipal(req);
    return db.transaction(async tx=>{
      const row = await load(tx,String(req.params.id),p,true);
      if (['closed','cancelled'].includes(row.status)) throw conflict('This request is finished.');
      if (req.body?.updatedAt && req.body.updatedAt !== new Date(row.updated_at).toISOString()) throw changed();
      await mutate(tx,row,row.details);
      const {rows:[updated]} = await tx.execute<DraftRow>(sql`update purchasing.native_returns set
        status=${row.status}, details=${JSON.stringify(row.details)}::jsonb, ledger_id=${row.details.ledgerId ?? null},
        label_file_id=${row.label_file_id}, label_sha=${row.label_sha}, package_id=${row.package_id},
        updated_at=${version} where id=${row.id} returning *`);
      await logChange(tx,req,updated,action);
      return {draft:describe(updated,p)};
    });
  }

  r.patch('/:id',async(req,res)=>{
    const {updatedAt:_,...fields}=parseBody(patch,req);
    res.json(await change(req,'edited',async(tx,row,d)=>{
      if(row.status==='shipped') throw conflict('This package has already shipped.');
      const delta = Object.keys(fields).filter(k=>JSON.stringify(fields[k as keyof typeof fields] ?? null)!==JSON.stringify(d[k as keyof Details] ?? null));
      const material=delta.some(k=>!['note','tracking'].includes(k));
      if(row.status==='label_ready' && delta.some(k=>!['note','tracking','carrier'].includes(k))) throw conflict('A label is attached. Only the note, carrier and tracking can change.');
      Object.assign(d,fields);
      if (material && row.status!=='label_ready') {
        const line=await lineFor(tx,d,row.id);
        await tx.execute(sql`update purchasing.native_returns set order_line_id=${line} where id=${row.id}`);
        if (delta.some(k=>!['carrier','pirateCents','note','tracking'].includes(k))) {
          invalidate(d);
          if (fields.pirateCents===undefined) delete d.pirateCents;
        } else {delete d.approvedRate; delete d.approvedBy; delete d.approvedAt;}
        row.status='draft';
      }
    }));
  });

  r.post('/:id/quote',requireAdmin,async(req,res)=>{
    const {updatedAt}=parseBody(z.object({updatedAt:z.string().min(1)}).strict(),req);
    const row=await load(db, String(req.params.id), currentPrincipal(req));
    if(row.status!=='draft') throw conflict('Quotes are only available for drafts.');
    if(updatedAt!==new Date(row.updated_at).toISOString()) throw changed();
    const rates=z.array(rate).parse(await quoteReturn(quoteInput(row.details)));
    if(!rates.length) throw badRequest('No eligible rates were returned.');
    res.json(await change(req,'quoted',async(_tx,locked,d)=>{
      if(new Date(locked.updated_at).getTime()!==new Date(row.updated_at).getTime()) throw changed();
      d.rates=rates; d.quotedAt=new Date().toISOString();
    }));
  });

  r.post('/:id/approve',requireAdmin,async(req,res)=>{
    const {rateIndex}=parseBody(z.object({rateIndex:z.number().int().min(-1),updatedAt:z.string().min(1)}).strict(),req);
    res.json(await change(req,'approved',async(_tx,row,d)=>{
      if(row.status!=='draft') throw conflict('Only a draft can be approved.');
      quoteInput(d);
      if(rateIndex===-1 && !d.carrier) throw badRequest('Enter the Pirate Ship carrier and service.');
      const selected=rateIndex===-1
        ? d.pirateCents && {carrier:'Pirate Ship',service:d.carrier!,amountCents:d.pirateCents}
        : d.rates?.[rateIndex];
      if(!selected) throw badRequest('Choose a saved quote.');
      if(rateIndex!==-1 && (!d.quotedAt || Date.now()-Date.parse(d.quotedAt)>86400000)) throw conflict('Request a fresh rate.');
      d.approvedRate=selected;
      d.approvedBy=currentPrincipal(req).userId;
      d.approvedAt=new Date().toISOString();
      row.status='approved';
    }));
  });

  const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:MAX_LABEL_BYTES, files:1, fields:1, fieldSize:128}}).single('label');
  r.post('/:id/label',(req,res,next)=>upload(req,res,err=>next(err?badRequest('Upload a single label under 3 MB.'):undefined)),async(req,res)=>{
    if(!req.file) throw badRequest('Choose a label.');
    const label=await readLabel({base64:req.file.buffer.toString('base64'),contentType:req.file.mimetype});
    const digest=sha256(label.data);
    res.json(await change(req,'label_attached',async(tx,row,d)=>{
      if(row.label_file_id && row.label_sha===digest) return;
      if(!['draft','approved'].includes(row.status)) throw conflict('A label is already attached. Reprint the original.');
      await guardReturnLabel(tx,digest,true);
      const file=await saveFile(tx,{...label,module:labelNamespace,entity:'native_return',entityId:row.id,uploadedById:currentPrincipal(req).userId});
      row.label_file_id=file.id;
      row.label_sha=digest;
      if (d.approvedRate && d.approvedRate.carrier!=='Pirate Ship') d.carrier=d.approvedRate.carrier;
      row.status='label_ready';
    }));
  });

  r.post('/:id/status',async(req,res)=>{
    const {status}=parseBody(z.object({status:z.enum(['shipped','closed','cancelled']),updatedAt:z.string().optional()}).strict(),req);
    res.json(await change(req,status,async(tx,row,d)=>{
      if(status==='cancelled' && row.status==='shipped') throw conflict('An in-transit shipment cannot be cancelled here.');
      if(status==='closed' && row.status!=='shipped') throw conflict('Confirm shipping before closing the request.');
      if(status==='shipped'){
        if(row.status!=='label_ready') throw conflict('Attach the existing shipping label first.');
        const tracking=normalizeTracking(d.tracking??'');
        if(!/^[A-Z0-9]{8,40}$/.test(tracking)) throw badRequest('Enter a valid tracking number.');
        const owner=await protrackOwnerFor(tx,currentPrincipal(req).userId);
        if(!owner) throw conflict('No Package Track owner is available.');
        // Never repurpose an incoming shipment, or mark anything received/processed.
        const [pkg]=await tx.insert(packages).values({
          userId:owner, trackingNumber:tracking, carrier:detectCarrier(tracking,d.carrier), isReturn:true,
          name:withItemQuantity(d.item, d.qty), description:d.purpose+' shipment',
          poNumber:d.reference, deliveryLocation:d.vendor, status:'pending',fromEmail:false,
        }).onConflictDoNothing().returning({id:packages.id});
        if(!pkg) throw conflict('This tracking number already belongs to another package.');
        row.package_id=pkg.id;
        d.tracking=tracking;
      }
      row.status=status;
    }));
  });
  return r;
}
