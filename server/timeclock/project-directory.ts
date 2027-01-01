// Timeclock IDs are stable payroll references. A job link, acceptance, client and a
// single service site determine eligibility, independently of the saved display text.
import { and, eq, isNull, sql } from 'drizzle-orm';
import { matchReviews } from '@shared/schema';
import { projects, type Project } from '@shared/schema/timeclock';
import { jobLinkReviewSource } from '@shared/job-links';
import { PROJECT_STAGES } from '@shared/project-stages';
import { getDb, type Db } from '../db';
import { audit } from '../core/audit';
import { sha256 } from '../lib/crypto';
import { normAddress, normName } from '../crm/matching';

type Site = { id: string; address: string };
type Client = { id: string; name: string; aliases: string[]; sites: Site[] };
type Job = { id: string; name: string; number: string | null; customerId: string | null;
  propertyId: string | null; addresses: string[] };
type Candidate = Job & { client?: Client; label: string; address: string; issue?: string };
type Row = Project & { selectable: boolean; selectionIssue?: string };
const source = jobLinkReviewSource('timeclock');
const historicalIssue = 'Historical job link';
const addressKey = (s?: string | null) => (normAddress(s) || '').replace(/ (usa|united states( of america)?)$/, '').replace(/\bpennsylvania\b/g, 'pa')
  .replace(/\bnew jersey\b/g, 'nj').replace(/\bmeadow\b/g, 'mdw');
function sameSite(a: string, b: string) {
  const x = addressKey(a), y = addressKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  // Some site imports append Township to the same town and full ZIP.
  if (/ [a-z]{2} \d{5}$/.test(x) && x.replace(/ township(?= [a-z]{2} \d{5}$)/,'') === y.replace(/ township(?= [a-z]{2} \d{5}$)/,'')) return true;
  // A missing ZIP is OK only when both include the same town and state.
  const zip = /\s+\d{5}(-\d{4})?$/;
  if (zip.test(x) === zip.test(y)) return false;
  const short = zip.test(x) ? y : x;
  return /\s\S+ [a-z]{2}$/.test(short) && x.replace(zip, '') === y.replace(zip, '');
}

async function clients(db: Db, all: boolean) {
  const rows = await db.execute<Client>(sql`
    select c.id, coalesce(nullif(trim(c.company_name),''),trim(c.display_name)) as name,
      array[c.display_name,c.company_name,concat_ws(' ',c.first_name,c.last_name)] as aliases,
      coalesce((select json_agg(json_build_object('id',s.id,'address',
        concat_ws(', ', trim(s.address1),nullif(trim(s.address2),''),nullif(trim(s.city),''),
        nullif(trim(concat_ws(' ',s.state,s.postal_code)),''))) order by s.id)
        from core.properties s where s.customer_id=c.id and not s.is_billing and trim(s.address1) <> ''),'[]') as sites
    from core.customers c where c.is_active and c.removed_at is null and c.merged_into_id is null
      and (${all} or exists(select 1 from core.projects j where j.customer_id=c.id and lower(j.status)='active'))`);
  return rows.rows.map(c => ({ ...c, aliases: c.aliases.map(normName).filter((n): n is string => !!n) }));
}

async function accepted(db: Db, directory: Client[]) {
  const stages = PROJECT_STAGES.filter(s => s !== 'Completed').map(s => s.toLowerCase());
  const result = await db.execute<Job>(sql`
    select j.id,j.name,j.number,j.customer_id as "customerId",j.property_id as "propertyId",
      array(select distinct trim(p.site_address) from projects.projects p where p.core_project_id=j.id
        and lower(coalesce(p.status,'active'))='active' and trim(p.site_address)<>'') as addresses
    from core.projects j where lower(j.status)='active' and j.completed_at is null
      and lower(trim(coalesce(j.dtools_stage,''))) not in ('completed','cancelled','canceled','lost','archived')
      and (lower(trim(j.dtools_stage)) in (${sql.join(stages.map(s => sql`${s}`),sql`, `)})
        or exists(select 1 from proposals.job_handoffs h where h.core_project_id=j.id)
        or exists(select 1 from core.job_lifecycle l where l.job_id=j.id and l.stage_confirmations->'accepted'->>'at' is not null)
        or exists(select 1 from projects.projects p join purchasing.job_flags f on f.project_id=p.id
          where p.core_project_id=j.id and f.accepted_at is not null and f.core_project_id=j.id))
    order by j.id`);
  const jobs: Candidate[] = result.rows.map(job => {
    const client = directory.find(c => c.id === job.customerId);
    const sites = client?.sites.filter(s => !job.propertyId || s.id === job.propertyId) ?? [];
    const matching = sites.filter(s => job.addresses.every(a => sameSite(a, s.address)));
    // A street-only copy of the same property should not hide the one
    // complete site. Never drop a unit, city or ZIP from a populated record.
    const full = matching.filter(s => s.address.includes(', '));
    const distinct = matching.filter(s => s.address.includes(', ') || !full.some(f => addressKey(f.address.split(', ')[0]) === addressKey(s.address)));
    const addresses = new Map(distinct.map(s => [addressKey(s.address), s.address]));
    const address = addresses.size === 1 ? distinct[0]!.address : '';
    const issue = !client?.name ? 'Missing or inactive client' : !sites.length ? 'Missing client service site'
      : !matching.length ? 'Project and client addresses disagree' : !address ? 'Choose a client site' : undefined;
    return { ...job, client, label: client?.name || '', address, issue };
  });
  for (const job of jobs) {
    if (jobs.some(other => other.id !== job.id && other.client?.name === job.client?.name && sameSite(other.address, job.address))) {
      job.label += ' · ' + (job.number || job.name + ' ' + job.id.slice(0, 6));
    }
  }
  return jobs;
}

function matches(p: Project, directory: Client[]) {
  const key = normName(p.clientName || p.name);
  if (!key) return [];
  return directory.filter(c => c.aliases.includes(key) || (key.startsWith('pat ') &&
    c.aliases.includes('patrick ' + key.slice(4)) && !!p.address && c.sites.some(s => sameSite(s.address,p.address!))));

}

// Acceptance hook plus a periodic catch-up for imports, client edits and retries.
// Never write on a GET, rewrite shifts or silently undo an admin unlink/archive.
export async function syncProjectDirectory() {
  return getDb().transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('timeclock:manual-project',0))`);
    const directory = await clients(tx, true);
    const jobs = await accepted(tx, directory);
    const saved = await tx.select().from(projects);
    const identities = new Map(saved.map(p => [p.id, matches(p,directory)]));
    const reviews = await tx.select().from(matchReviews).where(eq(matchReviews.source,source));
    // Reopening a completed job still needs an ordinary crew project. Its
    // historical references provide context but cannot be used for punches.
    const history = new Set(reviews.filter(r => r.status === 'resolved' && r.outcome === 'timeclock_history').map(r => r.sourceRef));
    const counts = { created: 0, linked: 0 };
    const repeatClients = new Set((await tx.execute<{ id: string }>(sql`
      select customer_id as id from core.projects where customer_id is not null
      group by customer_id having count(*) > 1`)).rows.map(c => c.id));
    for (const job of jobs) {
      if (job.issue || saved.some(p => (p.coreProjectId === job.id && !history.has(p.id)) || p.id === job.id)) continue;
      const candidates = saved.filter(p => !p.coreProjectId && !!p.address &&
        (sameSite(p.address,job.address) || job.addresses.some(a => sameSite(a,p.address!)))
        && (!p.clientName || normName(p.clientName) === normName(p.name) || normName(p.name) === normName(job.name))
        && identities.get(p.id)?.length === 1 && identities.get(p.id)?.[0]?.id === job.customerId);
      const existing = candidates.length === 1 && job.customerId && !repeatClients.has(job.customerId)
        ? candidates[0] : undefined;
      const review = reviews.find(r => r.sourceRef === existing?.id);
      if (existing && (existing.status !== 'active' || (review && review.status !== 'pending'))) continue;
      const [row] = existing
        ? await tx.update(projects).set({ coreProjectId: job.id }).where(and(eq(projects.id,existing.id),
            isNull(projects.coreProjectId),eq(projects.status,'active'),eq(projects.name,existing.name),
            eq(projects.address,existing.address!),existing.clientName === null ? isNull(projects.clientName) : eq(projects.clientName,existing.clientName))).returning()
        : await tx.insert(projects).values({ id: job.id, coreProjectId: job.id, clientName: job.label,
            name: job.name, address: job.address }).onConflictDoNothing().returning();
      if (!row) continue;
      if (review) await tx.update(matchReviews).set({ status:'resolved', outcome:'auto:client_site', resolvedAt:new Date() })
        .where(and(eq(matchReviews.id,review.id),eq(matchReviews.status,'pending')));
      const operation = existing ? 'linked' : 'created';
      counts[operation]++;
      await audit(tx,null,{ module:'timeclock', action:'directory.' + operation, entity:'project',
        entityId:row.id, after:{ coreProjectId:job.id } });
    }
    return counts;
  });
}

async function snapshot(admin: boolean, db: Db = getDb()) {
  const directory = await clients(db, admin);
  const jobs = await accepted(db,directory);
  const saved = await db.select().from(projects).orderBy(projects.id);
  // Imported history can share a job with a currently dispatched project.
  // It must never replace that project in a crew picker, even if it sorts first.
  const history = new Set((await db.select({ id: matchReviews.sourceRef }).from(matchReviews)
    .where(and(eq(matchReviews.source,source),eq(matchReviews.status,'resolved'),
      eq(matchReviews.outcome,'timeclock_history')))).map(r => r.id));
  const used = new Set<string>();
  const rows: Row[] = saved.map(p => {
    if (p.coreProjectId && history.has(p.id)) {
      return { ...p, selectable:false, ...(admin ? { selectionIssue:historicalIssue } : {}) };
    }
    const job = jobs.find(j => j.id === p.coreProjectId);
    let issue = p.status !== 'active' ? 'Archived' : !p.coreProjectId ? 'No verified job link'
      : !job ? 'Job is not active and accepted' : job.issue ?? (used.has(job.id) ? 'Duplicate job link' : undefined);
    if (!issue && job) {
      used.add(job.id);
      return { ...p, clientName:job.label, address:job.address, name:job.name, selectable:true };
    }
    if (admin && p.status === 'active' && !p.coreProjectId) {
      const found = matches(p,directory);
      issue = !found.length ? 'No matching client or business name' : found.length > 1 ? 'Multiple possible clients'
        : !p.address ? 'Missing Timeclock address'
        : !found[0]!.sites.some(s => sameSite(s.address,p.address!)) ? 'Timeclock and client addresses disagree'
        : !jobs.some(j => j.customerId === found[0]!.id) ? 'No active accepted job' : 'Verify job and site';
    }
    return { ...p, selectable:false, ...(admin ? { selectionIssue:issue } : {}) };
  });
  return { rows, jobs, directory, saved };
}

export async function projectDirectory(admin: boolean, db?: Db) {
  const { rows } = await snapshot(admin, db);
  return admin ? rows : rows.filter(p => p.selectable);
}
// Only scheduling needs the customer label to distinguish separate properties.
// Derive it from the same eligible snapshot for the picker, preview and readback.
// Never append free-text job names, sites or contact data to a worker's label.
export async function dispatchDirectory(db?: Db) {
  const { rows, jobs } = await snapshot(false, db);
  const selectable = new Map(rows.filter(r => r.selectable).map(r => [r.coreProjectId, r.id]));
  const eligible = jobs.filter(j => selectable.has(j.id));
  const key = (job: Candidate) => job.client!.name.toLowerCase().replace(/\s+/g, ' ').trim();
  const number = (job: Candidate) => job.number?.trim().toUpperCase() ?? '';
  return eligible.map(job => {
    const peers = eligible.filter(other => other.id !== job.id && key(other) === key(job));
    let projectName = job.client!.name;
    if (peers.length) {
      const code = number(job);
      if (/^[A-Z]{0,4}-?\d{1,7}$/.test(code) && peers.every(other => number(other) !== code)) {
        projectName += ' · ' + code;
      } else {
        // Imported IDs may share long prefixes. Keep the reference compact.
        const code = sha256(job.id);
        const otherCodes = peers.map(other => sha256(other.id));
        let length = 6;
        while (length < code.length && otherCodes.some(other => other.startsWith(code.slice(0, length)))) length++;
        projectName += ' · Job ' + code.slice(0, length).toUpperCase();
      }
    }
    return { projectId: selectable.get(job.id)!, coreProjectId: job.id, projectName, jobName: job.name };
  });
}

export async function selectableProject(id: string, db?: Db) {
  return (await projectDirectory(false, db)).find(p => p.id === id);
}

// Both review formats cover active rows and accepted jobs without an active directory entry.
function missingJobs(rows: Row[], jobs: Candidate[]) {
  const current = rows.filter(r => r.selectionIssue !== historicalIssue);
  return jobs.filter(j => !current.some(p => p.coreProjectId === j.id && p.status === 'active'))
    .map(job => ({ job, issue: job.issue || (current.some(p => p.coreProjectId === job.id) ? 'Archived in Timeclock' : 'Not synced') }));
}

export async function directoryReview() {
  const { rows, jobs } = await snapshot(true);
  const missing = new Map<string, number>();
  for (const { issue } of missingJobs(rows, jobs)) missing.set(issue, (missing.get(issue) ?? 0) + 1);
  return {
    projects: rows.filter(p => p.status === 'active').map(p => ({
      projectId: p.id, selectable: p.selectable, issue: p.selectionIssue ?? null,
    })),
    jobsWithoutActiveProject: Array.from(missing, ([issue, count]) => ({ issue, count })),
  };
}

export async function reviewCsv() {
  const { rows, jobs, directory, saved } = await snapshot(true);
  const lines = [['Timeclock ID','Saved name','Saved address','Status','Client or business','Client sites','Job','Project site']];
  for (const p of rows) {
    if (p.status !== 'active') continue;
    const original = saved.find(s => s.id === p.id)!;
    const job = jobs.find(j => j.id === p.coreProjectId);
    const found = job?.client ? [job.client] : matches(original,directory);
    lines.push([p.id,original.clientName || original.name,original.address || '',p.selectionIssue || 'In picker',
      found.map(c => c.name).join(' | '),found.flatMap(c => c.sites.map(s => s.address)).join(' | '),
      job?.number || job?.name || '',job?.addresses.join(' | ') || '']);
  }
  for (const { job, issue } of missingJobs(rows, jobs)) {
    lines.push(['','','',issue,
      job.client?.name || '',job.client?.sites.map(s => s.address).join(' | ') || '',job.number || job.name,job.addresses.join(' | ')]);
  }
  return lines.map(line => line.map(v => '"' + (/^\s*[=+@-]/.test(v) ? "'" : '') + v.replace(/"/g,'""') + '"').join(',')).join('\r\n');
}

// Admin screens and integration tools share the same duplicate check and lock.
export class DirectoryConflict extends Error {}
export async function saveManualProject(data: Partial<Pick<Project,'name'|'clientName'|'address'|'status'>>, id?: string) {
  return getDb().transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('timeclock:manual-project',0))`);
    const current = id ? (await tx.select().from(projects).where(eq(projects.id,id)).for('update'))[0] : undefined;
    if (id && !current) return undefined;
    if (current?.coreProjectId && (data.name !== undefined || data.address !== undefined || data.clientName !== undefined)) {
      throw new DirectoryConflict('Edit the linked client or project to change its name or site.');
    }
    const row = { ...current, ...data };
    if (!row.name?.trim()) throw new DirectoryConflict('A project name is required.');
    if (!row.coreProjectId && row.status !== 'archived') {
      const active = await tx.select().from(projects).where(eq(projects.status,'active'));
      if (active.some(p => p.id !== id && normName(p.name) === normName(row.name)
        && normName(p.clientName || p.name) === normName(row.clientName || row.name)
        && (addressKey(p.address) === addressKey(row.address) || sameSite(p.address || '',row.address || '')))) {
        throw new DirectoryConflict('This project is already active.');
      }
    }
    if (id) return (await tx.update(projects).set(data).where(eq(projects.id,id)).returning())[0];
    return (await tx.insert(projects).values({ name: row.name, clientName: row.clientName || null,
      address: row.address || null, status: row.status || 'active' }).returning())[0];
  });
}
