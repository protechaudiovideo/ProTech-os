import { sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { PROTECH_TENANT } from '../proposals/services/tenants';

export const canReadJobSign = (p: Principal) =>
  p.via !== 'device' && atLeast(p.access.sign ?? 'none', 'view') && hasScope(p, 'sign', 'view');

// A Sign envelope belongs to a customer. Only its issuing workflow can
// associate it with a job. Never infer the site from a title or customer.
// This is a document index, not a signature or a contract acceptance gate.
export const JOB_SIGN = sql`(
  with assignments as (
    select cd.sign_document_id as doc_id, cd.job_id, cd.customer_id, cd.id as portal_id,
      cd.accepted_at is not null and cd.signed_at is not null and cd.declined_at is null as portal_accepted
    from core.client_documents cd
    join core.change_orders co on co.id=cd.change_order_id and co.job_id=cd.job_id and co.id::text=cd.ref_id
    where cd.kind='change_order' and cd.sign_document_id is not null and co.status='sent'
    union all
    select sr.sign_document_id, coalesce(cd.job_id,h.core_project_id), sr.customer_id, cd.id,
      sr.status='accepted' and cd.accepted_at is not null and cd.signed_at is not null and cd.declined_at is null
    from proposals.signature_requests sr
    join proposals.publications pub on pub.id=sr.publication_id and pub.tenant_id=sr.tenant_id
      and pub.quote_id=sr.quote_id and pub.shared_at is not null
    join proposals.quotes q on q.id=sr.quote_id and q.tenant_id=sr.tenant_id and q.version=pub.quote_version
    join proposals.opportunities o on o.id=q.opportunity_id and o.tenant_id=q.tenant_id
    join proposals.clients c on c.id=o.client_id and c.tenant_id=o.tenant_id and c.customer_id=sr.customer_id
    left join core.client_documents cd on cd.kind='proposal' and cd.ref_id=q.id
    left join proposals.projects pp on pp.quote_id=q.id and pp.tenant_id=q.tenant_id
    left join proposals.job_handoffs h on h.project_id=pp.id
    where sr.tenant_id=${PROTECH_TENANT} and sr.status<>'stale' and q.status in ('presented','accepted','declined')
      and (q.status<>'accepted' or q.accepted_publication_id=pub.id)
      and (sr.status<>'accepted' or q.status='accepted')
      -- A pre-portal customer link can have an exact e-signature handoff
      -- without a portal record. A draft opportunity by itself is insufficient.
      and ((cd.id is not null and cd.customer_id=sr.customer_id)
        or (cd.id is null and sr.status='accepted' and h.method='e_signature'))
      and (o.core_project_id is null or o.core_project_id=coalesce(cd.job_id,h.core_project_id))
      and (pp.id is null or (pp.core_project_id=coalesce(cd.job_id,h.core_project_id)
        and pp.client_id=c.id and pp.opportunity_id=o.id))
      and (h.project_id is null or (h.tenant_id=q.tenant_id and h.quote_id=q.id
        and h.core_project_id=pp.core_project_id and h.method='e_signature'))
  )
  select a.* from assignments a
  join core.projects j on j.id=a.job_id and j.customer_id=a.customer_id
  join sign.documents s on s.id=a.doc_id and s.customer_id=j.customer_id
  where s.deleted_at is null and (s.status in ('Sent','Viewed','Partially Signed','Declined','Expired')
    or (s.status='Completed' and nullif(s.final_key,'') is not null and nullif(s.final_hash,'') is not null))
    -- A reused envelope is ambiguous even if only one reference passes
    -- the other checks. Keep its history on the original customer instead.
    and (select count(*) from core.client_documents d where d.sign_document_id=s.id)
      + (select count(*) from proposals.signature_requests r where r.sign_document_id=s.id) = 1
)`;
