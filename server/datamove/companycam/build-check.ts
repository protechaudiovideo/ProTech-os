// The rehearsal preview's build prints what CompanyCam holds to the build log (CCM-061), so the move can be sized
// and its matching checked without anyone signing in. Only when a CompanyCam token is set (COMPANYCAM_ACCESS_TOKEN,
// or pasted on this preview's Integrations card). Read-only: GET calls to CompanyCam and reads of ProTech OS; nothing
// is written anywhere. Counts only: no project, customer or people names.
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
