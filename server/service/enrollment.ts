import { createHash, randomBytes } from 'node:crypto';
import { Router, type Request } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import Stripe from 'stripe';
import type { Invoice } from '@shared/schema';
import { supportCard } from '@shared/support-contact';
import { termsVersion, priorityConsent, type MembershipPlan } from '@shared/service-membership';
import { localDate } from '../lifecycle/store';
import { cancelInstructions } from '@shared/proposals/service-plans';
import type { Db } from '../db';
import { env } from '../env';
import { badRequest, clientIp, conflict, notFound, parseBody } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { payGateway, stripeState, type StripeState } from '../money/stripe';
import { STRIPE_API_VERSION, STRIPE_TIMEOUT_MS } from '../proposals/services/payments/gateway';
import { enrollmentEnabled } from './service-choices';
import { serviceWebhookReady } from './billing-provider';
import { previewMembershipSample } from './membership-sample';
import { cancellationReview } from './billing-rules';
import { alertTeam, safetyPattern } from './operations';
import { createTicket } from './tickets';
import { requestUpgrade } from './membership-upgrades';

const hash=(input:string)=>createHash('sha256').update(input).digest('hex');
const unavailable=()=>conflict('Service enrollment is unavailable. You can still make ordinary project payments.');
const requireEnabled=()=>{if(!enrollmentEnabled())throw unavailable();};
type Agreement={
  id:string;number:number;version:number;customer_id:string;site_id:string;address:string;job_id:string|null;
  terms:{membership?:MembershipPlan;name?:string;terms?:string;benefits?:string[];signer?:string;document?:string;renewal?:string;cancellation?:string;noticeDays?:number;
    supportOwner?:string;channels?:string;hours?:string;responseMinutes?:number;urgentDays?:number;priority?:string;labor?:string;tripFee?:string;visits?:number;
    monitoring?:string;updates?:string;reviewsPerYear?:number};
  family:string;tier:string;amount_cents:number;cadence:string;starts:string|null;next_bill:string|null;
  acceptance:string;authorization:string;coverage:string;cancellation:string;cancel_on:string|null;
  paid_through:string|null;ends:string|null;method_summary:string|null;billing_owner:string;stripe_customer:string|null;stripe_subscription:string|null;
  email:string;token_hash:string;cleared:boolean;tax_status:string;collection:string;
};
const contractView=sql`select c.*, c.starts::text,c.ends::text,c.next_bill::text,c.paid_through::text,c.cancel_on::text,coalesce(nullif(s.address,''),s.name) as address from core.service_contracts c
  join core.service_sites s on s.id=c.site_id and s.customer_id=c.customer_id and s.archived_at is null`;
const nameOf=(c:Agreement)=>c.terms.name || c.tier.replaceAll('_',' ');
const amount=(c:Agreement)=>(c.amount_cents/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
const trigger=(c:Agreement)=>c.next_bill?'on '+c.next_bill:c.family==='monitoring'?'once the monitoring provider confirms activation':c.job_id?
  'when my substantial-completion payment clears in full':'on '+c.starts;
export function consentText(c:Agreement){
  if(c.terms.membership && (!c.next_bill || c.next_bill===c.terms.membership.starts)) return priorityConsent(c.terms.membership);
  const cadence=c.cadence==='annual'?'year':c.cadence==='quarterly'?'three months':'month';
  const renewal=c.terms.renewal==='fixed'?' through '+c.ends:' until canceled';
  return `I authorize ProTech Audio & Video to save my card or US bank account with Stripe and charge it without me present for ${nameOf(c)} at ${c.address}. Agreement #${c.number} v${c.version} costs ${amount(c)} ${trigger(c)}, then ${amount(c)} every ${cadence}${renewal}. ${c.terms.cancellation||cancelInstructions}${c.terms.noticeDays!=null&&!c.terms.membership?' Give '+c.terms.noticeDays+' days of notice.':''}`;
}
function offer(c:Agreement){
  const terms=consentText(c);
  return {key:hash(JSON.stringify([c.id,c.version,c.site_id,c.customer_id,c.terms.document,terms])),terms};
}
export async function depositAgreements(db:Db,inv:Invoice){
  if(!enrollmentEnabled() || inv.kind!=='deposit'||!inv.jobId||!inv.customerId||!inv.milestoneId)return [];
  return (await db.execute<Agreement>(sql`${contractView}
    join core.service_choices sc on sc.publication_id=c.proposal_ref and sc.customer_id=c.customer_id and sc.job_id=c.job_id
    join core.client_documents d on d.job_id=c.job_id and d.customer_id=c.customer_id and d.kind='proposal'
    join proposals.publications p on p.id=c.proposal_ref and p.quote_id=d.ref_id
    join core.invoice_milestones m on m.job_id=c.job_id and m.trigger='acceptance' and m.id=${inv.milestoneId} and m.archived_at is null
    where sc.result='linked' and d.invoice_id=${inv.id} and d.signed_at is not null and c.job_id=${inv.jobId}
    and c.customer_id=${inv.customerId} and c.billing_owner='stripe' and c.migration='native' and c.acceptance='accepted'
    and c.cancellation='none' and c.authorization='missing' and c.stripe_subscription is null and c.amount_cents>0 order by c.number`)).rows;
}
export async function depositOffers(db:Db,inv:Invoice){
  return (await depositAgreements(db,inv)).map(offer);
}

const payerSchema=z.object({payer:z.string().trim().min(2).max(150),email:z.string().trim().email().max(250).toLowerCase()});
export const depositConsentSchema=payerSchema.extend({offers:z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(2)});
type Payer=z.infer<typeof payerSchema>;
async function client(state:StripeState, writing=false) {
  if(!state.ready || (!state.fake && !state.webhookConfigured))throw unavailable();
  if(state.fake)return null;
  const secret=(env().STRIPE_SECRET_KEY||env().STRIPE_TEST_SECRET_KEY||'').trim();
  const stripe=new Stripe(secret,{apiVersion:STRIPE_API_VERSION as Stripe.LatestApiVersion,maxNetworkRetries:0,timeout:STRIPE_TIMEOUT_MS,telemetry:false});
  if(!process.env.STRIPE_SERVICE_ACCOUNT_ID || (await stripe.accounts.retrieveCurrent()).id!==process.env.STRIPE_SERVICE_ACCOUNT_ID) throw unavailable();
  if (writing && !await serviceWebhookReady(stripe,state.mode==='live')) throw unavailable();
  return stripe;
}
async function payerCustomer(db:Db,state:StripeState,customerId:string,email:string,stripe:Stripe|null) {
  const live=state.mode==='live';
  const [existing]=(await db.execute<{customer_ref:string}>(sql`select customer_ref from core.service_payers
    where customer_id=${customerId} and email=${email} and livemode=${live}`)).rows;
  if(existing)return existing.customer_ref;
  const key='service_payer_'+hash(JSON.stringify([customerId,email,live]));
  const ref=stripe?(await stripe.customers.create({email,metadata:{protech_customer:customerId}},{idempotencyKey:key})).id:'cus_fake'+key.slice(-12);
  const [saved]=(await db.execute<{customer_ref:string}>(sql`insert into core.service_payers(customer_id,email,livemode,customer_ref)
    values(${customerId},${email},${live},${ref}) on conflict(customer_id,email,livemode) do update set email=excluded.email returning customer_ref`)).rows;
  return saved!.customer_ref;
}
async function recordIntent(db:Db,agreements:Agreement[],payer:Payer,intent:string,customer:string,live:boolean){
  for(const c of agreements){
    const snapshot={customer:c.customer_id,site:c.site_id,address:c.address,version:c.version,terms:c.terms,amountCents:c.amount_cents,cadence:c.cadence,
      trigger:trigger(c),key:offer(c).key};
    await db.execute(sql`insert into core.service_authorizations(contract_id,version,payer,payer_email,terms,snapshot,intent_id,customer_ref,livemode)
      values(${c.id},${c.version},${payer.payer},${payer.email},${consentText(c)},${JSON.stringify(snapshot)}::jsonb,${intent},${customer},${live})
      on conflict(intent_id,contract_id) do nothing`);
  }
}
export async function prepareDepositConsent(db:Db,inv:Invoice,input:z.infer<typeof depositConsentSchema>,state:StripeState){
  const agreements=(await depositAgreements(db,inv)).filter(c=>input.offers.includes(offer(c).key));
  if(!agreements.length || agreements.length!==input.offers.length || !inv.customerId) throw conflict('Please reload and check the service agreement.');
  const stripe=await client(state,true);
  const customer=await payerCustomer(db,state,inv.customerId,input.email,stripe);
  return {customer,suffix:hash(JSON.stringify([input.payer,input.email,customer,input.offers])),
    record:(id:string)=>db.transaction(tx=>recordIntent(tx,agreements,input,id,customer,state.mode==='live'))};
}

const ref=(obj?:string|{id:string}|null)=>typeof obj==='string'?obj:obj?.id;
async function reusableMethod(state:StripeState,id:string,customer:string) {
  const stripe=await client(state);
  if(!stripe){
    const pi=await payGateway(state).retrievePaymentIntent(id);
    const pm=pi.payment_method;
    if(pi.status!=='succeeded'||pi.customer!==customer||pi.setup_future_usage!=='off_session'||!pm||typeof pm==='string'||!pm.id)return;
    return {id:pm.id,type:pm.type,mandate:pm.type==='card'?null:'mandate_fake',summary:pm.type==='card'?'Visa •4242':'Bank •6789'};
  }
  const intent=id.startsWith('pi_')?await stripe.paymentIntents.retrieve(id,{expand:['latest_charge','payment_method']}):
    await stripe.setupIntents.retrieve(id,{expand:['payment_method']});
  if(intent.status!=='succeeded'||intent.livemode!==(state.mode==='live')||ref(intent.customer)!==customer||
      (intent.object==='payment_intent'?intent.setup_future_usage:intent.usage)!=='off_session')return;
  const pm=intent.payment_method;
  if(!pm||typeof pm==='string'||ref(pm.customer)!==customer||pm.livemode!==intent.livemode)return;
  if(pm.type==='card'&&pm.card)return {id:pm.id,type:pm.type,mandate:null,summary:pm.card.brand+' •'+pm.card.last4};
  if(pm.type!=='us_bank_account'||!pm.us_bank_account)return;
  const charge='latest_charge' in intent?intent.latest_charge:null;
  const mandate=ref(intent.object==='setup_intent'?intent.mandate:typeof charge==='object'?charge?.payment_method_details?.us_bank_account?.mandate:null);
  if(!mandate)return;
  const authority=await stripe.mandates.retrieve(mandate);
  if(authority.livemode!==intent.livemode||authority.status!=='active'||authority.type!=='multi_use'||ref(authority.payment_method)!==pm.id)return;
  return {id:pm.id,type:pm.type,mandate,summary:(pm.us_bank_account.bank_name||'Bank')+' •'+pm.us_bank_account.last4};
}

// Called after verified webhooks or the private payment refresh. A processing ACH debit never qualifies.
export async function confirmServiceIntent(db:Db,type:string,id:string,live:boolean){
  if(!['setup_intent.succeeded','payment_intent.succeeded'].includes(type))return;
  const pending=(await db.execute<{id:string;contract_id:string;version:number;customer_ref:string;terms:string;created_at:Date}>(sql`
    select * from core.service_authorizations where intent_id=${id} and livemode=${live} and verified_at is null and revoked_at is null order by contract_id`)).rows;
  if(!pending.length)return;
  const state=await stripeState(db);
  if((state.mode==='live')!==live || !state.ready)throw unavailable();
  const customer=pending[0]!.customer_ref;
  const method=await reusableMethod(state,id,customer);
  if(!method)return;
  await db.transaction(async tx=>{
    for(const row of pending) {
      const [c]=(await tx.execute<Agreement>(sql`${contractView} where c.id=${row.contract_id} and c.version=${row.version}
        and c.cancellation='none' and c.acceptance='accepted' and c.billing_owner='stripe' for update of c`)).rows;
      if(!c||row.customer_ref!==customer||consentText(c)!==row.terms||(c.stripe_subscription&&c.stripe_customer!==customer))continue;
      const current=await tx.execute(sql`select id from core.service_authorizations where id=${row.id} and verified_at is null and revoked_at is null for update`);
      if(!current.rowCount)continue;
      await tx.execute(sql`update core.service_authorizations set revoked_at=now()
        where contract_id=${row.contract_id} and id<>${row.id} and created_at<=(select created_at from core.service_authorizations where id=${row.id}) and revoked_at is null`);
      const confirmed=await tx.execute(sql`update core.service_authorizations a set verified_at=now(),method_ref=${method.id},
        method_type=${method.type},mandate_ref=${method.mandate}
        where id=${row.id} and verified_at is null and revoked_at is null and not exists(
          select 1 from core.service_authorizations b where b.contract_id=a.contract_id and b.verified_at is not null and b.revoked_at is null)`);
      if(!confirmed.rowCount)continue;
      await tx.execute(sql`update core.service_contracts set "authorization"='valid',stripe_customer=${customer},stripe_method=${method.id},
        method_summary=${method.summary},
        updated_at=now() where id=${row.contract_id}`);
      await tx.execute(sql`insert into core.service_actions(contract_id,action,effective,reason,actor,details)
        values(${c.id},'authorize',current_date,'Payer authorized recurring payments','Payer',jsonb_build_object('version',${row.version}::integer,'evidence',${row.id}::text))`);
    }
  });
}

// One expiring bearer link per agreement. A replacement revokes all prior links.
// Store only its hash and bind the link to a CRM recipient and an immutable agreement version.
const validRecipient=(email:string)=>sql`exists(select 1 from core.customers u where u.id=c.customer_id
  and u.removed_at is null and u.merged_into_id is null and (lower(u.email)=${email} or lower(u.secondary_email)=${email}
  or exists(select 1 from core.contacts p where p.customer_id=u.id and lower(p.email)=${email})))`;
export async function issueServiceAccess(db:Db,contractId:string,actorId:string,email:string){
  requireEnabled();
  const base=env().APP_URL;
  if(!base || !base.startsWith('https://'))throw conflict('A secure service URL is required.');
  email=email.trim().toLowerCase();
  const token=randomBytes(32).toString('base64url');
  return db.transaction(async tx=>{
    const [c]=(await tx.execute<Agreement>(sql`${contractView} where c.id=${contractId} and ${validRecipient(email)} for update of c`)).rows;
    if(!c || !email)throw badRequest('Choose a contact on this account.');
    if(c.terms.membership && !(await tx.execute(sql`select id from core.service_invitations
      where contract_id=${c.id} and recipient=${email} and discarded_at is null`)).rowCount)
      throw conflict('Use the original invitation recipient.');
    const expiresAt=new Date(Date.now()+7*86400000).toISOString();
    await tx.execute(sql`update core.service_access set revoked_at=now() where contract_id=${c.id} and revoked_at is null`);
    await tx.execute(sql`insert into core.service_access(token_hash,contract_id,version,email,actor_id,expires_at)
      values(${hash(token)},${c.id},${c.version},${email},${actorId},${expiresAt})`);
    await tx.execute(sql`insert into core.service_actions(contract_id,action,effective,reason,actor,details)
      values(${c.id},'access',current_date,'Private link issued',${actorId},${JSON.stringify({email,expiresAt})}::jsonb)`);
    return {url:new URL('/service-access/'+token,base).href,expiresAt};
  });
}
async function access(db:Db,req:Request){
  const token=String(req.params.token);
  if(!/^[a-zA-Z0-9_-]{43}$/.test(token))throw notFound();
  const [a]=(await db.execute<{email:string;version:number;contract_id:string}>(sql`
    select * from core.service_access where token_hash=${hash(token)} and revoked_at is null and expires_at>now()`)).rows;
  if(!a)throw notFound();
  const [c]=(await db.execute<Agreement>(sql`${contractView} where c.id=${a.contract_id} and c.version=${a.version} and ${validRecipient(a.email)}`)).rows;
  if(!c)throw notFound();
  return {...c,email:a.email,token_hash:hash(token)};
}
function canSetUp(c:Agreement) {
  const plan=c.terms.membership;
  if(plan){
    // Re-check the approved offer when a link is opened and again under the signing lock.
    if(!c.cleared || c.collection==='hold' || !termsVersion(c.terms.document) ||
        plan.amount!==c.amount_cents || plan.cadence!==c.cadence || plan.address!==c.address.trim() ||
        !plan.starts || plan.starts!==c.starts || (!c.stripe_subscription && (plan.starts<localDate() || plan.starts!==c.next_bill)) ||
        !((plan.tax==='exempt'&&c.tax_status==='exempt')||(plan.tax==='inclusive'&&c.tax_status==='verified'))) return false;
  }
  return enrollmentEnabled() && !!c.terms.document && !!c.terms.cancellation && c.billing_owner==='stripe' && c.cancellation==='none' &&
    ['pending','accepted'].includes(c.acceptance) && c.amount_cents>0 &&
    (!!c.starts || !!c.job_id || c.family==='monitoring') && (c.terms.renewal==='automatic'||(c.terms.renewal==='fixed'&&!!c.ends));
}
export function enrollmentRoutes(db:Db) {
  const router=Router();
  router.use(async(req,res,next)=>{
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex,nofollow'});
    await rateLimit(db,'service-access:'+clientIp(req),80,15*60_000);
    next();
  });
  // @mcp skip Static public business contact. Never put service link data into the card.
  router.get('/support.vcf',(_req,res)=>{
    res.set({'Content-Type':'text/vcard; charset=utf-8','Content-Disposition':'attachment; filename="ProTech-24-7-Support.vcf"'});
    res.send(supportCard);
  });
  // @mcp skip Private sample redemption requires an expiring bearer token. Issuance is owner-only.
  router.post('/sample/preview',previewMembershipSample);
  // @mcp skip Private versioned service link for a single client contact.
  router.get('/:token',async(req,res)=>{
    const c=await access(db,req);
    // Setup confirms a payment method only. The first-paid date survives a later
    // refund or ACH return, so check the reconciled invoice in the same read.
    const rows=(await db.execute(sql`select l.period_start,l.period_end,l.status,l.paid_cents,l.refund_cents,l.paid_at,
      (w.first_paid=l.period_start and w.authorized_version=${c.version} and w.livemode=l.livemode
       and l.subscription_ref=${c.stripe_subscription} and l.status='paid' and l.paid_at is not null
       and l.paid_cents>0 and l.paid_cents=l.due_cents and l.refund_cents=0) as first_payment
      from core.service_ledger l left join core.service_billing_work w on w.contract_id=l.contract_id
      where l.contract_id=${c.id} and l.site_id=${c.site_id} order by l.period_start desc`)).rows;
    const firstPaymentConfirmed=!!c.terms.membership && c.family==='support' && c.tier==='priority' &&
      c.billing_owner==='stripe' && c.acceptance==='accepted' && c.coverage==='active' && rows.some(r=>r.first_payment===true);
    const receipts=rows.map(({first_payment,...receipt})=>receipt);
    const tickets=(await db.execute(sql`select t.number,t.status,t.scheduled_for,
      coalesce((select jsonb_agg(jsonb_build_object('body',i.body,'at',i.created_at) order by i.created_at)
      from core.service_interactions i where i.ticket_id=t.id and i.visible),'[]') as updates
      from core.service_tickets t join core.service_commitments cm on cm.ticket_id=t.id
      where t.site_id=${c.site_id} and t.customer_id=${c.customer_id} and cm.contract_id=${c.id} order by t.number desc`)).rows;
    const [proof]=(await db.execute(sql`select terms,verified_at from core.service_authorizations where contract_id=${c.id}
      and version=${c.version} and verified_at is not null and revoked_at is null`)).rows;
    const {name,benefits,terms,cancellation,noticeDays,renewal,supportOwner,channels,hours,responseMinutes,urgentDays,
      priority,labor,tripFee,visits,monitoring,updates,reviewsPerYear}=c.terms;
    const coverageDetails={supportOwner,channels,hours,responseMinutes,urgentDays,priority,labor,tripFee,visits,monitoring,updates,reviewsPerYear};
    const plan=c.terms.membership;
    const [signed]=plan && c.acceptance==='accepted'?(await db.execute<{name:string;at:Date;consent:string}>(sql`
      select details->>'signer' as name,created_at as at,details->>'consent' as consent from core.service_actions
      where contract_id=${c.id} and action='accept' and details->>'version'=${String(c.version)} order by id desc limit 1`)).rows:[];
    const edition=termsVersion(c.terms.document);
    if(plan && !edition)throw conflict('Contact ProTech for the original agreement.');
    const membership=plan?{...plan,termsVersion:edition,signed}:undefined;
    res.json({membership,firstPaymentConfirmed,name:name||nameOf(c),benefits,terms,coverageDetails,cancellation,noticeDays,renewal,number:c.number,version:c.version,address:c.address,
      amount:c.amount_cents,cadence:c.cadence,starts:c.starts,ends:c.ends,paidThrough:c.paid_through,coverage:c.coverage,
      nextBill:c.next_bill,method:c.method_summary,acceptance:c.acceptance,cancelOn:c.cancel_on,authorization:c.authorization,
      offer:canSetUp(c)?offer(c):null,receipts,tickets,proof});
  });
  // @mcp skip Only the invited customer can request a quote. Admins read its status in service_membership_list.
  router.post('/:token/upgrade-request',async(req,res)=>{
    const {tier}=parseBody(z.strictObject({tier:z.enum(['proactive','signature'])}),req);
    const initial=await access(db,req);
    const sent=await requestUpgrade(db,tier,async tx=>{
      // Serialize with signing, link reissue and parallel requests before checking access again.
      await tx.execute(sql`select id from core.service_contracts where id=${initial.id} for update`);
      const c=await access(tx,req);
      if(c.id!==initial.id || !canSetUp(c) || c.family!=='support' || c.tier!=='priority' ||
          c.acceptance!=='pending' || !c.terms.membership || c.stripe_subscription)throw notFound();
      return {id:c.id,version:c.version,number:c.number,email:c.email,plan:c.terms.membership};
    });
    if(!sent)throw conflict('We could not confirm the email. Please contact Ben directly.');
    res.json({status:'sent'});
  });
  // @mcp skip Customer-only action requires an expiring service link.
  router.post('/:token/request',async(req,res)=>{
    const c=await access(db,req);
    const input=parseBody(z.object({kind:z.enum(['support','change','cancel']),replyTo:z.number().int().positive().optional(),message:z.string().trim().min(1).max(1500),requestId:z.uuid()}),req);
    if(/password|passcode|api.?key|(?:\d[ -]?){13,19}/i.test(input.message))throw badRequest('Remove credentials and payment information from this message.');
    if(input.replyTo && input.kind!=='support')throw badRequest('Submit a separate cancellation or change request.');
    const ticket=await db.transaction(async tx=>{
      // Serialize a request with the worker's last eligibility check and invalidate stale admin previews.
      if(input.kind==='cancel') {
        await tx.execute(sql`select id from core.service_contracts where id=${c.id} for update`);
        await access(tx,req);
      }
      if(input.replyTo){
        const [match]=(await tx.execute<{id:string;number:number}>(sql`select t.id,t.number from core.service_tickets t
          join core.service_commitments m on m.ticket_id=t.id where m.contract_id=${c.id}
            and t.site_id=${c.site_id} and t.customer_id=${c.customer_id} and t.number=${input.replyTo} for update of t`)).rows;
        if(!match)throw notFound();
        const source='service-reply:'+c.id+':'+input.requestId;
        const added=await tx.execute(sql`insert into core.service_interactions(ticket_id,channel,body,visible,actor,source_ref)
          values(${match.id},'portal',${input.message},true,'Customer',${source}) on conflict do nothing`);
        if(added.rowCount){
          const safety=safetyPattern.test(input.message);
          await tx.execute(sql`update core.service_tickets set status=case when status in ('closed','resolved','waiting') then 'new' else status end,
              priority=case when ${safety} then 'urgent' else priority end,closed_at=null,resolved_at=null,updated_at=now() where id=${match.id}`);
          await tx.execute(sql`update core.service_commitments set safety=safety or ${safety},waiting=null,
            next_action='Respond to portal follow-up',confirmed_at=null,updated_at=now() where ticket_id=${match.id}`);
          if(safety)await alertTeam(tx,match.id);
        }
        return match.number;
      }
      const {ticket:t,deduped}=await createTicket(tx,{customerId:c.customer_id,siteId:c.site_id,jobId:c.job_id,channel:'portal',
        title:`Agreement #${c.number} · ${input.kind} request`,description:input.message,priority:input.kind==='support'?'normal':'urgent',
        sourceRef:'service-portal:'+c.id+':'+input.requestId,by:{userId:null,via:'person',name:'Service portal'},contactEmail:c.email});
      if(deduped && (t.title!==`Agreement #${c.number} · ${input.kind} request` || t.description!==input.message))
        throw conflict('Request ID already used.');
      if(!deduped){
        await tx.execute(sql`insert into core.service_commitments(ticket_id,contract_id,next_action)
          values(${t.id},${c.id},'Respond to service portal request') on conflict(ticket_id) do update set contract_id=excluded.contract_id`);
        await tx.execute(sql`insert into core.service_interactions(ticket_id,channel,body,visible,actor) values(${t.id},'portal',${input.message},true,'Customer')`);
        await tx.execute(sql`insert into core.service_actions(contract_id,action,effective,actor,reason) values(${c.id},${'request_'+input.kind},current_date,${c.email},${'Ticket #'+t.number})`);
        if(input.kind==='cancel'){
          // Preserve billing evidence, provider settings and paid coverage. A signed-in administrator
          // must apply the agreed cutoff or explicitly approve resumption after reviewing this ticket.
          await tx.execute(sql`update core.service_contracts set updated_at=clock_timestamp() where id=${c.id}`);
          await tx.execute(sql`update core.service_commitments set next_action=${cancellationReview}
            where ticket_id=${t.id} and not safety`);
          await tx.execute(sql`insert into core.service_billing_work(contract_id,state,reason)
            values(${c.id},'review',${cancellationReview}) on conflict(contract_id) do update
            set state='review',reason=excluded.reason,checked_at=null`);
        }
      }
      return t.number;
    });
    res.json({ticket});
  });
  // @mcp skip Customer-only action requires an expiring service link.
  router.post('/:token/setup',async(req,res)=>{
    const c=await access(db,req);
    const input=parseBody(payerSchema.extend({key:z.string(),consent:z.literal(true),accept:z.boolean()}),req);
    if(!canSetUp(c)||input.key!==offer(c).key||input.email!==c.email||(c.acceptance==='pending'&&!input.accept))throw conflict('Check the agreement, payer email and authorization.');
    const state=await stripeState(db);
    try {
      const stripe=await client(state,true);
      if(!stripe)throw unavailable();
      const customer=await payerCustomer(db,state,c.customer_id,input.email,stripe);
      if(c.stripe_subscription && c.stripe_customer!==customer)throw unavailable();
      const si=await stripe.setupIntents.create({customer,usage:'off_session',allowed_payment_method_types:['card','us_bank_account'],
        metadata:{protech_agreement:c.id,version:String(c.version)}},
        {idempotencyKey:'service_setup_'+hash(JSON.stringify([c.token_hash,input.key,input.payer,customer,c.method_summary]))});
      if(!si.client_secret||si.livemode!==(state.mode==='live')||ref(si.customer)!==customer||si.status==='succeeded')throw unavailable();
      await db.transaction(async tx=>{
        const lock=await tx.execute(sql`select c.id from core.service_contracts c join core.service_access a on a.contract_id=c.id and a.version=c.version
          where a.token_hash=${c.token_hash} and a.expires_at>now() and a.revoked_at is null and c.cancellation='none' for update of c`);
        if(!lock.rowCount)throw unavailable();
        const refreshed=await access(tx,req);
        if(!canSetUp(refreshed)||offer(refreshed).key!==input.key||refreshed.acceptance!==c.acceptance)throw unavailable();
        if(c.acceptance==='pending'){
          const signed=await tx.execute(sql`update core.service_contracts set acceptance='accepted',updated_at=now() where id=${c.id} and acceptance='pending' returning id`);
          if(!signed.rowCount)throw conflict('Already signed. Refresh your agreement.');
          await tx.execute(sql`insert into core.service_actions(contract_id,action,effective,actor,reason,details) values(
            ${c.id},'accept',current_date,${input.email},'Signed through service portal',${JSON.stringify({signer:input.payer,version:c.version,terms:c.terms,consent:offer(c).terms,offerKey:input.key})}::jsonb)`);
          // Record the signed recipient once. A new card or a reissued link must
          // never redirect a receipt or schedule another welcome.
          if(c.terms.membership && c.family==='support' && c.tier==='priority'){
            await tx.execute(sql`insert into core.service_membership_confirmations(contract_id,version,recipient,livemode)
              select ${c.id},${c.version},${c.email},${state.mode==='live'}
              from core.service_invitations where contract_id=${c.id} and recipient=${c.email} and discarded_at is null
              on conflict(contract_id) do nothing`);
          }
        }
        await recordIntent(tx,[c],input,si.id,customer,state.mode==='live');
      });
      res.json({secret:si.client_secret,publishableKey:state.publishableKey});
    } catch {throw unavailable();}
  });
  // @mcp skip Customer-only action requires an expiring service link.
  router.post('/:token/refresh',async(req,res)=>{
    const c=await access(db,req);
    const {id}=parseBody(z.object({id:z.string().regex(/^seti_[a-zA-Z0-9_]+$/).max(120)}),req);
    const [a]=(await db.execute<{livemode:boolean}>(sql`select livemode from core.service_authorizations where contract_id=${c.id}
      and version=${c.version} and intent_id=${id} and payer_email=${c.email} and revoked_at is null`)).rows;
    if(!a)throw notFound();
    await confirmServiceIntent(db,'setup_intent.succeeded',id,a.livemode).catch(()=>{throw unavailable();});
    res.json({ok:true});
  });
  return router;
}
