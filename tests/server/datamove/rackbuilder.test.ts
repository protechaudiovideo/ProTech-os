// Phase 6: the Rack Builder copier against the app's real schema (its drizzle-kit push of lib/db/src/schema)
// and fictional rows.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, asc, eq, sql } from 'drizzle-orm';
import { datamoveChecks } from '@shared/schema';
import {
  aiUsage, artworkJobs, assets, changeNotifications, deviceRequests, devices, dtoolsCloudImports, favorites, proposalImportComparisons, proposalImports,
  rackLayoutPlans, rackStandards, rackVersions,
} from '@shared/schema/rackbuilder';
import { createUser, db, resetDb } from '../helpers';
import { loadPeople } from '../../../server/datamove/matching';
import { NO_PERSON, parentNotCopied } from '../../../server/datamove/copiers/rackbuilder';
import { seedStarterDevices } from '../../../server/rackbuilder/lib/seed';
import { createSourceDb, dropSourceDb, onSource } from './source-db';
import { checksOf, copyApp, failures, stepsOf, unmatchedOf } from './run-helpers';

const id = (s: string) => `00000000-0000-4000-8000-${s.padStart(12, '0')}`;
const STANDARD = '00000000-0000-4000-8000-000000000002';
let url: string;
let starterCount: number;

beforeAll(async () => {
  url = await createSourceDb('rackbuilder', ['rackbuilder-schema.sql', 'rackbuilder-seed.sql']);
});
afterAll(() => dropSourceDb('rackbuilder'));

beforeEach(async () => {
  await resetDb();
  process.env.SRC_RACKBUILDER_DATABASE_URL = url;
  await createUser({ email: 'ben@protech.example', name: 'Ben', role: 'admin' });
  await createUser({ email: 'mike@protech.example', name: 'Mike', role: 'technician' });
  // What ProTech OS does on first use: the starter devices and the default standards row.
  await seedStarterDevices();
  starterCount = await db.$count(devices);
  await db.insert(rackStandards).values({ id: STANDARD });
});

const ids = async (rows: Promise<Array<{ id: string }>>) => (await rows).map((r) => r.id).sort();

describe('Rack Builder copier', () => {
  it('copies the library, projects, racks and history to the people matched by email, replacing the seeded starters', async () => {
    const runId = await copyApp('rackbuilder', { batchSize: 2 });
    expect(await failures(runId)).toEqual([]);
    const people = await loadPeople(db);
    const ben = people.get('ben@protech.example');
    const mike = people.get('mike@protech.example');

    // Starters: production's ids and content took over the seeded rows; the other seeded starters stay.
    const lib = await db.select().from(devices).orderBy(asc(devices.manufacturer), asc(devices.model));
    expect(lib).toHaveLength(starterCount + 2);
    const sonos = lib.find((d) => d.manufacturer === 'Sonos' && d.model === 'Port')!;
    expect(sonos).toMatchObject({ id: id('b1'), verified: true, msrp: 449, dealerCost: 337.5, notes: 'Checked against the spec sheet', width: 'half' });
    expect(lib.find((d) => d.model === 'CORE 3')!.id).toBe(id('b2'));
    expect(lib.find((d) => d.model === 'FA-1000')).toMatchObject({ id: id('b3'), aliases: ['FA1000', 'FA 1000'], msrp: 1299.99, dealerCost: 812.5 });
    const steps = await stepsOf(runId);
    expect(steps.devices).toMatchObject({ rowsWritten: 4, rowsReplaced: 2, rowsSkipped: 0 });
    const checks = await checksOf(runId);
    const money = await db.select().from(datamoveChecks).where(and(eq(datamoveChecks.runId, runId), eq(datamoveChecks.kind, 'money'))).orderBy(asc(datamoveChecks.id));
    expect(money.map((m) => [m.status, m.message])).toEqual([
      ['pass', 'MSRP: 2,197.99 in ProTech OS equals the source.'],
      ['pass', 'Dealer cost: 1,430.25 in ProTech OS equals the source.'],
    ]);
    expect(checks['devices.extra']).toMatchObject({ status: 'warn' });
    expect(checks['devices.extra']!.details).toMatchObject({ extra: starterCount - 2 });

    // People: Ben (mixed-case email) and Mike match; the former employee does not, so their rows are skipped,
    // and so are rows hanging off them. An unmatched approver is left empty.
    const versions = await db.select().from(rackVersions);
    expect(versions.map((v) => [v.id, v.actorId, v.approvedById, v.actorEmail])).toEqual([[id('c21'), ben, null, 'Ben@Protech.example']]);
    expect(versions[0]!.doc).toMatchObject({ placements: [{ deviceId: id('b3'), u: 2 }] });
    expect(steps.rack_versions!.skipped).toEqual({ [NO_PERSON]: 1 });
    expect(await ids(db.select({ id: changeNotifications.id }).from(changeNotifications))).toEqual([id('c32')]);
    expect((await db.select().from(deviceRequests)).map((r) => [r.id, r.userId, r.deviceId])).toEqual([[id('c41'), mike, id('b3')]]);
    const files = await db.select().from(assets).orderBy(asc(assets.id));
    expect(files.map((a) => [a.id, a.ownerId, a.objectPath])).toEqual([
      [id('d1'), ben, 'rackbuilder/verified/7b1f0c1e-0000-4000-8000-000000000001'],
      [id('d3'), ben, 'rackbuilder/verified/7b1f0c1e-0000-4000-8000-000000000003'],
    ]);
    expect(await ids(db.select({ id: proposalImports.id }).from(proposalImports))).toEqual([id('e1')]);
    expect(steps.proposal_imports!.skipped).toEqual({ [parentNotCopied('file')]: 1 });
    expect(await db.$count(proposalImportComparisons)).toBe(0);
    expect(steps.proposal_import_comparisons!.skipped).toEqual({ [parentNotCopied('new import')]: 1 });
    expect((await db.select().from(dtoolsCloudImports)).map((d) => [d.importId, d.fingerprint])).toEqual([[id('e1'), 'fp-fixture-1']]);
    expect((await db.select().from(artworkJobs)).map((j) => [j.id, j.ownerId, j.outputAssetId])).toEqual([[id('f1'), ben, id('d3')]]);
    expect(await ids(db.select({ id: aiUsage.id }).from(aiUsage))).toEqual([id('f2')]);
    expect(await ids(db.select({ id: rackLayoutPlans.id }).from(rackLayoutPlans))).toEqual([id('f5')]);
    expect(steps.rack_layout_plans!.skipped).toEqual({ [parentNotCopied('rack version')]: 1 });
    const [standard] = await db.select().from(rackStandards).where(eq(rackStandards.id, STANDARD));
    expect(standard).toMatchObject({ revision: 3, ventilationGapU: 2, reservedU: [1, 12], groupOrder: ['power', 'amplification', 'networking'] });
    expect(steps.rack_standards).toMatchObject({ rowsReplaced: 1 });

    // Starred devices: copied on their (user, device) pair, the user now the ProTech OS user; the former
    // employee's star is skipped. The count, sample and extra checks find each row by the pair it was copied under.
    const pairs = (await db.select().from(favorites)).map((f) => `${f.userId === ben ? 'ben' : f.userId === mike ? 'mike' : f.userId} ${f.deviceId}`).sort();
    expect(pairs).toEqual([`ben ${id('b1')}`, `ben ${id('b3')}`, `mike ${id('b3')}`, `mike ${id('b4')}`]);
    expect(steps.favorites).toMatchObject({ rowsRead: 5, rowsWritten: 4, skipped: { [NO_PERSON]: 1 } });
    expect(checks['favorites.count']).toMatchObject({ status: 'warn', details: { eligible: 5, expected: 4, present: 4, targetTotal: 4 } });
    expect(checks['favorites.extra']).toBeUndefined();
    const copiedAs = (await db.execute<{ s: string; t: string }>(sql`select source_key as s, target_key as t from datamove.copied_rows where app = 'rackbuilder' and step = 'favorites'`)).rows;
    expect(copiedAs).toContainEqual({ s: JSON.stringify([id('a1'), id('b1')]), t: JSON.stringify([ben, id('b1')]) });

    const unmatched = await unmatchedOf(runId, 'person');
    expect(unmatched.map((u) => [u.key, u.rows])).toEqual([['gone@oldco.example', 7]]);
    expect(unmatched[0]!.details).toMatchObject({
      what: {
        'Rack Builder rack versions': 1, 'Rack Builder approvals (left empty)': 1, 'Rack Builder alerts': 1, 'Rack Builder device requests': 1,
        'Rack Builder files': 1, 'Rack Builder AI usage': 1, 'Rack Builder favorites': 1,
      },
    });
    expect(checks['run.tables']).toMatchObject({ status: 'pass', message: 'All 19 source tables are known to the copy.' });
    for (const [k, c] of Object.entries(checks)) if (k.endsWith('.sample') || k.endsWith('.columns')) expect(c.status, k).toBe('pass');
  });

  it('a seeded starter already used in ProTech OS keeps its id; that device is reported, the rest are copied', async () => {
    const [core3] = await db.select().from(devices).where(eq(devices.model, 'CORE 3'));
    const ben = (await loadPeople(db)).get('ben@protech.example')!;
    await db.insert(deviceRequests).values({ userId: ben, name: 'Made in ProTech OS', ru: 1, deviceId: core3!.id });
    const runId = await copyApp('rackbuilder');
    const checks = await checksOf(runId);
    expect(checks['devices.conflicts']).toMatchObject({ status: 'fail' });
    expect(checks['devices.conflicts']!.message).toMatch(/the row ProTech OS seeded for it is already in use/);
    expect((await db.select().from(devices).where(eq(devices.model, 'CORE 3')))[0]!.id).toBe(core3!.id);
    expect((await db.select().from(devices).where(eq(devices.model, 'Port')))[0]!.id).toBe(id('b1'));
    // 3 production devices copied (CORE 3 refused); all but one starter remain, all unverified.
    expect(await db.$count(devices)).toBe(starterCount + 2);
    expect(await db.$count(devices, eq(devices.verified, false))).toBe(starterCount - 1);
  });

  it('a rerun updates instead of duplicating and picks up people added since; an unknown column is a warning', async () => {
    await copyApp('rackbuilder');
    const snapshot = async () => (await db.execute(sql`select to_jsonb(d) from rackbuilder.devices d order by id`)).rows;
    const before = await snapshot();
    await copyApp('rackbuilder');
    expect(await snapshot()).toEqual(before);

    await createUser({ email: 'gone@oldco.example', name: 'Former', role: 'technician', active: false });
    await onSource(url, (c) => c.query('alter table projects add column color text'));
    try {
      const runId = await copyApp('rackbuilder');
      expect(await failures(runId)).toEqual([]);
      expect((await checksOf(runId))['projects.columns']).toMatchObject({ status: 'warn', message: 'public.projects has 1 column the copy does not know (not copied): color.' });
      const gone = (await loadPeople(db)).get('gone@oldco.example');
      expect((await db.select().from(rackVersions).orderBy(asc(rackVersions.version))).map((v) => [v.version, v.actorId, v.approvedById])).toEqual([
        [1, (await loadPeople(db)).get('ben@protech.example'), gone],
        [2, gone, null],
      ]);
      expect(await db.$count(proposalImportComparisons)).toBe(1);
      expect(await db.$count(rackLayoutPlans)).toBe(2);
      expect(await db.$count(devices)).toBe(starterCount + 2);
      // The rerun adds the former employee's star and leaves the four copied before as they were (no duplicates).
      expect((await db.select().from(favorites)).filter((f) => f.userId === gone).map((f) => f.deviceId)).toEqual([id('b3')]);
      expect(await db.$count(favorites)).toBe(5);
      const checks = await checksOf(runId);
      expect(checks['favorites.count']).toMatchObject({ status: 'pass', details: { present: 5, targetTotal: 5 } });
      expect(checks['favorites.sample']!.status).toBe('pass');
      expect(checks['favorites.extra']).toBeUndefined();
      expect(await unmatchedOf(runId, 'person')).toEqual([]);
    } finally {
      await onSource(url, (c) => c.query('alter table projects drop column if exists color'));
    }
  });
});
