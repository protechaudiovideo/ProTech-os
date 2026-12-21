import { sql } from 'drizzle-orm';
import type { CustomerDocument } from '@shared/proposals/document';
import { SERVICE_CATALOG, cancelInstructions, recurrence } from '@shared/proposals/service-plans';
import type { Db } from '../db';
import type { ProposalAcceptedEvent } from '../proposals/os/accepted';

export const enrollmentEnabled = () => process.env.SERVICE_ENROLLMENT_ENABLED === 'true';

// Allow only new affirmative portal selections, tied to the exact publication and job.
// No scan of historical acceptances, legacy selections or imported project schedules.
export async function markServiceChoice(db:Db, publication:string, job:string, customer:string) {
  if (!enrollmentEnabled()) return;
  await db.execute(sql`insert into core.service_choices(publication_id,job_id,customer_id)
    values(${publication},${job},${customer}) on conflict do nothing`);
}
// A failed match must be visible to staff without blocking project acceptance or payment.
export async function flagSignedServiceReview(db:Db,e:ProposalAcceptedEvent) {
  if (!enrollmentEnabled() || !e.customerId || e.method!=='e_signature') return;
  await db.execute(sql`update core.service_choices sc set result='matching review'
    from proposals.publications p join proposals.quotes q on q.id=p.quote_id and q.accepted_publication_id=p.id
    where p.id=sc.publication_id and p.quote_id=${e.proposal.quoteId} and sc.customer_id=${e.customerId}
      and sc.result='awaiting signature'`);
}

export async function linkSignedServices(db:Db,e:ProposalAcceptedEvent) {
  if(!enrollmentEnabled() || !e.customerId || e.method!=='e_signature') return;
  const customer=e.customerId;
  await db.transaction(async tx=>{
    const [signed]=(await tx.execute<{publication_id:string;document:string;sign_document_id:string;property_id:string|null}>(sql`
      select sc.publication_id,p.document,s.sign_document_id,j.property_id from core.service_choices sc
      join proposals.publications p on p.id=sc.publication_id
      join proposals.quotes q on q.id=p.quote_id and q.accepted_publication_id=p.id
      join proposals.signature_requests s on s.publication_id=p.id and s.customer_id=sc.customer_id
      join core.projects j on j.id=sc.job_id and j.customer_id=sc.customer_id
      where sc.customer_id=${customer} and sc.job_id=${e.coreProjectId} and p.quote_id=${e.proposal.quoteId}
        and p.quote_version=${e.proposal.version} and s.status in ('signed','accepted')
        and sc.result='awaiting signature' for update of sc`)).rows;
    if(!signed)return flagSignedServiceReview(tx,e);
    const doc=JSON.parse(signed.document) as CustomerDocument;
    const chosen=doc.supportPlans.filter(p=>p.clientChoice && p.selected);
    const finish=async(result:string)=>{await tx.execute(sql`update core.service_choices set result=${result} where publication_id=${signed.publication_id}`);};
    if(!chosen.length) return finish('declined');
    if(chosen.some(p=>!p.tier || p.catalog!==SERVICE_CATALOG)) return finish('matching review');
    // Match a signed property against this account. Never fall back to its first address.
    const props=(await tx.execute<{id:string;address1:string;address2:string;city:string;state:string;postal_code:string}>(sql`
      select * from core.properties where customer_id=${customer} for update`)).rows.filter(p=>
        [p.address1,p.address2,[p.city,[p.state,p.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ')===doc.preparedFor.address);
    if(props.length!==1 || (signed.property_id && signed.property_id!==props[0]!.id)) return finish('site review');
    const prop=props[0]!;
    const sites=(await tx.execute<{id:string;property_id:string}>(sql`select id,property_id from core.service_sites where customer_id=${customer}
      and archived_at is null and (property_id=${prop.id} or property_id is null or address=${doc.preparedFor.address})`)).rows;
    if(sites.length>1 || (sites.length && sites[0]!.property_id!==prop.id)) return finish('site review');
    const site=sites[0]?.id??(await tx.execute<{id:string}>(sql`insert into core.service_sites(customer_id,property_id,name,address)
      values(${customer},${prop.id},${prop.address1},${doc.preparedFor.address}) returning id`)).rows[0]!.id;
    const ms=(await tx.execute<{id:string}>(sql`select id from core.invoice_milestones where job_id=${e.coreProjectId}
      and archived_at is null and trigger='substantial_completion' and is_service_completion and amount_cents>0`)).rows;
    let linked=0;
    for(const plan of chosen){
      const alarm=plan.tier==='intrusion'||plan.tier==='intrusion_fire';
      const family=alarm?'monitoring':'support';
      const amount=plan.cadence==='annual'?plan.annualCents:plan.monthlyCents;
      if(!amount || !plan.cadence)continue;
      const terms={name:plan.name, signer:e.signerName, signedAt:e.acceptedAt, document:signed.sign_document_id,
        publication:signed.publication_id, catalog:plan.catalog, ...plan.policy,
        cancellation:plan.policy?.cancellation||cancelInstructions,
        noticeDays:plan.policy?.cancellation?plan.policy.noticeDays:undefined, renewal:'automatic',
        benefits:[plan.description],terms:[plan.terms,doc.serviceTerms,recurrence(plan)].filter(Boolean).join('\n'),tax:'review'};
      const rows=await tx.execute(sql`insert into core.service_contracts(customer_id,site_id,job_id,proposal_ref,milestone_id,
        source_ref,family,tier,cadence,amount_cents,terms,acceptance,billing_owner,fire)
        values(${customer},${site},${e.coreProjectId},${signed.publication_id},${!alarm&&ms.length===1?ms[0]!.id:null},
        ${'signed:'+signed.publication_id+':'+family},${family},${plan.tier},${plan.cadence},${amount},${JSON.stringify(terms)}::jsonb,
        'accepted','stripe',${plan.tier==='intrusion_fire'}) on conflict do nothing returning id`);
      linked+=rows.rows.length;
    }
    await finish(linked===chosen.length?'linked':'matching review');
  });
}
