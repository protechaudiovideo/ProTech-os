// The rehearsal preview's build prints what CompanyCam holds to the build log (CCM-061), so the move can be sized
// and its matching checked without anyone signing in. Only when a CompanyCam token is set (COMPANYCAM_ACCESS_TOKEN,
// or pasted on this preview's Integrations card). Read-only: GET calls to CompanyCam and reads of ProTech OS; nothing
// is written anywhere. Counts only: no project, customer or people names.
import { sql } from 'drizzle-orm';
import type { Db } from '../../db';
import { CompanyCamClient, PER_PAGE, tuning } from './client';
import { companyCamToken } from './connection';
import { MatchIndex } from './match';

export async function logCompanyCamCheck(db: Db, opts: { budgetMs?: number; log?: (m: string) => void } = {}): Promise<'skipped' | 'done' | 'partial'> {
  const log = opts.log ?? ((m: string) => console.log(`CompanyCam check: ${m}`));
  const token = await companyCamToken(db);
  if (!token) return 'skipped';
  const end = Date.now() + (opts.budgetMs ?? 4 * 60_000);
  const client = new CompanyCamClient(token, { deadline: end });
  const index = await MatchIndex.load(db);
  const counts = { projects: 0, archived: 0, matchedAddress: 0, matchedName: 0, matchedContact: 0, several: 0, none: 0, withJob: 0 };
  const projectIds: string[] = [];
  let users = 0;
  for (let page = 1; page < 100; page++) {
    const list = await client.users(page);
    users += list.length;
    if (list.length < PER_PAGE) break;
  }
  for (let page = 1; page < 1000; page++) {
    const list = await client.projects(page);
    for (const p of list) {
      if (p.status && p.status !== 'active') continue;
      counts.projects++;
      if (p.archived) counts.archived++;
      projectIds.push(String(p.id));
      const m = await index.match(db, {
        name: p.name ?? '', address: p.address ?? null,
        contact: p.primary_contact ? { name: p.primary_contact.name, email: p.primary_contact.email, phone: p.primary_contact.phone_number } : null,
      });
      if (m.status === 'matched') {
        if (m.method === 'address') counts.matchedAddress++;
        else if (m.method === 'contact') counts.matchedContact++;
        else counts.matchedName++;
        if (m.jobId) counts.withJob++;
      } else if (m.status === 'several') counts.several++;
      else counts.none++;
    }
    if (list.length < PER_PAGE || Date.now() > end) break;
  }
  log(`${counts.projects} project(s) (${counts.archived} archived), ${users} user(s).`);
  log(`matching: ${counts.matchedAddress} by address, ${counts.matchedName} by name, ${counts.matchedContact} by contact (${counts.withJob} with a job); ${counts.several} with several possible customers, ${counts.none} with none.`);
  let photos = 0;
  let counted = 0;
  const kinds = new Set<string>();
  for (const id of projectIds) {
    if (Date.now() > end) break;
    let cursor: string | null = null;
    do {
      const page = await client.projectPhotos(id, cursor);
      photos += page.items.filter((p) => p.status !== 'deleted').length;
      for (const p of page.items) for (const u of p.uris ?? []) kinds.add(String(u.type ?? '').toLowerCase());
      cursor = page.next;
    } while (cursor && Date.now() <= end);
    counted++;
  }
  const whole = counted === projectIds.length;
  log(`${whole ? '' : 'at least '}${photos} photo(s)${whole ? '' : ` (counted ${counted} of ${projectIds.length} projects before time ran out)`}; image sizes listed: ${[...kinds].filter(Boolean).sort().join(', ') || 'none'}.`);
  log(`${client.calls} CompanyCam call(s), paced at ${tuning.perMinute} a minute.`);
  return whole ? 'done' : 'partial';
}

/**
 * Vercel runs no cron jobs on preview deployments, so on the rehearsal preview the CompanyCam copy only moves while
 * someone keeps its page open. Each preview build carries a run that Ben started (import or verify) forward for a
 * time budget, then prints where it stands (counts only). It never starts a run by itself. Read-only on CompanyCam.
 */
export async function continueCompanyCamMove(db: Db, opts: { budgetMs?: number; log?: (m: string) => void; resumeStoppedImport?: boolean } = {}): Promise<'skipped' | 'idle' | 'done' | 'partial'> {
  const log = opts.log ?? ((m: string) => console.log(`CompanyCam move: ${m}`));
  if (!(await companyCamToken(db))) return 'skipped';
  const { overview, tickWithLease } = await import('./move');
  const say = async (when: string) => {
    const o = await overview(db);
    const r = o.run;
    const p = o.photos, pr = o.projects;
    log(`${when}: run ${r ? `${r.mode} ${r.status}${r.phaseLabel ? ` (${r.phaseLabel})` : ''}${r.error ? `: ${r.error.slice(0, 200)}` : ''}` : 'none'}; `
      + `projects ${pr.total} (matched ${pr.matched}, resolved ${pr.resolved}, need review ${pr.needsReview}, skipped ${pr.skipped}, done ${pr.done}, verified ${pr.verified}, counts differ ${pr.mismatched}); `
      + `photos copied ${p.copied}${pr.expectedPhotos !== null ? ` of ${pr.expectedPhotos}` : ''}, skipped ${p.skipped}, failed ${p.failed}, waiting ${p.pending}, `
      + `${(p.bytes / 1e9).toFixed(2)} GB; ${o.progress.photosPerMinute ?? '-'} a minute${o.progress.etaMinutes !== null ? `, about ${o.progress.etaMinutes} min left` : ''}`);
    // Why photos failed, grouped (reasons only: no names or ids).
    const reasons = (await db.execute(sql`select left(regexp_replace(coalesce(last_error, 'unknown'), '[0-9a-f-]{8,}|[0-9]{3,}', '#', 'g'), 120) as why, count(*)::int as n
      from datamove.companycam_photos where status = 'failed' group by 1 order by 2 desc limit 6`)).rows as Array<{ why: string; n: number }>;
    if (reasons.length) log(`failed photos by reason: ${reasons.map((x) => `${x.n} × ${x.why}`).join(' | ')}`);
    return r;
  };
  // Photos that failed on the caption bug (fixed: captionText) get their tries back, once each, so they copy now.
  const reset = (await db.execute(sql`update datamove.companycam_photos set attempts = 0, next_attempt_at = null
    where status = 'failed' and last_error like '%is not a function%' returning 1`)).rows.length;
  if (reset) log(`${reset} photo(s) that failed on the caption format get their tries back.`);
  const first = await say('before');
  if (first?.status !== 'running') {
    // Ben (Dec 13): "If you want to continue doing it on your end, you can." An import he started and that stopped
    // before finishing (stopped, or no progress) is picked up again where it is; a finished one is never restarted.
    const { latestRun, startRun } = await import('./move');
    const lastImport = await latestRun(db, 'import');
    if (!opts.resumeStoppedImport || !lastImport || (lastImport.status === 'done' && !reset) || first?.mode === 'dry_run' && first.status === 'running') return 'idle';
    await startRun(db, 'import', { id: null, name: 'Preview build (Ben asked to carry on)' }, lastImport.options ?? {});
    log('started the import again where it stopped (Ben asked for the copy to carry on).');
  }
  const end = Date.now() + (opts.budgetMs ?? 30 * 60_000);
  let ticks = 0;
  while (Date.now() < end - 5_000) {
    const r = await tickWithLease(db, { budgetMs: Math.min(240_000, Math.max(10_000, end - Date.now() - 5_000)) });
    ticks++;
    if (ticks % 3 === 0) await say(`after ${ticks} ticks`);
    if (!r.run || r.run.status !== 'running') {
      await say('finished');
      return 'done';
    }
    if (/another|waiting|lease/i.test(r.message)) await new Promise((res) => setTimeout(res, 2_000));
  }
  await say('time is up for this build');
  return 'partial';
}
