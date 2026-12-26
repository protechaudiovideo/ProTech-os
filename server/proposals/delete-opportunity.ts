import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { hasScope } from '../access/middleware';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { conflict, notFound } from '../lib/http';
import { unseal } from '../lib/seal';
import { registerTool } from '../platform/mcp';
import { PROTECH_TENANT } from './services/tenants';

// A held import can have an accepted version with no local quote, or a won
// source stage while an employee still has a draft open. Check both copies.
async function checkSource(db: Db, sourceId: string) {
  // D-Tools can use the opportunity ID for its converted project.
  const project = await db.execute(sql`select 1 from core.projects where dtools_id=${sourceId}
    union all select 1 from proposals.dt_history where published and kind='project' and source_id=${sourceId}
    limit 1`);
  if (project.rows.length) throw conflict('This opportunity is linked to a D-Tools project.');
  const { rows } = await db.execute<{ source_id: string; payload: string }>(sql`
    with recent as (
      select distinct on (kind,source_id) source_id,sealed as payload from core.dt_sync_records
      where (kind='opportunity' and source_id=${sourceId}) or (kind='quote' and parent_id=${sourceId})
      order by kind,source_id,run_id desc
    )
    select source_id,payload from proposals.dt_history where published and (
      (kind='opportunity' and source_id=${sourceId}) or (kind='quote' and parent_id=${sourceId}))
    union all select * from recent`);
  for (const { source_id, payload } of rows) {
    let raw;
    try {
      raw = unseal<Record<string, unknown> | null>(payload, null);
    } catch {
      raw = null;
    }
    if (!raw || raw.id !== source_id) throw conflict('Could not verify the D-Tools record.');
    if (raw.acceptedDate || [raw.systemState, raw.state, raw.stage, raw.stageGroup].some(
      state => /^(won|accepted|approved)$/i.test(String(state).trim()),
    )) throw conflict('D-Tools records a win or acceptance for this opportunity.');
  }
}

async function checkLinks(db: Db, op: string) {
  const [hold] = (await db.execute<Record<string, boolean>>(sql`
    with versions as (
      select id from proposals.quotes where opportunity_id=${op} and tenant_id=${PROTECH_TENANT}
    ), visits as (
      select id,status,lease_owner from proposals.consultations
      where opportunity_id=${op} or quote_id in (select id from versions) for update
    ), pubs as (
      select id,shared_at from proposals.publications where quote_id in (select id from versions) for update
    )
    select
      exists(select from proposals.projects where opportunity_id=${op} or quote_id in (select id from versions))
      or exists(select from proposals.job_handoffs where quote_id in (select id from versions))
      or exists(select from proposals.change_order_links where kind='quote' and ref_id in (select id from versions))
      or exists(select from core.engineering_material_links where quote_id in (select id from versions)) as project,
      exists(select from pubs where shared_at is not null)
      or exists(select from proposals.publication_events where publication_id in (select id from pubs)
        and kind in ('offline_acceptance','signed_acceptance'))
      or exists(select from proposals.signature_requests where quote_id in (select id from versions))
      or exists(select from core.client_documents where kind='proposal' and ref_id in (select id from versions))
      or exists(select from core.proposal_conversations where quote_id in (select id from versions)) as shared,
      exists(select from core.lead_call_outcomes where opportunity_id=${op}) as booked,
      exists(select from visits where lease_owner is not null or status in ('received','transcribing','drafting'))
      or exists(select from proposals.consultation_runs where status='running' and
        (consultation_id in (select id from visits) or quote_id in (select id from versions)))
      or exists(select from proposals.estimate_runs where status='running' and source_id in (select id::text from visits))
      or exists(select from proposals.transcripts where opportunity_id=${op} and status='analyzing') as running,
      exists(select from core.engineering_tests where quote_id in (select id from versions)
        and (orders <> '[]'::jsonb or units <> '[]'::jsonb or assignee is not null or outcome is not null
          or history <> '[]'::jsonb or nullif(trim(finding_id),'') is null) for update) as bench
  `)).rows;
  if (!hold || hold.project) throw conflict('This opportunity is linked to project work.');
  if (hold.shared) throw conflict('A proposal has been shared with a client or has a signature record.');
  if (hold.booked) throw conflict('This opportunity is linked to a consultation booking.');
  if (hold.running) throw conflict('A consultation or estimate is in progress. Try again when it finishes.');
  if (hold.bench) throw conflict('An equipment test or order is linked to this opportunity.');
}

registerTool({
  name: 'proposals_delete_opportunity',
  module: 'proposals',
  access: 'write',
  strictInput: true,
  permitted: p => p.isAdmin && p.via !== 'device' && p.access.proposals === 'manage' && hasScope(p, 'proposals', 'manage'),
  description:
    'Admin only. Preview deletion using the opportunity id and rev from proposals_workspace. After explicit authorization for that opportunity, repeat with the returned confirmation to remove it and all proposal versions from the workspace. Keeps CRM and D-Tools records. Protected work cannot be deleted. Never sends.',
  input: {
    opportunityId: z.string().min(1).max(100).regex(/^[A-Za-z0-9_:.\-]+$/),
    expectedRev: z.int().nonnegative(),
    confirmation: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  },
  handler: async ({ opportunityId: op, expectedRev, confirmation }, { db, principal, req }) =>
    db.transaction(async tx => {
      // Same lock as the proposal writer and D-Tools refresh. No network work here.
      await tx.execute(sql`select pg_advisory_xact_lock(724001)`);
      const tenant = PROTECH_TENANT;
      const [row] = (await tx.execute<{
        id: string; name: string; client_id: string; client_name: string; stage: string;
        core_project_id: string | null; rev: string; source: string; dtools_id: string | null;
      }>(sql`
        select o.id,o.name,o.client_id,c.name client_name,o.stage,o.core_project_id,o.rev,o.source,o.dtools_id
        from proposals.opportunities o join proposals.clients c on c.tenant_id=o.tenant_id and c.id=o.client_id
        where o.tenant_id=${tenant} and o.id=${op} and o.deleted_at is null for update of o,c
      `)).rows;
      if (!row) throw notFound('Opportunity not found.');
      const changed = 'This opportunity or its proposals changed. Review it again before deleting.';
      if (Number(row.rev) !== expectedRev) throw conflict(changed);
      if (row.stage === 'won' || row.core_project_id) throw conflict('Won opportunities and projects are protected.');
      const { rows: versions } = await tx.execute(sql`
        select id,rev,status,source,dtools_id,number,version,
          (accepted_publication_id is not null or acceptance_snapshot is not null) as accepted
        from proposals.quotes where tenant_id=${tenant} and opportunity_id=${op} order by version for update`);
      if (versions.some(q => q.status === 'accepted' || q.accepted)) {
        throw conflict('This opportunity has an accepted proposal.');
      }
      await checkLinks(tx, op);
      if (row.dtools_id) await checkSource(tx, row.dtools_id);
      const digest = sha256(JSON.stringify([principal.userId, tenant, row, versions]));
      const result = {
        name: row.name, clientName: row.client_name, versions: versions.length,
        imported: row.source === 'dtools' || !!row.dtools_id, confirmation: digest,
      };
      if (!confirmation) return { ...result, deleted: false };
      if (confirmation !== digest) throw conflict(changed);
      // Retain the source identity and every version. A future sync must never
      // treat this record as a new opportunity or reintroduce it to the board.
      const now = new Date().toISOString();
      const updated = await tx.execute(sql`
        with workspace as (
          update proposals.tenants set revision=revision+1,updated_at=${now} where id=${tenant} returning revision
        )
        update proposals.opportunities set deleted_at=now(),updated_at=${now},rev=workspace.revision
        from workspace where tenant_id=${tenant} and id=${op} and rev=${expectedRev} and deleted_at is null returning id`);
      if (updated.rows.length !== 1) throw conflict(changed);
      await audit(tx, req, {
        module: 'proposals', action: 'proposals.delete_opportunity', entity: 'opportunity', entityId: op,
        before: { rev: expectedRev, stage: row.stage, versions: versions.map(q => q.id), imported: result.imported },
        after: { deleted: true },
      });
      return { ...result, deleted: true };
    }),
});
