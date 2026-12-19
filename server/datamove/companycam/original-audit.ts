// Read-only, resumable verification of Photos originals. This deliberately never calls
// the importer's "verify" phase, which can repair files and skips unresolved projects.
import { and, eq, gte, inArray, or, sql } from 'drizzle-orm';
import { companycamConnection, companycamProjects, companycamRuns, files, integrationSettings, photos } from '@shared/schema';
import type { Db } from '../../db';
import { env } from '../../env';
import { randomToken, sha256 } from '../../lib/crypto';
import { getStorage } from '../../platform/files';
import { API_BASE_DEFAULT, CompanyCamClient, CompanyCamError, CompanyCamRateLimited, PER_PAGE, renditions, tuning, type CcPhoto } from './client';
import { companyCamToken } from './connection';

const BATCH = 20;
const WORKERS = 4;
const BUDGET_MS = 20_000;
const validId = (id: unknown) => (typeof id === 'string' || typeof id === 'number') && /^[A-Za-z0-9_-]{1,128}$/.test(String(id));
const ref = (id: string) => 'companycam:photo:' + id;

type Totals = {
  checked: number; verified: number; failed: number; bytes: number;
  projects: number; sourcePhotos: number; storedPhotos: number;
};
const empty: Totals = { checked: 0, verified: 0, failed: 0, bytes: 0, projects: 0, sourcePhotos: 0, storedPhotos: 0 };

async function localCopies(db: Db, ids: string[]) {
  const rows = await db.select({
    ref: photos.sourceRef, project: sql<string | null>`${photos.extra}->'companycam'->>'projectId'`,
    key: files.storageKey, size: files.size, digest: files.sha256, deleted: photos.deletedAt,
  }).from(photos)
    .leftJoin(files, and(eq(files.id, photos.originalFileId), eq(files.module, 'photos')))
    .where(and(eq(photos.source, 'companycam'), inArray(photos.sourceRef, ids.map(ref))));
  return new Map(rows.map(row => [row.ref, row]));
}

// The cursor never goes to a browser. Seen IDs are scoped to one project. The
// account-wide cross-check uses a bitmap indexed by the ordered local references.
export type OriginalAuditCursor = Totals & {
  company: string; roster: string; inventory: string; index: number; page: number;
  seen: string[]; globalSeen: string; after?: string;
};
export type OriginalAuditStatus = Totals & {
  status: 'idle' | 'running' | 'verified' | 'failed';
  startedAt: string | null; updatedAt: string | null; error: string | null;
};

function totals({ checked, verified, failed, bytes, projects, sourcePhotos, storedPhotos }: Totals): Totals {
  return { checked, verified, failed, bytes, projects, sourcePhotos, storedPhotos };
}

class AuditIssue extends Error {}
function requireCheck(value: unknown, code: string): asserts value {
  if (!value) throw new AuditIssue(code);
}

async function inventory(db: Db) {
  // Check the same original pointers and digests at the end of a long audit.
  const [row] = await db.execute<{ digest: string; count: number }>(sql`
    select count(*)::int as count,
      encode(sha256(convert_to(coalesce(string_agg(jsonb_build_array(
        p.source_ref, p.extra->'companycam'->>'projectId', p.original_file_id, p.deleted_at,
        f.storage_key, f.size, f.sha256, f.module
      )::text, ',' order by p.source_ref), ''), 'UTF8')), 'hex') as digest
    from core.photos p left join core.files f on f.id = p.original_file_id
    where p.source = 'companycam'`).then(r => r.rows);
  return row!;
}

async function pageOf<T extends { id: string }>(client: CompanyCamClient, path: string, page: number, size: number, after?: string) {
  requireCheck(page <= 100000, 'invalid_source');
  const params = new URLSearchParams({ per_page: String(size) });
  if (after) params.set('after', after);
  else if (page > 1) params.set('page', String(page));
  const { data, headers } = await client.get<T[]>(path + '?' + params);
  requireCheck(Array.isArray(data) && data.length <= size && data.every(p => validId(p?.id)), 'invalid_source');
  const next = headers.get('x-has-next');
  requireCheck(next == null || next === 'true' || next === 'false', 'invalid_source');
  // Some accounts cap results below per_page. Without a next-page indicator,
  // only an empty page demonstrates exhaustion.
  const more = next === 'true' || (next == null && (!!headers.get('x-next-cursor') || data.length > 0));
  requireCheck(!more || data.length > 0, 'invalid_source');
  const cursor = headers.get('x-next-cursor');
  // Never mix cursor and offset pagination within one list.
  const useCursor = !!after || (page === 1 && !!cursor);
  if (more && useCursor) requireCheck(cursor && cursor !== after && cursor.length <= 4096, 'invalid_source');
  return { data, more, after: more && useCursor ? cursor! : undefined };
}

type Project = { ccId: string; archived: boolean };
async function checkProjects(client: CompanyCamClient, projects: Project[], deadline: number) {
  const expected = new Map(projects.map(p => [p.ccId, p]));
  const seen = new Set<string>();
  // Match the recovery pass exactly. The active filter can omit status=archived,
  // and the server may cap page sizes below the requested limit.
  for (let page = 1; ; page++) {
    requireCheck(Date.now() < deadline, 'source_unavailable');
    const data = await client.projects(page, true);
    if (!data.length) break;
    for (const p of data) {
      requireCheck(validId(p?.id) && !seen.has(String(p.id)), 'invalid_source');
      seen.add(String(p.id));
      if (p.status && p.status !== 'active' && p.status !== 'archived') continue;
      const row = expected.get(String(p.id));
      requireCheck(row && row.archived === (p.archived === true || p.status === 'archived'), 'project_mismatch');
      expected.delete(row.ccId);
    }
  }
  // Archived projects can be absent from /projects; we always read them directly.
  requireCheck([...expected.values()].every(p => p.archived), 'project_mismatch');
}

// Independent /photos query catches records outside the known project set.
// Check every ID, including on pages where the aggregate counts happen to agree.
async function globalCheck(db: Db, client: CompanyCamClient, state: OriginalAuditCursor, deadline: number) {
  const rows = await db.select({ id: photos.sourceRef, project: sql<string>`${photos.extra}->'companycam'->>'projectId'` })
    .from(photos).where(eq(photos.source, 'companycam')).orderBy(photos.sourceRef);
  const index = new Map(rows.map((row, i) => [row.id, i]));
  const seen = state.globalSeen ? Buffer.from(state.globalSeen, 'base64') : Buffer.alloc(Math.ceil(rows.length / 8));
  requireCheck(rows.length === state.storedPhotos && seen.length === Math.ceil(rows.length / 8), 'inventory_changed');
  for (let i = 0; i < 8 && Date.now() < deadline; i++) {
    const { data, more, after } = await pageOf<CcPhoto>(client, '/photos', state.page++, PER_PAGE, state.after);
    state.after = after;
    for (const photo of data) {
      if (photo.status === 'deleted') continue;
      const n = index.get(ref(String(photo.id)));
      requireCheck(n != null && rows[n]!.project === String(photo.project_id) &&
        (photo.company_id == null || String(photo.company_id) === state.company), 'global_mismatch');
      const mask = 1 << (n % 8);
      requireCheck(!(seen[n >> 3]! & mask), 'duplicate_source');
      seen[n >> 3] = seen[n >> 3]! | mask;
    }
    if (!more) {
      requireCheck(rows.every((_, n) => seen[n >> 3]! & (1 << (n % 8))), 'global_mismatch');
      return true;
    }
  }
  state.globalSeen = seen.toString('base64');
  return false;
}

// Keep the longest provider cooldown, even when a different worker times out.
type Cooldown = { until?: number; stage?: string };
// Keep user-visible diagnostics categorical. Never log paths, identifiers or vendor error bodies.
function reason(err: unknown) {
  if (err instanceof CompanyCamError) {
    if (err.status) return 'http_' + err.status;
    if (err.message.includes('unexpected image host')) return 'unrecognized_image_host';
    if (err.message.includes('could not be downloaded')) return 'image_network_or_redirect';
    return 'provider_request';
  }
  return 'internal';
}
function observeLimit(cooldown: Cooldown, err: unknown) {
  if (!(err instanceof CompanyCamError) || err.status !== 429) return;
  const wait = err instanceof CompanyCamRateLimited && Number.isFinite(err.waitMs) ? err.waitMs : 60_000;
  cooldown.until = Math.max(cooldown.until ?? 0, Date.now() + Math.max(1000, Math.ceil(wait)));
}

async function verifyPage(db: Db, client: CompanyCamClient, project: Project, state: OriginalAuditCursor, deadline: number, cooldown: Cooldown) {
  const { data, more, after } = await pageOf<CcPhoto>(client, '/projects/' + project.ccId + '/photos', state.page++, BATCH, state.after);
  state.after = after;
  const active = data.filter(p => p.status !== 'deleted');
  const seen = new Set(state.seen);
  for (const p of data) {
    requireCheck(!seen.has(String(p.id)), 'duplicate_source');
    requireCheck((p.project_id == null || String(p.project_id) === project.ccId)
      && (p.company_id == null || String(p.company_id) === state.company), 'project_mismatch');
    seen.add(String(p.id));
  }
  cooldown.stage = 'photo_lookup';
  const local = await localCopies(db, active.map(p => String(p.id)));
  const storage = getStorage();
  requireCheck(storage.kind === 'blob' || env().NODE_ENV === 'test', 'private_storage_required');
  const check = async (p: CcPhoto) => {
    requireCheck(Date.now() < deadline, 'source_unavailable');
    const row = local.get(ref(String(p.id)));
    const url = renditions(p).original;
    if (!row?.key || row.deleted || row.project !== project.ccId || !row.size || row.size > tuning.maxDownloadBytes ||
        !row.digest || !url || ['pending', 'processing', 'failed'].includes(p.processing_status ?? '')) return 0;
    const [source, stored] = await Promise.all([
      client.download(url).catch(err => { cooldown.stage = 'original_' + reason(err); throw err; }),
      storage.get(row.key).catch(err => { cooldown.stage = 'private_file_read'; throw err; }),
    ]);
    return stored?.length === row.size && source.data.length === row.size && sha256(stored) === row.digest &&
      sha256(source.data) === row.digest ? row.size : 0;
  };
  // A slow original should occupy only its own slot. Drain in-flight workers
  // on error but never commit a partially checked page or advance its cursor.
  let next = 0, interrupted = false;
  async function worker() {
    while (!interrupted && next < active.length) {
      const photo = active[next++]!;
      try {
        const size = await check(photo);
        state.checked++;
        if (size) { state.verified++; state.bytes += size; }
        else state.failed++;
      } catch (err) {
        interrupted = true;
        observeLimit(cooldown, err);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(WORKERS, active.length) }, worker));
  requireCheck(!interrupted, 'source_unavailable');
  state.sourcePhotos += active.length;
  state.seen = more ? [...seen] : [];
  if (!more) { state.index++; state.page = 1; }
}

type BatchResult = Totals & { next: OriginalAuditCursor | null; error: string | null; complete: boolean };
async function batch(db: Db, cursor: OriginalAuditCursor | null, deadline: number, cooldown: Cooldown): Promise<BatchResult> {
  cooldown.stage = 'connection';
  const token = await companyCamToken(db);
  requireCheck(token, 'not_connected');
  const client = new CompanyCamClient(token, { base: API_BASE_DEFAULT, deadline, strictOriginals: true });
  const projects = await db.select({ ccId: companycamProjects.ccId, archived: companycamProjects.archived })
    .from(companycamProjects).orderBy(companycamProjects.id);
  requireCheck(projects.length && projects.every(p => validId(p.ccId)), 'project_mismatch');
  const roster = sha256(JSON.stringify(projects));
  let state: OriginalAuditCursor;
  if (!cursor || cursor.index === projects.length) {
    const [connection] = await db.select({ id: companycamConnection.companyId }).from(companycamConnection);
    cooldown.stage = 'company';
    const company = (await client.company())?.id;
    requireCheck(validId(company) && (!connection?.id || connection.id === String(company)), 'company_mismatch');
    cooldown.stage = 'stored_inventory';
    const local = await inventory(db);
    cooldown.stage = 'source_projects';
    if (!cursor) {
      await checkProjects(client, projects, deadline);
      state = { ...empty, company: String(company), roster, inventory: local.digest, projects: projects.length,
        storedPhotos: local.count, index: 0, page: 1, seen: [], globalSeen: '' };
    } else {
      requireCheck(cursor.company === String(company) && roster === cursor.roster && cursor.inventory === local.digest,
        'inventory_changed');
      state = { ...cursor };
      cooldown.stage = 'account_listing';
      if (await globalCheck(db, client, state, deadline)) {
        await checkProjects(client, projects, deadline);
        requireCheck(state.verified && !state.failed && state.verified === state.storedPhotos &&
          state.sourcePhotos === state.verified && state.checked === state.verified, 'original_mismatch');
        return { ...totals(state), complete: true, next: null, error: null };
      }
      return { ...totals(state), complete: false, next: state, error: null };
    }
  } else {
    requireCheck(roster === cursor.roster && cursor.index < projects.length, 'inventory_changed');
    state = { ...cursor };
  }
  cooldown.stage = 'project_listing';
  await verifyPage(db, client, projects[state.index]!, state, deadline, cooldown);
  return { ...totals(state), complete: false, next: state, error: null };
}

export async function auditOriginals(db: Db, cursor: OriginalAuditCursor | null = null): Promise<BatchResult> {
  return attempt(db, cursor, {});
}

async function attempt(db: Db, cursor: OriginalAuditCursor | null, cooldown: Cooldown): Promise<BatchResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AuditIssue('source_unavailable')), BUDGET_MS);
  });
  try {
    return await Promise.race([batch(db, cursor, Date.now() + BUDGET_MS, cooldown), timeout]);
  } catch (err) {
    observeLimit(cooldown, err);
    if (err instanceof CompanyCamError) cooldown.stage = cooldown.stage + '_' + reason(err);
    return { ...totals(cursor ?? empty), complete: false, next: null,
      error: err instanceof AuditIssue ? err.message : 'source_unavailable' };
  } finally {
    clearTimeout(timer);
  }
}

// This one private row is the only write made by the coordinator. It does not
// enable any job, edit the importer or alter the source account or Photos files.
const auditKey = () => 'companycam:original-audit:v1:' + (env().VERCEL_ENV ?? 'local');
const idle: OriginalAuditStatus = { ...empty, status: 'idle', startedAt: null, updatedAt: null, error: null };
type Checkpoint = {
  report: OriginalAuditStatus;
  cursor: OriginalAuditCursor | null;
  attempts: number;
  claim?: string;
  until?: number;
};

export async function originalAuditStatus(db: Db): Promise<OriginalAuditStatus> {
  const [row] = await db.select({ report: sql<OriginalAuditStatus>`${integrationSettings.config}->'report'` })
    .from(integrationSettings).where(eq(integrationSettings.key, auditKey()));
  return row?.report ?? idle;
}

// A disconnected or unconfigured environment alone is not evidence of a finished archive.
// Preserve the historical receipt even if the team later reassigns imported photos.
export async function photoArchiveReceipt(db: Db) {
  if (env().COMPANYCAM_ACCESS_TOKEN?.trim()) return null;
  const audit = await originalAuditStatus(db);
  if (audit.status !== 'verified' || !audit.startedAt || !audit.updatedAt ||
      audit.failed !== 0 || !audit.verified || audit.verified !== audit.checked ||
      audit.verified !== audit.storedPhotos || audit.verified !== audit.sourcePhotos) return null;
  const [[connection], [later]] = await Promise.all([
    db.select({ configured: sql<boolean>`${companycamConnection.sealedToken} IS NOT NULL` })
      .from(companycamConnection).where(eq(companycamConnection.id, 'companycam')),
    db.select({ id: companycamRuns.id }).from(companycamRuns)
      .where(or(eq(companycamRuns.status, 'running'), gte(companycamRuns.updatedAt, new Date(audit.startedAt)))).limit(1),
  ]);
  if (connection?.configured || later) return null;
  return { verified: audit.verified, projects: audit.projects, checkedAt: audit.updatedAt };
}

export async function startOriginalAudit(db: Db): Promise<OriginalAuditStatus> {
  const now = new Date();
  const config: Checkpoint = { cursor: null, attempts: 0, report: { ...idle, status: 'running',
    startedAt: now.toISOString(), updatedAt: now.toISOString() } };
  // A new start after a transient outage resumes the last committed page.
  // Mismatches and completed checks always start a fresh inventory instead.
  const previous = integrationSettings.config;
  const restart = sql`case when ${previous}->'report'->>'error' = 'source_unavailable'
    then ${previous} || jsonb_build_object('attempts', 0, 'report', ((${previous}->'report') - 'diagnostic') ||
      ${JSON.stringify({ status: 'running', error: null, updatedAt: now.toISOString() })}::jsonb)
    else excluded.config end`;
  await db.insert(integrationSettings).values({ key: auditKey(), config, updatedAt: now })
    .onConflictDoUpdate({ target: integrationSettings.key, set: { config: restart, updatedAt: now },
      setWhere: sql`${integrationSettings.config}->'report'->>'status' <> 'running'` });
  return originalAuditStatus(db);
}

export async function tickOriginalAudit(db: Db): Promise<OriginalAuditStatus> {
  // Short lease and fenced commit. Stale workers cannot advance a restarted audit.
  const claim = randomToken(12);
  const key = auditKey();
  const lease = JSON.stringify({ claim, until: Date.now() + BUDGET_MS + 15_000 });
  const [row] = await db.update(integrationSettings)
    .set({ config: sql`${integrationSettings.config} || ${lease}::jsonb` })
    .where(and(eq(integrationSettings.key, key),
      sql`${integrationSettings.config}->'report'->>'status' = 'running'`,
      sql`coalesce((${integrationSettings.config}->>'until')::bigint, 0) < ${Date.now()}`))
    .returning({ config: integrationSettings.config });
  if (!row) return originalAuditStatus(db);
  const state = row.config as Checkpoint;
  const cooldown: Cooldown = {};
  const result = await attempt(db, state.cursor, cooldown);
  const interrupted = result.error === 'source_unavailable';
  const retry = interrupted && state.attempts < 2;
  const now = new Date();
  const report: OriginalAuditStatus = {
    ...totals(result), status: result.complete ? 'verified' : result.error && !retry ? 'failed' : 'running',
    startedAt: state.report.startedAt, updatedAt: now.toISOString(), error: result.error,
    ...(interrupted && cooldown.stage ? { diagnostic: cooldown.stage } : {}),
  };
  const config: Checkpoint = { report, cursor: interrupted ? state.cursor : result.next,
    attempts: retry ? state.attempts + 1 : 0, until: cooldown.until };
  const saved = await db.update(integrationSettings).set({ config, updatedAt: now })
    .where(and(eq(integrationSettings.key, key), sql`${integrationSettings.config}->>'claim' = ${claim}`))
    .returning({ key: integrationSettings.key });
  return saved.length ? report : originalAuditStatus(db);
}
