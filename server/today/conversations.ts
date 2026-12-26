import { sql } from 'drizzle-orm';
import type { Request } from 'express';
import { z } from 'zod';
import { easternDate } from '@shared/today';
import { conversationInput, conversationPrompt, dayAfter, nextConversation, type Conversation } from '@shared/today-decisions';
import { hasScope } from '../access/middleware';
import { isOperationsOwner } from '../access/owner';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { badRequest, conflict, forbidden } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { registerTodayProvider } from './registry';

const canSee = (p: Principal) => p.isAdmin && p.via !== 'device' && hasScope(p, 'crm', 'view') && hasScope(p, 'proposals', 'view');

// A presented offer is a reason to check the next step. It is never proof of a
// meeting, a successful send or a payment. Ignore old imports and superseded versions.
export async function proposalConversations(db: Db, p: Principal, today: string, only?: string) {
  if (!canSee(p) || !(await isOperationsOwner(db, p))) throw forbidden();
  const rows = (await db.execute(sql`
    select q.id "quoteId", q.rev::text revision, coalesce(h.version,0) as version,
      c.name as client, o.name as project, q.number, h.action, h.next_on::text "nextOn",
      h.silent_since::text "silentSince",
      coalesce(nullif(q.expires_on,'') < ${today},false) as expired,
      exists (select 1 from core.timeline_events e where e.customer_id=c.customer_id
        and e.kind in ('call','email','text') and e.occurred_at > h.updated_at) as "newActivity"
    from proposals.quotes q
    join proposals.opportunities o on o.id=q.opportunity_id and o.tenant_id=q.tenant_id and o.deleted_at is null
    join proposals.clients c on c.id=o.client_id and c.tenant_id=q.tenant_id
    left join core.client_documents d on d.ref_id=q.id and d.kind='proposal'
    left join core.proposal_conversations h on h.quote_id=q.id and h.quote_rev=q.rev
    where q.tenant_id=${PROTECH_TENANT} and q.status='presented' and q.dtools_id is null
      and q.source<> 'dtools' and o.stage not in ('won','lost','on_hold')
      and d.signed_at is null and d.accepted_at is null and d.declined_at is null
      and not exists (select 1 from proposals.quotes newer where newer.tenant_id=q.tenant_id
        and newer.opportunity_id=q.opportunity_id and
        (newer.status='accepted' or (newer.status='presented' and newer.version>q.version)))
      ${only ? sql`and q.id=${only}` : sql``}
    order by h.next_on nulls last,q.updated_at,q.id
  `)).rows as Omit<Conversation, 'href'>[];
  return rows.map(row => ({ ...row, href: '/proposals/quotes/' + encodeURIComponent(row.quoteId) }));
}

async function record(db: Db, p: Principal, req: Request, input: unknown) {
  const parsed = conversationInput.safeParse(input);
  if (!parsed.success) throw badRequest('Check the proposal, outcome and date.');
  const a = parsed.data;
  if (!canSee(p) || !hasScope(p,'crm','edit') || !hasScope(p,'proposals','edit') || (a.action === 'stop' && p.via !== 'session')) throw forbidden();
  const today = easternDate();
  if (a.action === 'booked' ? !a.date || a.date < today : a.date !== undefined) throw badRequest('A booked call needs a date today or later.');
  return db.transaction(async tx => {
    if (!(await isOperationsOwner(tx, p))) throw forbidden();
    await tx.execute(sql`select id from proposals.quotes where id=${a.quoteId} and tenant_id=${PROTECH_TENANT} for update`);
    const [row] = await proposalConversations(tx, p, today, a.quoteId);
    if (!row || row.version !== a.version || row.revision !== a.revision) throw conflict('The proposal or next step changed. Refresh Today.');
    if (a.action === 'contacted' && row.newActivity) throw conflict('Check recent contact before recording an unanswered follow-up.');
    if (a.action === 'contacted' && row.silentSince && dayAfter(row.silentSince,7) <= today) throw conflict('Decide whether to stop or book the next conversation.');
    const next = nextConversation(a.action,today,a.date,row.silentSince);
    await tx.execute(sql`
      insert into core.proposal_conversations (quote_id,quote_rev,version,action,next_on,silent_since,actor_id)
      values (${row.quoteId},${row.revision},${a.version + 1},${a.action},${next.nextOn},${next.silentSince},${p.userId})
      on conflict (quote_id) do update set quote_rev=excluded.quote_rev, version=excluded.version,
        action=excluded.action,next_on=excluded.next_on,silent_since=excluded.silent_since,
        actor_id=excluded.actor_id,updated_at=clock_timestamp()
    `);
    const state = { revision: row.revision, version: a.version+1, action:a.action, ...next };
    await audit(tx, req, { module:'proposals', action:'sales.conversation', entity:'quote', entityId:row.quoteId,
      before: { version:row.version, action:row.action, nextOn:row.nextOn }, after: state });
    return state;
  });
}

registerTodayProvider({
  id:'proposal-calls', roles:['admin'], module:'proposals', order:12,
  async load({db,principal,today}) {
    if (!canSee(principal) || !(await isOperationsOwner(db,principal))) return null;
    const items = (await proposalConversations(db,principal,today)).flatMap(row => {
      const prompt = conversationPrompt(row,today);
      return prompt ? [{id:row.quoteId, title:row.project, subtitle:prompt.label,
        badge:row.nextOn && row.nextOn < today ? 'Overdue' : null, href:row.href}] : [];
    });
    if (!items.length) return null;
    return { title:'Proposal follow-ups', count:items.length, items, empty:'No conversations due.' };
  },
});

registerTool({
  name:'proposals_conversations', module:'proposals', access:'read', permitted: canSee, strictInput:true,
  description:'Owner only. Review next calls for current presented proposals. Requires CRM and Proposals read. Includes private draft text when due. Nothing is sent. A missing reply is not proof of silence.',
  input:{ quoteId:z.string().min(1).max(200).optional() },
  async handler({quoteId},{db,principal}) {
    const today = easternDate();
    const rows = await proposalConversations(db,principal,today,quoteId);
    return rows.map(row => ({ ...row, prompt:conversationPrompt(row,today) }));
  },
});
registerTool({
  name:'proposals_record_conversation',module:'proposals',access:'write',strictInput:true,
  permitted:p=> canSee(p) && hasScope(p,'crm','edit'),
  description:'Owner only, CRM and Proposals write. Record a confirmed proposal review, existing scheduled call (booked with date), missed appointment, actual manual outreach (contacted) or client reply. Never sends, books externally, or changes quote status. Use current revision and version from proposals_conversations.',
  input:{...conversationInput.shape, action:z.enum(['reviewed','booked','missed','contacted','replied'])},
  handler:(a,{db,principal,req})=>record(db,principal,req,a),
});

export const recordConversation = record;
