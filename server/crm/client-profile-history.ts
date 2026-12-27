// The parent archive remains the only current reference. Prior evidence follows
// that source through linking, merges and removal. It is never an import queue.
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, notFound } from '../lib/http';
import { seal, unseal } from '../lib/seal';

export const profileKey = (url: string) => sha256(JSON.stringify(['notion', url]));
export const sourceKeyInput = z.string().regex(/^[0-9a-f]{64}$/);
export const revisionInput = z.number().int().positive().max(2147483647);
const profile = z.object({
  kind: z.literal('profile'), name: z.string().min(1).max(300),
  url: z.string().regex(/^https:\/\/app\.notion\.com\/p\/[0-9a-f]{32}$/),
  preferred: z.string().max(300), communication: z.string().max(4000), updated: z.iso.date(),
  sections: z.array(z.object({title: z.string().min(1).max(160), items: z.array(z.string().max(6000)).max(150)})).max(50),
  sourceEditedAt: z.iso.datetime({ offset: true }).transform(value => new Date(value).toISOString()).optional(),
});
// A write precondition is not part of the source document or its fingerprint.
export const profileImport = profile.extend({ expectedRevision: revisionInput.optional() });
export type ProfileUpload = { entry: z.infer<typeof profileImport>; owner: string | null };

type Snapshot = {
  source_key: string; revision: number; as_of: string; sealed_data: string;
  recorded_at: Date | null; recorded_by: string | null;
};
function open(row: Snapshot) {
  try {
    const copy = profile.parse(unseal(row.sealed_data, null));
    if (copy.updated === row.as_of && profileKey(copy.url) === row.source_key) return copy;
  } catch { /* Never return private content or parser errors. */ }
  return null;
}

function checkOrder(row: Snapshot, next: ProfileUpload['entry']) {
  const previous = open(row);
  if (!previous) throw badRequest('The saved profile cannot be verified. Check the archive before replacing it.');
  const candidate = profile.parse(next);
  if (JSON.stringify(previous) === JSON.stringify(candidate)) return false;
  if (next.expectedRevision !== undefined && row.revision !== next.expectedRevision) {
    throw conflict('The profile changed. Check the latest revision before replacing it.');
  }
  if (next.updated < row.as_of) throw badRequest('A newer profile exists. Refresh the export.');
  if (previous.sourceEditedAt && next.sourceEditedAt) {
    if (next.sourceEditedAt <= previous.sourceEditedAt) throw conflict('A more recent or conflicting profile already exists.');
  } else if (next.updated === row.as_of && next.expectedRevision === undefined) {
    throw conflict('The profile changed on the same date. Verify the source and supply expectedRevision ' + row.revision + ' for this profile.');
  }
  return true;
}

// Applies run inside the existing archive transaction. Serialize infrequent
// batches, including the first write when no archive row exists to lock yet.
export async function saveProfiles(db: Db, uploads: ProfileUpload[], actor: string, apply: boolean) {
  if (!uploads.length) return;
  if (apply) await db.execute(sql`select pg_advisory_xact_lock(hashtext('crm:profile_import'))`);
  // Don't add evidence to a removed or merged client, even if an old archive
  // record still contains the former link. Hold the owner stable through apply.
  const owners = [...new Set(uploads.flatMap(({owner}) => owner ? [owner] : []))];
  if (owners.length) {
    const active = await db.execute(sql`select id from core.customers
      where id = any(${sql.param(owners)}::uuid[]) and removed_at is null and merged_into_id is null
      order by id ${apply ? sql`for share` : sql``}`);
    if (active.rows.length !== owners.length) throw conflict('The profile client was removed or merged. Check the source.');
  }
  const keys = uploads.map(u => profileKey(u.entry.url));
  const { rows } = await db.execute<Snapshot & { customer_id: string | null }>(sql`
    select source_key, customer_id, as_of::text, sealed_data, coalesce(profile_revision,1) as revision
    from core.client_archive where kind='profile' and source_key = any(${sql.param(keys)}::text[])
    order by source_key ${apply ? sql`for update` : sql``}`);
  const saved = new Map(rows.map(row => [row.source_key, row]));
  const replacements: string[] = [];
  const writes: { source_key: string; owner: string | null; data: string; as_of: string }[] = [];
  const links: { source_key: string; owner: string }[] = [];
  for (const { entry, owner } of uploads) {
    const key = profileKey(entry.url);
    const old = saved.get(key);
    if (old?.customer_id && old.customer_id !== owner) throw conflict('The client match changed. Refresh the export.');
    if (!old && entry.expectedRevision !== undefined) throw conflict('The expected profile is missing. Check the source.');
    if (old && !checkOrder(old, entry)) {
      if (owner && !old.customer_id) links.push({ source_key: key, owner });
      continue;
    }
    if (old) replacements.push(key);
    if (apply) writes.push({ source_key: key, owner, data: seal(profile.parse(entry)), as_of: entry.updated });
  }
  if (!apply) return;
  if (links.length) await db.execute(sql`
    update core.client_archive a set customer_id=x.owner, updated_at=now()
    from jsonb_to_recordset(${JSON.stringify(links)}::jsonb) as x(source_key text,owner uuid)
    where a.source_key=x.source_key and a.customer_id is null and a.kind='profile'`);
  if (replacements.length) await db.execute(sql`
    insert into core.client_profile_history (source_key, revision, as_of, sealed_data, recorded_at, recorded_by)
    select source_key, coalesce(profile_revision,1), as_of, sealed_data, profile_recorded_at, profile_recorded_by
    from core.client_archive where kind='profile' and source_key = any(${sql.param(replacements)}::text[])`);
  if (!writes.length) return;
  const result = await db.execute(sql`
    insert into core.client_archive as a (source_key,group_key,kind,customer_id,as_of,sealed_data,
      profile_revision,profile_recorded_at,profile_recorded_by)
    select source_key,source_key,'profile',owner,as_of,data,1,now(),${actor}
    from jsonb_to_recordset(${JSON.stringify(writes)}::jsonb) as x(source_key text,owner uuid,as_of date,data text)
    on conflict (source_key) do update set sealed_data=excluded.sealed_data, as_of=excluded.as_of,
      customer_id=coalesce(a.customer_id,excluded.customer_id), updated_at=now(),
      profile_revision=coalesce(a.profile_revision,1)+1, profile_recorded_at=now(), profile_recorded_by=excluded.profile_recorded_by
    where a.kind='profile' and a.group_key=excluded.group_key and a.as_of<=excluded.as_of
      and (a.customer_id is null or a.customer_id=excluded.customer_id)
      and a.source_key = any(${sql.param(replacements)}::text[])
    returning source_key`);
  if (result.rows.length !== writes.length) throw conflict('A newer or reassigned record exists. Refresh the export.');
}

type Lookup = { customerId: string; sourceKey?: string; revision?: number; limit: number; offset: number };
async function snapshots(db: Db, { customerId, sourceKey, revision, limit, offset }: Lookup) {
  return (await db.execute<Snapshot & { current: boolean }>(sql`
    with active as (
      select a.* from core.client_archive a join core.customers c on c.id=a.customer_id
      where a.kind='profile' and c.id=${customerId} and c.removed_at is null and c.merged_into_id is null
        ${sourceKey ? sql`and a.source_key=${sourceKey}` : sql``}
    )
    select * from (
      select source_key, coalesce(profile_revision,1) as revision, as_of::text, sealed_data,
        profile_recorded_at as recorded_at, profile_recorded_by as recorded_by, true as current from active
      union all
      select h.source_key, h.revision, h.as_of::text, h.sealed_data, h.recorded_at, h.recorded_by, false
      from core.client_profile_history h join active a using (source_key)
    ) versions ${revision ? sql`where revision=${revision}` : sql``}
    order by as_of desc, source_key, revision desc limit ${limit} offset ${offset}`)).rows;
}

function receipt(row: Snapshot & { current: boolean }, copy: ReturnType<typeof open>) {
  return {
    sourceKey: row.source_key, revision: row.revision, currentForSource: row.current, asOf: row.as_of,
    recordedAt: row.recorded_at, sourceEditedAt: copy?.sourceEditedAt ?? null, sourceUrl: copy?.url ?? null,
    verified: !!copy, sectionCount: copy?.sections.length ?? null, sha256: copy ? sha256(JSON.stringify(copy)) : null,
  };
}
export async function profileHistory(db: Db, query: Omit<Lookup, 'revision'>) {
  const rows = await snapshots(db, { ...query, limit: query.limit + 1 });
  const items = rows.slice(0, query.limit).map(row => receipt(row, open(row)));
  return { items, nextOffset: rows.length > query.limit ? query.offset + query.limit : null };
}
export async function profileRevision(db: Db, query: { customerId: string; sourceKey: string; revision: number }) {
  const [row] = await snapshots(db, { ...query, limit: 1, offset: 0 });
  if (!row) throw notFound();
  const copy = open(row);
  if (!copy) throw badRequest('Cannot verify this saved profile.');
  const adminPath = '/api/crm/customers/' + query.customerId + '/profile/history/' + row.source_key + '/' + row.revision;
  return { evidence: { ...receipt(row, copy), adminPath }, recordedBy: row.recorded_by, profile: copy };
}
