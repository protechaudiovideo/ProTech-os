// Runs one app's data move from the command line, with the same runner the Data move page uses.
// For local testing only: both databases must be on this machine.
//
//   DATABASE_URL=postgres://postgres@127.0.0.1:54329/protech_os \
//     npx tsx scripts/datamove.ts --app kgear --source postgres://postgres@127.0.0.1:54329/dm_src_kgear
//
// Without --source it reads the app's SRC_<APP>_DATABASE_URL. Options: --batch <rows>, --budget <seconds>
// (per tick; ticks repeat until the run ends), --list (the copiers).
import { and, eq, inArray } from 'drizzle-orm';
import { datamoveRuns } from '@shared/schema';
import { closeDb, getDb } from '../server/db';
import { COPIERS, getCopier } from '../server/datamove/registry';
import { startRun, tick } from '../server/datamove/runner';
import { runDetail } from '../server/datamove/routes';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function isLocal(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);
  } catch {
    return false;
  }
}

if (process.argv.includes('--list')) {
  for (const c of COPIERS) console.log(`${c.key.padEnd(16)} ${c.envVar.padEnd(34)} ${c.steps.map((s) => s.key).join(', ')}`);
  process.exit(0);
}

const app = arg('app');
const copier = app ? getCopier(app) : undefined;
if (!copier) {
  console.error(`Usage: scripts/datamove.ts --app <${COPIERS.map((c) => c.key).join('|')}> [--source <url>] [--batch n] [--budget seconds]`);
  process.exit(2);
}
const source = arg('source') ?? process.env[copier.envVar];
const target = process.env.DATABASE_URL;
if (!source) throw new Error(`Give --source or set ${copier.envVar}.`);
if (!target) throw new Error('Set DATABASE_URL (the ProTech OS database to copy into).');
if (!isLocal(source) || !isLocal(target)) throw new Error('The command-line data move only runs between databases on this machine (127.0.0.1 / localhost).');
process.env[copier.envVar] = source;

const db = getDb();
const [active] = await db.select().from(datamoveRuns).where(and(eq(datamoveRuns.app, copier.key), inArray(datamoveRuns.status, ['queued', 'running'])));
const run = active ?? (await startRun(db, copier.key, null));
console.log(`${active ? 'Continuing' : 'Started'} run ${run.id} (${copier.label}).`);
const batch = arg('batch') ? Number(arg('batch')) : undefined;
const budget = arg('budget') ? Number(arg('budget')) * 1000 : undefined;
for (;;) {
  const msg = await tick(db, { batchSize: batch, budgetMs: budget, log: (m) => console.log(`  ${m}`) });
  console.log(msg);
  const [now] = await db.select().from(datamoveRuns).where(eq(datamoveRuns.id, run.id));
  if (!now || !['queued', 'running'].includes(now.status)) break;
  if (msg.startsWith('Another worker') || msg.startsWith('Refused')) break;
}

const detail = (await runDetail(db, run.id))!;
console.log(`\nRun ${detail.id}: ${detail.status}${detail.error ? ` (${detail.error})` : ''}`);
for (const s of detail.steps) console.log(`  ${s.key.padEnd(20)} ${s.status.padEnd(8)} read ${s.rowsRead}, written ${s.rowsWritten}, skipped ${s.rowsSkipped}`);
console.log('Checks:');
for (const c of detail.checks) console.log(`  [${c.status.toUpperCase()}] ${c.step ?? 'run'} ${c.kind}: ${c.message}`);
if (detail.unmatched.length) {
  console.log('Unmatched:');
  for (const u of detail.unmatched) console.log(`  ${u.kind} ${u.key} (${u.label}): ${u.rows} row(s)`);
}
await closeDb();
process.exit(detail.status === 'done' ? (detail.checks.some((c) => c.status === 'fail') ? 3 : 0) : 1);
