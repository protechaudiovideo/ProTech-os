// Phase 6 data move for the two sub-app bridges, Projects and Inventory, against each app's real source
// schema (fixtures/projects-*.sql, fixtures/inventory-*.sql). Both keep their table names and ids, and they
// are linked (Projects item ids in Inventory's reserved copies, deduction ledger, explicit links and review
// flags): after both copies the links are checked in SQL and then used by the real projects-inventory-sync.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asc, eq, sql } from 'drizzle-orm';
import { customers, datamoveChecks, datamoveRuns, datamoveSteps, datamoveUnmatched } from '@shared/schema';
import { appSettings, locations as invLocations } from '@shared/schema/inventory';
import { featureSettings } from '@shared/schema/projects';
import { createUser, db, loggedIn, resetDb } from '../helpers';
import { startRun, tick } from '../../../server/datamove/runner';
import { loadPeople } from '../../../server/datamove/matching';
import { resetInventoryApp } from '../../../server/inventory';
import { resetProjectsApp } from '../../../server/projects';
import { runProjectsInventorySync } from '../../../server/inventory/projects-link';
import { createSourceDb, dropSourceDb, onSource } from './source-db';

let projectsUrl: string;
let inventoryUrl: string;

beforeAll(async () => {
  projectsUrl = await createSourceDb('projects', ['projects-schema.sql', 'projects-seed.sql']);
  inventoryUrl = await createSourceDb('inventory', ['inventory-schema.sql', 'inventory-seed.sql']);
});

afterAll(async () => {
  await dropSourceDb('projects');
  await dropSourceDb('inventory');
});

const ENV = ['SRC_PROJECTS_DATABASE_URL', 'SRC_INVENTORY_DATABASE_URL'];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

beforeEach(async () => {
  await resetDb();
  resetInventoryApp();
  resetProjectsApp();
  process.env.SRC_PROJECTS_DATABASE_URL = projectsUrl;
  process.env.SRC_INVENTORY_DATABASE_URL = inventoryUrl;
  await createUser({ email: 'ben@protech.example', name: 'Ben', role: 'admin' });
});

afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

async function runToEnd() {
  for (let i = 0; i < 50; i++) if ((await tick(db)) === 'No data move is running.') return;
  throw new Error('Run did not finish');
}

/** Starts and finishes a copy of one app; returns the run id. */
async function copy(app: 'projects' | 'inventory') {
  const run = await startRun(db, app, null);
  await runToEnd();
  const [after] = await db.select().from(datamoveRuns).where(eq(datamoveRuns.id, run.id));
  expect(after!.status, after!.error ?? '').toBe('done');
  return run.id;
}

async function checksOf(runId: number) {
  const rows = await db.select().from(datamoveChecks).where(eq(datamoveChecks.runId, runId)).orderBy(asc(datamoveChecks.id));
  return Object.fromEntries(rows.map((c) => [`${c.step ?? 'run'}.${c.kind}`, c]));
}

async function stepsOf(runId: number) {
  const rows = await db.select().from(datamoveSteps).where(eq(datamoveSteps.runId, runId)).orderBy(asc(datamoveSteps.position));
  return Object.fromEntries(rows.map((s) => [s.key, s]));
}

const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await db.execute(q)).rows as T[];

/** Every count, sample and money check of a run passes (the unmatched people are a warning on their own). */
function expectCleanChecks(checks: Awaited<ReturnType<typeof checksOf>>, steps: string[]) {
  for (const s of steps) {
    for (const kind of ['columns', 'count', 'sample']) expect(checks[`${s}.${kind}`]?.status, `${s}.${kind}: ${checks[`${s}.${kind}`]?.message}`).toBe('pass');
    expect(checks[`${s}.conflicts`], `${s}.conflicts`).toBeUndefined();
    expect(checks[`${s}.extra`], `${s}.extra`).toBeUndefined();
  }
}

const P = { lakeside: 'b0000000-0000-4000-8000-000000000001', hillcrest: 'b0000000-0000-4000-8000-000000000002', shop: 'b0000000-0000-4000-8000-000000000003' };
const I = (n: number) => `c0000000-0000-4000-8000-00000000000${n}`;
const INV = (n: number) => `25000000-0000-4000-8000-00000000000${n}`;

describe('Projects copier', () => {
  it('copies every table with its ids, maps people by email, matches clients, and checks the money', async () => {
    await createUser({ email: 'mike@protech.example', name: 'Mike', role: 'technician' });
    await db.insert(customers).values({ displayName: 'Lakeside Residence', email: 'owner@lakeside.example' });
    // What ProTech OS start-up leaves behind: the feature switches, all on, under the same ids.
    await db.insert(featureSettings).values([{ id: 'ai_checklist', enabled: true }, { id: 'reports', enabled: true }]);
    const runId = await copy('projects');
    const people = await loadPeople(db);
    const ben = people.get('ben@protech.example')!;
    const mike = people.get('mike@protech.example')!;

    const projects = await rows<{ id: string; name: string; created_by_id: string | null; client_email: string; wifi_current_password: string; dtools_project_id: string; created_at: string; status: string }>(
      sql`select id, name, created_by_id, client_email, wifi_current_password, dtools_project_id, created_at::text, status from projects.projects order by id`,
    );
    expect(projects.map((p) => [p.id, p.name, p.created_by_id, p.status])).toEqual([
      [P.lakeside, 'Lakeside Theater', ben, 'Active'],
      [P.hillcrest, 'Hillcrest Office', null, 'Completed'], // Sam has no ProTech OS user
      [P.shop, 'Shop stock check', null, 'Active'],
    ]);
    expect(projects[0]).toMatchObject({ client_email: 'Owner@Lakeside.example', wifi_current_password: 'fixture-wifi-pass', dtools_project_id: 'dtools-fixture-1001', created_at: '2025-05-01 09:00:00.123456' });

    const items = await rows<{ id: string; project_id: string; updated_by_user_id: string | null; extended_cost: string; inventory_reserved_note: string | null; status_1_updated_at: string | null }>(
      sql`select id, project_id, updated_by_user_id, extended_cost::text, inventory_reserved_note, status_1_updated_at::text from projects.items order by id`,
    );
    expect(items.map((i) => [i.id, i.project_id, i.updated_by_user_id, i.extended_cost])).toEqual([
      [I(1), P.lakeside, ben, '499.00'],
      [I(2), P.lakeside, null, '169.98'],
      [I(3), P.hillcrest, null, '499.00'], // a user id the app no longer has
      [I(4), P.hillcrest, null, '175.00'],
      [I(5), P.shop, ben, '998.00'],
    ]);
    expect(items[0]).toMatchObject({ inventory_reserved_note: 'Reserved for Lakeside Theater. Not available', status_1_updated_at: '2025-06-03 10:00:00' });

    const activity = await rows<{ user_id: string | null; user_name: string | null }>(sql`select user_id, user_name from projects.item_activity_log order by id`);
    expect(activity).toEqual([{ user_id: ben, user_name: 'Ben Owner' }, { user_id: null, user_name: 'Sam Fielder' }, { user_id: null, user_name: null }]);
    expect(await rows(sql`select user_id, user_name, content from projects.item_comments`)).toEqual([{ user_id: mike, user_name: 'Mike Tech', content: 'Black finish confirmed' }]);
    expect(await rows(sql`select updated_by, sections from projects.technician_checklists`)).toEqual([
      { updated_by: mike, sections: [{ id: 's1', why: 'Install 7.2 theater', tasks: [{ id: 't1', text: 'Mount the screen', completed: true }, { id: 't2', text: 'Run speaker wire', completed: false }], title: 'Theater', whyInferred: false }] },
    ]);
    expect(await rows(sql`select storage_key, uploaded_by, uploaded_by_name from projects.project_documents`)).toEqual([
      { storage_key: `project-documents/${P.lakeside}/1714550000000-floor-plan.pdf`, uploaded_by: ben, uploaded_by_name: 'Ben Owner' },
    ]);
    expect(await rows(sql`select id, file_url, uploaded_by from projects.product_manuals order by id`)).toEqual([
      { id: 'c3000000-0000-4000-8000-000000000001', file_url: '/os-manuals/manuals/1714550000000-abc123-Sonos_Amp.pdf', uploaded_by: ben },
      { id: 'c3000000-0000-4000-8000-000000000002', file_url: 'https://manuals.example.com/mount.pdf', uploaded_by: null },
    ]);
    expect(await rows(sql`select item_id, manual_id, match_score::text from projects.item_manuals order by id`)).toEqual([
      { item_id: I(1), manual_id: 'c3000000-0000-4000-8000-000000000001', match_score: '0.92' },
      { item_id: I(2), manual_id: 'c3000000-0000-4000-8000-000000000002', match_score: null },
    ]);
    expect(await rows(sql`select actor_id, actor_name, target_user_id, target_user_name, action from projects.admin_audit_logs order by id`)).toEqual([
      { actor_id: ben, actor_name: 'Ben Owner', target_user_id: mike, target_user_name: 'Mike Tech', action: 'disable' },
      { actor_id: 'unknown', actor_name: 'Sam Fielder', target_user_id: null, target_user_name: null, action: 'feature_toggle' },
      { actor_id: 'unknown', actor_name: null, target_user_id: null, target_user_name: null, action: 'scope_refresh' },
    ]);

    // Settings: production's switches replace the seeded ones; the package-sync switch (a dropdown row) comes too.
    expect(await rows(sql`select id, enabled from projects.feature_settings order by id`)).toEqual([
      { id: 'ai_checklist', enabled: false },
      { id: 'inventory_app', enabled: true },
      { id: 'inventory_webhook', enabled: true },
      { id: 'manuals', enabled: true },
      { id: 'package_tracker_app', enabled: true },
      { id: 'reports', enabled: true }, // made in ProTech OS, not in the source: kept
    ]);
    expect(await rows(sql`select type, value, is_active from projects.dropdown_options where id = 'system-package-sync-enabled'`)).toEqual([
      { type: 'app_setting', value: 'package_sync_enabled', is_active: false },
    ]);
    expect(await rows(sql`select enabled, baseline_established_at::text from projects.dtools_import_settings`)).toEqual([{ enabled: false, baseline_established_at: '2025-03-01 00:00:00' }]);
    expect(await rows(sql`select dtools_project_id, import_consumed from projects.dtools_import_baseline order by 1`)).toEqual([
      { dtools_project_id: 'dtools-fixture-1001', import_consumed: true },
      { dtools_project_id: 'dtools-fixture-1002', import_consumed: false },
    ]);
    expect(await rows(sql`select details from projects.dtools_import_runs`)).toEqual([{ details: { imported: ['dtools-fixture-1001'] } }]);
    expect(await rows(sql`select id, result, delivered_at::text, payload->>'eventId' as event from projects.inventory_deduction_outbox order by id`)).toEqual([
      { id: 'e0000000-0000-4000-8000-000000000001', result: null, delivered_at: null, event: 'e0000000-0000-4000-8000-000000000001' },
      { id: 'e0000000-0000-4000-8000-000000000002', result: null, delivered_at: null, event: 'e0000000-0000-4000-8000-000000000002' },
      { id: 'e0000000-0000-4000-8000-000000000003', result: 'needs_match', delivered_at: '2025-06-03 10:00:02+00', event: 'e0000000-0000-4000-8000-000000000003' },
    ]);
    expect(await rows(sql`select project_item_id, decision from projects.package_sync_log`)).toEqual([{ project_item_id: I(2), decision: 'applied' }]);
    // The two package-sync tables have no id column: copied on their (package_id, project_item_id) pair.
    expect(await rows(sql`select package_id, project_item_id, set_by, created_at::text from projects.package_item_links order by package_id collate "C", project_item_id::text collate "C"`)).toEqual([
      { package_id: 'pkg "quoted", 4', project_item_id: I(3), set_by: ben, created_at: '2025-04-12 08:00:00+00' },
      { package_id: 'pkg-fixture-1', project_item_id: I(1), set_by: 'unknown', created_at: '2025-05-15 09:05:00+00' }, // Sam
      { package_id: 'pkg-fixture-1', project_item_id: I(2), set_by: ben, created_at: '2025-05-15 09:00:00+00' },
      { package_id: 'pkg-fixture-2', project_item_id: I(1), set_by: ben, created_at: '2025-05-18 10:00:00+00' },
      { package_id: 'pkg-fixture-2', project_item_id: I(5), set_by: 'unknown', created_at: '2025-06-01 07:10:00+00' }, // deleted account
      { package_id: 'pkg-fixture-3', project_item_id: I(2), set_by: mike, created_at: '2025-05-20 12:30:00+00' },
    ]);
    expect(await rows(sql`select package_id, project_item_id, last_package_status, last_target_status from projects.package_sync_state order by package_id collate "C", project_item_id::text collate "C"`)).toEqual([
      { package_id: 'pkg "quoted", 4', project_item_id: I(3), last_package_status: 'delivered', last_target_status: 'Delivered' },
      { package_id: 'pkg-fixture-1', project_item_id: I(1), last_package_status: 'in_transit', last_target_status: 'In Transit' },
      { package_id: 'pkg-fixture-1', project_item_id: I(2), last_package_status: 'delivered', last_target_status: 'Delivered' },
      { package_id: 'pkg-fixture-2', project_item_id: I(1), last_package_status: 'delivered', last_target_status: 'Delivered' },
      { package_id: 'pkg-fixture-2', project_item_id: I(5), last_package_status: 'label_created', last_target_status: null },
    ]);
    // Planned exclusions: logins, sessions, MCP credentials, the legacy role table.
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from projects.user_roles`))[0]!.n).toBe(0);

    const steps = await stepsOf(runId);
    expect(steps.feature_settings).toMatchObject({ rowsWritten: 5, rowsReplaced: 1 });
    expect(Object.values(steps).every((s) => s.rowsSkipped === 0)).toBe(true);

    const checks = await checksOf(runId);
    expect(checks['run.tables']).toMatchObject({ status: 'pass', message: 'All 24 source tables are known to the copy.' });
    const notCopied = (checks['run.tables']!.details as { notCopied: Array<{ table: string }> }).notCopied.map((n) => n.table);
    expect(notCopied).toEqual(expect.arrayContaining(['users', 'sessions', 'mcp_credentials', 'user_roles']));
    expect(notCopied).not.toContain('package_item_links');
    expectCleanChecks(checks, ['dropdown_options', 'projects', 'project_documents', 'technician_checklists', 'items', 'item_activity_log', 'item_comments', 'product_manuals',
      'item_manuals', 'dtools_import_settings', 'dtools_import_baseline', 'dtools_import_runs', 'admin_audit_logs', 'inventory_deduction_outbox', 'package_sync_log',
      'package_item_links', 'package_sync_state']);
    expect(checks['feature_settings.extra']).toMatchObject({ status: 'warn', details: { notFromCopy: ['reports'] } });
    const money = await db.select().from(datamoveChecks).where(sql`${datamoveChecks.runId} = ${runId} and ${datamoveChecks.kind} = 'money'`).orderBy(asc(datamoveChecks.id));
    expect(money.map((c) => [c.status, c.message])).toEqual([
      ['pass', 'Item cost per unit: 1,587.34 in ProTech OS equals the source.'],
      ['pass', 'Item discounts: 10.00 in ProTech OS equals the source.'],
      ['pass', 'Item extended cost: 2,340.98 in ProTech OS equals the source.'],
    ]);

    // People not matched: Sam (everything he touched) and the deleted account; clients not in the customer list.
    const unmatched = await db.select().from(datamoveUnmatched).where(eq(datamoveUnmatched.runId, runId)).orderBy(sql`${datamoveUnmatched.kind} collate "C"`, sql`${datamoveUnmatched.key} collate "C"`);
    expect(unmatched.map((u) => [u.kind, u.key, u.label, u.rows])).toEqual([
      ['customer', 'projects client: office@hillcrest.example', 'Hillcrest Dental', 1],
      ['person', '(no email) projects user a0000000-0000-4000-8000-0000000000ff', 'Projects user a0000000-0000-4000-8000-0000000000ff', 2],
      ['person', 'sam@subcontractor.example', 'Sam Fielder', 5],
    ]);
    expect(unmatched[0]!.details).toMatchObject({ reason: 'no customer matches', what: { 'Projects jobs': 1 }, examples: ['projects "Hillcrest Office"'] });
    expect(unmatched[2]!.details).toMatchObject({
      what: { 'Projects jobs (created by)': 1, 'Projects items (last changed by)': 1, 'Projects item activity': 1, 'Projects admin audit log': 1, 'Projects package links (set by)': 1 },
    });
  });

  it('a rerun changes nothing, then picks up a source edit and a person added since', async () => {
    const first = await copy('projects');
    const snapshot = async () => ({
      projects: await rows(sql`select * from projects.projects order by id`),
      items: await rows(sql`select * from projects.items order by id`),
      outbox: await rows(sql`select * from projects.inventory_deduction_outbox order by id`),
      log: await rows(sql`select * from projects.item_activity_log order by id`),
      links: await rows(sql`select * from projects.package_item_links order by package_id, project_item_id`),
      state: await rows(sql`select * from projects.package_sync_state order by package_id, project_item_id`),
    });
    const before = await snapshot();
    const second = await copy('projects');
    expect(await snapshot()).toEqual(before);
    expectCleanChecks(await checksOf(second), ['projects', 'items', 'item_activity_log', 'inventory_deduction_outbox', 'package_item_links', 'package_sync_state']);
    expect(Object.values(await stepsOf(second)).map((s) => s.rowsWritten)).toEqual(Object.values(await stepsOf(first)).map((s) => s.rowsWritten));

    await onSource(projectsUrl, (c) => c.query(`update items set item_name = 'Sonos Amp (v2)' where id = '${I(1)}'`));
    await createUser({ email: 'sam@subcontractor.example', name: 'Sam', role: 'technician' });
    try {
      await copy('projects');
      const sam = (await loadPeople(db)).get('sam@subcontractor.example');
      expect(await rows(sql`select item_name from projects.items where id = ${I(1)}`)).toEqual([{ item_name: 'Sonos Amp (v2)' }]);
      expect(await rows(sql`select created_by_id from projects.projects where id = ${P.hillcrest}`)).toEqual([{ created_by_id: sam }]);
      expect((await rows<{ n: number }>(sql`select count(*)::int as n from projects.items`))[0]!.n).toBe(5);
    } finally {
      await onSource(projectsUrl, (c) => c.query(`update items set item_name = 'Sonos Amp' where id = '${I(1)}'`));
    }
  });

  it('warns about a source column it does not know', async () => {
    await onSource(projectsUrl, (c) => c.query('alter table items add column color text'));
    try {
      const checks = await checksOf(await copy('projects'));
      expect(checks['items.columns']).toMatchObject({ status: 'warn', message: 'public.items has 1 column the copy does not know (not copied): color.' });
    } finally {
      await onSource(projectsUrl, (c) => c.query('alter table items drop column color'));
    }
  });
});

describe('composite keys (Projects package links and sync state)', () => {
  const pair = (pkg: string, item: string) => JSON.stringify([pkg, item]);

  it('pages over the pair, pauses and fails mid-step, and resumes from the pair cursor without losing or repeating a row', async () => {
    const run = await startRun(db, 'projects', null);
    // Tick in batches of 2; once the first package-link batch is in, the clock jumps so the tick pauses there.
    let jump = false;
    let clock = 0;
    const msg = await tick(db, {
      batchSize: 2, budgetMs: 1000, now: () => (jump ? (clock += 1e9) : clock),
      log: (m) => { if (m.startsWith('projects.package_item_links:')) jump = true; },
    });
    expect(msg).toMatch(/paused in package_item_links/);
    let step = (await stepsOf(run.id)).package_item_links!;
    // The first page follows the source database's own sort order (which differs between databases: CI's ignores
    // punctuation), so the expected pairs and cursor come from the source itself.
    const firstPage = await onSource(projectsUrl, async (c) => (await c.query<{ package_id: string; project_item_id: string }>(
      'select package_id, project_item_id::text as project_item_id from package_item_links order by package_id, project_item_id limit 2')).rows);
    const lastOfPage = firstPage[1]!;
    expect(step).toMatchObject({ status: 'running', rowsRead: 2, rowsWritten: 2, cursor: pair(lastOfPage.package_id, lastOfPage.project_item_id) });
    expect(await rows(sql`select package_id, project_item_id from projects.package_item_links order by package_id collate "C", project_item_id::text collate "C"`)).toEqual(
      [...firstPage].sort((x, y) => (x.package_id === y.package_id ? (x.project_item_id < y.project_item_id ? -1 : 1) : x.package_id < y.package_id ? -1 : 1)),
    );

    // The source changes under the copy: the next batch fails, the run stops with the error and keeps its cursor.
    await onSource(projectsUrl, (c) => c.query('alter table package_item_links rename column set_by to set_by_old'));
    try {
      await tick(db, { batchSize: 2 });
      const [failed] = await db.select().from(datamoveRuns).where(eq(datamoveRuns.id, run.id));
      expect(failed!.status).toBe('failed');
      expect(failed!.error).toMatch(/set_by/);
      step = (await stepsOf(run.id)).package_item_links!;
      expect(step).toMatchObject({ status: 'failed', rowsRead: 2, cursor: pair(lastOfPage.package_id, lastOfPage.project_item_id) });
    } finally {
      await onSource(projectsUrl, (c) => c.query('alter table package_item_links rename column set_by_old to set_by'));
    }

    // Resume (the Data move page's button): carries on after the pair cursor, across a package id shared by two batches.
    const a = await loggedIn('ben@protech.example');
    expect((await a.post(`/api/admin/datamove/runs/${run.id}/resume`)).status).toBe(200);
    for (let i = 0; i < 50 && (await tick(db, { batchSize: 2 })) !== 'No data move is running.'; i++);
    const [done] = await db.select().from(datamoveRuns).where(eq(datamoveRuns.id, run.id));
    expect(done!.status).toBe('done');
    step = (await stepsOf(run.id)).package_item_links!;
    const [lastPair] = await onSource(projectsUrl, async (c) => (await c.query<{ package_id: string; project_item_id: string }>(
      'select package_id, project_item_id::text as project_item_id from package_item_links order by package_id desc, project_item_id desc limit 1')).rows);
    expect(step).toMatchObject({ status: 'done', rowsRead: 6, rowsWritten: 6, rowsSkipped: 0, cursor: pair(lastPair!.package_id, lastPair!.project_item_id) });
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from projects.package_item_links`))[0]!.n).toBe(6);
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from projects.package_sync_state`))[0]!.n).toBe(5);
    const copied = await rows<{ target_key: string; source_key: string }>(sql`select target_key, source_key from datamove.copied_rows
      where app = 'projects' and step = 'package_item_links' order by target_key collate "C"`);
    expect(copied.map((c) => c.target_key)).toEqual([
      pair('pkg "quoted", 4', I(3)), pair('pkg-fixture-1', I(1)), pair('pkg-fixture-1', I(2)), pair('pkg-fixture-2', I(1)), pair('pkg-fixture-2', I(5)), pair('pkg-fixture-3', I(2)),
    ]);
    expect(copied.every((c) => c.source_key === c.target_key)).toBe(true);
    expectCleanChecks(await checksOf(run.id), ['package_item_links', 'package_sync_state']);
  });

  it('never overwrites a pair made in ProTech OS; reports it as a conflict', async () => {
    await db.execute(sql`insert into projects.package_item_links (package_id, project_item_id, set_by) values ('pkg-fixture-3', ${I(2)}, 'made-in-protech-os')`);
    const runId = await copy('projects');
    const checks = await checksOf(runId);
    expect(checks['package_item_links.conflicts']).toMatchObject({ status: 'fail' });
    expect(checks['package_item_links.conflicts']!.message).toContain(`id already used by a row made in ProTech OS (1; e.g. ${pair('pkg-fixture-3', I(2))})`);
    expect(await rows(sql`select set_by from projects.package_item_links where package_id = 'pkg-fixture-3'`)).toEqual([{ set_by: 'made-in-protech-os' }]);
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from projects.package_item_links`))[0]!.n).toBe(6);
    expect(checks['package_item_links.sample']!.status).toBe('pass');
  });
});

describe('Inventory copier', () => {
  it('copies locations, folders, stock, the ledger and settings with their ids; maps audit people; checks the money', async () => {
    // What ProTech OS start-up leaves behind: the settings row with its defaults.
    await db.insert(appSettings).values({ id: 1 });
    const runId = await copy('inventory');
    const ben = (await loadPeople(db)).get('ben@protech.example')!;

    expect(await rows(sql`select id, type, name, slug from inventory.locations order by sort_order`)).toEqual([
      { id: '21000000-0000-4000-8000-000000000001', type: 'van', name: 'Van Stock', slug: 'van-stock' },
      { id: '21000000-0000-4000-8000-000000000002', type: 'warehouse', name: 'Warehouse', slug: 'warehouse' },
      { id: '21000000-0000-4000-8000-000000000003', type: 'warehouse', name: 'Projects', slug: 'projects' },
    ]);
    expect(await rows(sql`select name, parent_folder_id from inventory.folders where id = '22000000-0000-4000-8000-000000000003'`)).toEqual([
      { name: 'Bin 2', parent_folder_id: '22000000-0000-4000-8000-000000000002' },
    ]);
    const stock = await rows<Record<string, unknown>>(sql`select id, name, category::text, quantity, cost::text, sale_price::text, tags, wire_length_ft::text, consumable_status::text,
      condition::text, source_item_id, origin_folder_id, project_status::text, sundry_tracking_mode::text, group_id, image_url, updated_at::text from inventory.items order by id`);
    expect(stock).toHaveLength(6);
    expect(stock[0]).toMatchObject({
      name: 'Sonos Amp', category: 'device', quantity: 5, cost: '499.00', sale_price: '699.00', tags: ['amp', 'sonos'], condition: 'brand_new',
      group_id: '23000000-0000-4000-8000-000000000001', image_url: '/uploads/1714550000000-sonos-amp.jpg', updated_at: '2025-06-02 15:00:05',
    });
    expect(stock[1]).toMatchObject({ category: 'wire', wire_length_ft: '850.50' });
    expect(stock[2]).toMatchObject({ category: 'consumable', consumable_status: 'low', tags: null });
    expect(stock[3]).toMatchObject({ source_item_id: I(1), origin_folder_id: '22000000-0000-4000-8000-000000000002', project_status: 'van' });
    expect(stock[4]).toMatchObject({ source_item_id: I(2), origin_folder_id: null, project_status: 'locker' });
    expect(stock[5]).toMatchObject({ sundry_tracking_mode: 'quantity' });

    expect(await rows(sql`select user_id, action, after_values from inventory.audit_logs order by id`)).toEqual([
      { user_id: ben, action: 'update', after_values: { quantity: 5 } },
      { user_id: null, action: 'create', after_values: { name: 'Keystone jacks', category: 'consumable' } }, // Taylor has no ProTech OS user
      { user_id: null, action: 'project_deduction_applied', after_values: { quantity: 5, projectItemId: I(3) } },
    ]);
    expect(await rows(sql`select project_item_id, inventory_item_id, set_by from inventory.project_item_inventory_links order by 1`)).toEqual([
      { project_item_id: I(3), inventory_item_id: INV(1), set_by: 'Ben Owner' },
      { project_item_id: I(5), inventory_item_id: INV(1), set_by: 'Ben Owner' },
    ]);
    expect(await rows(sql`select project_item_id, deduct_cycle, result, qty_before, qty_after, restore_event_ids from inventory.project_inventory_deductions order by id`)).toEqual([
      { project_item_id: I(3), deduct_cycle: 1, result: 'applied', qty_before: 6, qty_after: 5, restore_event_ids: ['fixture-revert-1'] },
      { project_item_id: I(1), deduct_cycle: 1, result: 'needs_match', qty_before: null, qty_after: null, restore_event_ids: null },
    ]);
    expect(await rows(sql`select kind, project_item_id, resolved_at::text from inventory.project_deduction_flags order by id`)).toEqual([
      { kind: 'reserved_conflict', project_item_id: I(2), resolved_at: null },
      { kind: 'revert', project_item_id: I(3), resolved_at: '2025-06-02 17:00:00' },
    ]);
    expect(await rows(sql`select flag_id, status from inventory.alert_outbox`)).toEqual([{ flag_id: '28000000-0000-4000-8000-000000000001', status: 'sent' }]);
    expect(await rows(sql`select message_id, parsed_intent->>'action' as action, audit_log_id from inventory.sms_logs order by id`)).toEqual([
      { message_id: 'fixture-msg-1', action: 'add', audit_log_id: '26000000-0000-4000-8000-000000000002' },
      { message_id: null, action: null, audit_log_id: null },
    ]);
    expect(await rows(sql`select phone from inventory.sms_approved_numbers`)).toEqual([{ phone: '+12155550142' }]);
    expect(await rows(sql`select canonical_name from inventory.voice_aliases`)).toEqual([{ canonical_name: 'Sonos Amp' }]);
    // Production's settings replace the start-up defaults, except the Slack URL, which is not copied.
    const [settings] = await db.select().from(appSettings);
    expect(settings).toMatchObject({ id: 1, lockTimeoutSeconds: 60, slackWebhookUrl: null, slackEnabled: true, clicksendUsername: 'fixture-user', clicksendNumber: '2155550100' });
    // Planned exclusions: logins, sessions, MCP tokens and OAuth (the tables still exist in ProTech OS).
    for (const t of ['users', 'mcp_tokens', 'oauth_clients']) {
      expect((await rows<{ n: number }>(sql`select count(*)::int as n from ${sql.raw(`inventory.${t}`)}`))[0]!.n, t).toBe(0);
    }

    const steps = await stepsOf(runId);
    expect(steps.app_settings).toMatchObject({ rowsWritten: 1, rowsReplaced: 1 });
    const checks = await checksOf(runId);
    expect(checks['run.tables']).toMatchObject({ status: 'pass', message: 'All 23 source tables are known to the copy.' });
    expect(checks['app_settings.columns']).toMatchObject({ status: 'pass', details: { ignored: { slack_webhook_url: expect.stringContaining('D-16') } } });
    expectCleanChecks(checks, ['locations', 'folders', 'folder_groups', 'folder_sections', 'items', 'audit_logs', 'project_inventory_deductions', 'project_item_inventory_links',
      'project_deduction_flags', 'alert_outbox', 'sms_approved_numbers', 'sms_logs', 'voice_aliases', 'app_settings']);
    const money = await db.select().from(datamoveChecks).where(sql`${datamoveChecks.runId} = ${runId} and ${datamoveChecks.kind} = 'money'`).orderBy(asc(datamoveChecks.id));
    expect(money.map((c) => [c.status, c.message])).toEqual([
      ['pass', 'Item cost: 1,179.53 in ProTech OS equals the source.'],
      ['pass', 'Item sale price: 848.00 in ProTech OS equals the source.'],
    ]);

    const unmatched = await db.select().from(datamoveUnmatched).where(eq(datamoveUnmatched.runId, runId));
    expect(unmatched.map((u) => [u.kind, u.key, u.label, u.rows])).toEqual([['person', 'taylor@contractor.example', 'Taylor Tech', 1]]);
  });

  it('a rerun changes nothing; an unknown column is a warning', async () => {
    await copy('inventory');
    const snapshot = async () => ({
      items: await rows(sql`select * from inventory.items order by id`),
      ledger: await rows(sql`select * from inventory.project_inventory_deductions order by id`),
      settings: await rows(sql`select * from inventory.app_settings`),
    });
    const before = await snapshot();
    await onSource(inventoryUrl, (c) => c.query('alter table items add column bin_code text'));
    try {
      const checks = await checksOf(await copy('inventory'));
      expect(await snapshot()).toEqual(before);
      expect(checks['items.columns']).toMatchObject({ status: 'warn', message: 'public.items has 1 column the copy does not know (not copied): bin_code.' });
      expect(checks['items.count']!.status).toBe('pass');
    } finally {
      await onSource(inventoryUrl, (c) => c.query('alter table items drop column bin_code'));
    }
  });

  it('keeps the default locations ProTech OS seeded before the copy and lists them as extra rows', async () => {
    const a = await loggedIn('ben@protech.example');
    expect((await a.get('/api/inventory/locations')).status).toBe(200); // the module's first start seeds its defaults
    const seeded = await db.select().from(invLocations);
    expect(seeded.map((l) => l.name).sort()).toEqual(['Packout', 'Van Stock', 'Warehouse']);
    const checks = await checksOf(await copy('inventory'));
    expect(checks['locations.count']!.status).toBe('pass');
    expect(checks['locations.extra']).toMatchObject({ status: 'warn' });
    expect((checks['locations.extra']!.details as { notFromCopy: string[] }).notFromCopy.sort()).toEqual(seeded.map((l) => l.id).sort());
    expect(await db.$count(invLocations)).toBe(6); // nothing deleted
  });
});

describe('Projects ↔ Inventory links after both copies', () => {
  it('every link points at a copied row, and the projects-inventory-sync job uses them', async () => {
    await copy('projects');
    await copy('inventory');

    // In SQL: every Projects item id that Inventory holds is a copied Projects item, and vice versa.
    const dangling = await rows(sql`
      select 'items.source_item_id' as link, source_item_id as id from inventory.items where source_item_id is not null and source_item_id not in (select id from projects.items)
      union all select 'deductions', project_item_id from inventory.project_inventory_deductions where project_item_id not in (select id from projects.items)
      union all select 'deductions.project_id', project_id from inventory.project_inventory_deductions where project_id not in (select id from projects.projects)
      union all select 'links', project_item_id from inventory.project_item_inventory_links where project_item_id not in (select id from projects.items)
      union all select 'links.inventory_item_id', inventory_item_id from inventory.project_item_inventory_links where inventory_item_id not in (select id from inventory.items)
      union all select 'flags', project_item_id from inventory.project_deduction_flags where project_item_id not in (select id from projects.items)
      union all select 'flags.ledger_id', ledger_id from inventory.project_deduction_flags where ledger_id is not null and ledger_id not in (select id from inventory.project_inventory_deductions)
      union all select 'alerts', flag_id from inventory.alert_outbox where flag_id not in (select id from inventory.project_deduction_flags)
      union all select 'outbox', project_item_id from projects.inventory_deduction_outbox where project_item_id not in (select id from projects.items)
      union all select 'outbox ledger', o.id from projects.inventory_deduction_outbox o join inventory.project_inventory_deductions d on d.source_event_id = o.id
        where d.project_item_id <> o.project_item_id or d.deduct_cycle <> o.deduct_cycle`);
    expect(dangling).toEqual([]);
    expect(await rows(sql`select i.item_name, s.name, l.name as location from projects.items i join inventory.items s on s.source_item_id = i.id
      join inventory.folders f on f.id = s.folder_id join inventory.locations l on l.id = f.location_id order by i.id`)).toEqual([
      { item_name: 'Sonos Amp', name: 'Sonos Amp', location: 'Projects' },
      { item_name: 'Wall mount', name: 'Wall mount', location: 'Projects' },
    ]);

    // The pending stock events: as if the copy ran right after they were queued (the app gives up after 48 hours).
    await db.execute(sql`update projects.inventory_deduction_outbox set created_at = now() where delivered_at is null`);
    resetInventoryApp();
    resetProjectsApp();
    expect(await runProjectsInventorySync()).toBe('2 stock event(s) handled; reserved notes refreshed');

    // I3's event was applied in the Replit Inventory app before the copy (ledger D1): recognised, not taken out again.
    // I5's event is new: taken from the linked stock (5 → 3) once.
    expect(await rows(sql`select project_item_id, result from projects.inventory_deduction_outbox where id like 'e0000000%' order by id`)).toEqual([
      { project_item_id: I(3), result: 'already_processed' },
      { project_item_id: I(5), result: 'applied' },
      { project_item_id: I(1), result: 'needs_match' },
    ]);
    expect(await rows(sql`select quantity from inventory.items where id = ${INV(1)}`)).toEqual([{ quantity: 3 }]);
    expect(await rows(sql`select project_item_id, deduct_cycle, result, inventory_item_id, qty_before, qty_after from inventory.project_inventory_deductions
      where project_item_id in (${I(3)}, ${I(5)}) order by project_item_id`)).toEqual([
      { project_item_id: I(3), deduct_cycle: 1, result: 'applied', inventory_item_id: INV(1), qty_before: 6, qty_after: 5 },
      { project_item_id: I(5), deduct_cycle: 1, result: 'applied', inventory_item_id: INV(1), qty_before: 5, qty_after: 3 },
    ]);

    // Reserved-stock notes are read again from the copied Inventory: the same notes, plus the open review flag.
    const notes = await rows<{ id: string; inventory_reserved_note: string | null }>(sql`select id, inventory_reserved_note from projects.items order by id`);
    expect(notes[0]!.inventory_reserved_note).toBe('Reserved for Lakeside Theater. Not available');
    expect(notes[1]!.inventory_reserved_note).toMatch(/^Reserved for Lakeside Theater\. Not available\. Origin unknown\. Location unconfirmed\. Open flag: /);
    expect(notes.slice(2).map((n) => n.inventory_reserved_note)).toEqual([null, null, null]);

    // Running again changes nothing.
    expect(await runProjectsInventorySync()).toBe('0 stock event(s) handled; reserved notes refreshed');
    expect(await rows(sql`select quantity from inventory.items where id = ${INV(1)}`)).toEqual([{ quantity: 3 }]);
  });
});
