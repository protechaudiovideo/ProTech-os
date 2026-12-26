import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { NOTES_ONLY } from '@shared/consultations';
import { hasScope } from '../access/middleware';
import { audit } from '../core/audit';
import { lockProtection } from '../engineering/protection';
import { conflict } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { PROTECH_TENANT } from './services/tenants';

const id = z.string().min(1).max(100);
registerTool({
  name: 'proposals_discard_test_opportunity',
  module: 'proposals',
  access: 'write',
  strictInput: true,
  permitted: (p) =>
    p.isAdmin &&
    p.access.proposals === 'manage' &&
    hasScope(p, 'proposals', 'manage') &&
    hasScope(p, 'crm', 'view'),
  description:
    'Admin only. Preview removal of a duplicate internal test opportunity generated solely by one consultation. Provide every quote ID and revision oldest first, and the separate D-Tools quote to keep for this customer. Only pass confirmDelete:true after explicit owner authorization to permanently delete the listed drafts. Automatically computed network snapshots are discarded with drafts. Only untouched system-generated bench checks may be discarded. Applied plans and test activity are protected. Preserves recording, CRM, D-Tools, activity and usage receipts. Never sends.',
  input: {
    opportunityId: id,
    consultationId: z.string().uuid(),
    keepQuoteId: id,
    versions: z
      .array(z.object({ id, rev: z.number().int().positive() }).strict())
      .min(1)
      .max(50),
    confirmDelete: z.literal(true).optional(),
  },
  handler: async (
    { opportunityId: op, consultationId: c, versions, keepQuoteId: keep, confirmDelete },
    { db, req },
  ) =>
    db.transaction(async (tx) => {
      const ids = versions.map((v) => v.id);
      const list = sql.join(
        ids.map((v) => sql`${v}`),
        sql`,`,
      );
      await tx.execute(sql`select pg_advisory_xact_lock(724001)`);
      const row = (
        await tx.execute(sql`select o.id from proposals.opportunities o
      join proposals.clients a on a.id=o.client_id and a.tenant_id=o.tenant_id
      join proposals.consultations s on s.customer_id=a.customer_id and s.opportunity_id=o.id
      join proposals.clients b on b.customer_id=s.customer_id and b.tenant_id=o.tenant_id
      join proposals.opportunities orig on orig.client_id=b.id and orig.tenant_id=o.tenant_id and orig.id<>o.id
      join proposals.quotes k on k.opportunity_id=orig.id and k.tenant_id=o.tenant_id
      where o.deleted_at is null and orig.deleted_at is null and o.tenant_id=${PROTECH_TENANT} and o.id=${op} and o.stage in ('estimating','discovery')
        and o.dtools_id is null and o.source='' and o.core_project_id is null
        and k.id=${keep} and k.source='dtools' and k.dtools_id is not null
        and s.id=${c} and s.status='draft_ready' and s.quote_id=${ids.at(-1)!} and s.lease_owner is null
      for update of o,s,k`)
      ).rows[0];
      if (!row)
        throw conflict('Check the original D-Tools quote, test opportunity, consultation and latest version.');
      const quotes = (
        await tx.execute(sql`select id,number,rev,status,source,dtools_id,parent_quote_id,source_transcript_id
      from proposals.quotes where opportunity_id=${op} order by version for update`)
      ).rows;
      if (
        quotes.length !== ids.length ||
        quotes.some(
          (q, i) =>
            q.id !== ids[i] ||
            Number(q.rev) !== versions[i]!.rev ||
            q.status !== 'open' ||
            q.source !== '' ||
            q.dtools_id ||
            q.source_transcript_id ||
            q.parent_quote_id !== (ids[i - 1] ?? null),
        )
      )
        throw conflict('The full open version chain and revision numbers must match.');
      const protection = await lockProtection(tx, ids[0]!);
      if (protection.status !== 'internal') throw conflict(protection.reasons.join(' '));
      // A manual check has no finding ID. Never remove it, any recorded
      // outcome or any evidence of sourcing, assignment changes or testing.
      const tasks = (
        await tx.execute(sql`select id, (nullif(trim(finding_id),'') is null
          or outcome is not null or resolution_basis is not null or history <> '[]'::jsonb
          or orders <> '[]'::jsonb or units <> '[]'::jsonb) as protected
        from core.engineering_tests where quote_id in (${list}) for update`)
      ).rows;
      if (tasks.some((t) => t.protected))
        throw conflict('A manual bench task or recorded test activity must be preserved.');
      const holds = (
        await tx.execute(sql`select
       (select count(distinct quote_id) from proposals.consultation_runs where consultation_id=${c} and kind='draft' and quote_id in (${list})) as drafts,
       exists(select from proposals.consultation_runs where (consultation_id=${c} and status='running') or (consultation_id<>${c} and quote_id in (${list})))
       or exists(select from proposals.consultations where id<>${c} and (opportunity_id=${op} or quote_id in (${list})))
       or exists(select from proposals.estimate_runs where source_id=${c} and status='running')
       or exists(select from proposals.quotes where parent_quote_id in (${list}) and opportunity_id<>${op})
       or exists(select from proposals.transcripts where opportunity_id=${op} or applied_quote_id in (${list}))
       or exists(select from proposals.publications where quote_id in (${list}))
       or exists(select from proposals.change_order_links where kind='quote' and ref_id in (${list}))
       or exists(select from proposals.job_handoffs where quote_id in (${list}))
       or exists(select from core.client_documents where kind='proposal' and ref_id in (${list}))
       or exists(select from core.proposal_conversations where quote_id in (${list}))
       or exists(select from core.engineering_material_links where quote_id in (${list})) as blocked,
       exists(select from core.network_plans where quote_id in (${list}) and (applied or stale)) as planned,
       (select count(*) from core.network_plans where quote_id in (${list})) as snapshots`)
      ).rows[0];
      if (holds?.planned) throw conflict('An applied or stale network plan must be preserved.');
      if (!holds || holds.blocked || Number(holds.drafts) !== ids.length)
        throw conflict('Linked work or missing consultation provenance prevents deletion.');
      const summary = {
        automaticBenchChecks: tasks.length,
        automaticNetworkSnapshots: Number(holds.snapshots),
        opportunityId: op,
        consultationId: c,
        keepQuoteId: keep,
        versions: quotes.map((q) => ({ id: q.id, number: q.number, rev: Number(q.rev) })),
      };
      if (!confirmDelete) return { ...summary, deleted: false };
      await tx.execute(sql`update proposals.consultations set draft=null,open_questions='[]'::jsonb,quote_id=null,opportunity_id=null,
       status='needs_person',status_reason=${NOTES_ONLY},attempts=0,updated_at=now() where id=${c}`);
      await tx.execute(
        sql`update proposals.consultation_runs set quote_id=null where consultation_id=${c} and quote_id in (${list})`,
      );
      await tx.execute(sql`update core.inbox_items set status='expired',updated_at=now(),remind_at=null
      where dedupe_key=${'consultation:' + c} and source='proposals' and created_by_kind='system' and status='open'`);
      if (tasks.length) {
        const taskIds = sql.join(
          tasks.map((t) => sql`${t.id}`),
          sql`,`,
        );
        const dropped = await tx.execute(
          sql`delete from core.engineering_tests where id in (${taskIds}) and quote_id in (${list}) returning id`,
        );
        if (dropped.rows.length !== tasks.length) throw conflict('Test tasks changed during cleanup.');
      }
      const deleted = await tx.execute(
        sql`delete from proposals.quotes where opportunity_id=${op} and id in (${list}) returning id`,
      );
      const removed = await tx.execute(
        sql`delete from proposals.opportunities where id=${op} and tenant_id=${PROTECH_TENANT} returning id`,
      );
      if (deleted.rows.length !== ids.length || removed.rows.length !== 1)
        throw conflict('The test records changed.');
      await tx.execute(
        sql`update proposals.tenants set revision=revision+1,updated_at=${new Date().toISOString()} where id=${PROTECH_TENANT}`,
      );
      await audit(tx, req, {
        module: 'proposals',
        action: 'proposals.discard_test_opportunity',
        entity: 'opportunity',
        entityId: op,
        before: summary,
        after: { deleted: true, keepQuoteId: keep },
      });
      return { ...summary, deleted: true };
    }),
});
