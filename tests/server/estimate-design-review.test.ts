import { expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { checkFinalDesign, creditIncludedParts } from '../../server/proposals/consultations/design-review';
import { compileDesign } from '../../server/proposals/consultations/design';
import { standardsGaps } from '../../server/proposals/consultations/standards-checks';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { os } from '../../server/proposals/os/context';
import { setProposalsContext } from '../../server/proposals';

function part(sku: string, quantity = 1, overrides: Partial<DraftLine> = {}): DraftLine {
  return {
    sku,
    key: sku,
    productId: sku,
    manufacturer: '',
    model: sku,
    name: sku,
    category: '',
    room: 'Den',
    note: '',
    priceCents: 30000,
    costCents: 15000,
    imageUrl: '',
    system: '',
    quantity,
    taxable: true,
    source: 'pricelist',
    laborHoursPerUnit: 0.5,
    msrpCents: null,
    ...overrides,
  };
}
function plan(...lines: DraftLine[]): DraftPlan {
  return {
    lines,
    labor: [],
    title: '',
    summary: '',
    scope: '',
    assumptions: [],
    openQuestions: [],
    rooms: [],
    finished: false,
  };
}
const issues = (...lines: DraftLine[]) => checkFinalDesign(plan(...lines), '', [], []).findings;

it('recommends only missing Sonos Amp supports on installed lines without adding or sourcing equipment', () => {
  const support = (...lines: DraftLine[]) => {
    const draft = plan(...lines);
    const original = structuredClone(draft);
    const gaps = checkFinalDesign(draft, '', [], []).gaps.filter(g => g.key === 'design.sonos-amp');
    expect(draft).toEqual(original);
    return gaps;
  };
  const rack = part('SR-WMS-12U');
  const amp = part('Sonos-Amp', 2);
  const shelf = part('SR-SHELF-2U');
  const mount = part('', 1, { manufacturer: 'Sonos', name: 'Amp Rack Mount' });
  const dual = part('656747375453');
  expect(support(rack, amp, part('SR-SHELF-FIXED-1U'), { ...shelf, note: 'Optional' })).toEqual([expect.objectContaining({
    question: expect.stringContaining('1 × Strong 2U rack shelf (SR-SHELF-2U)'),
    critical: false, searches: [],
  })]);
  expect(support(rack, part('Sonos-Amp', 3), part('4S-RKMTAWW1BLK'))[0].question).toContain('2 × Strong');
  expect(support(rack, amp, mount)[0].question).toContain('1 × Strong');
  expect(support(rack, amp, dual)).toEqual([]);
  expect(support(rack, part('Sonos-Amp', 3), mount, shelf)).toEqual([]);
  expect(support(rack, part('4S-AMPLTIUS1BLK'), part('Sonos Port'), part('Sonos Amp Wall Mount'))).toEqual([]);
  expect(support(amp)).toEqual([]);
});

it('checks final hardware, reserved power, powered banks and the actual uplink', () => {
  const sw = part('USW-16-POE (42W)');
  expect(issues(sw, part('U7-PRO', 3))).toEqual([expect.stringContaining('63 W for a 42 W')]);
  expect(issues(sw, part('U7-PRO', 2))).toEqual([expect.stringContaining('50.4 W with reserve')]);
  expect(issues(sw, part('AN-530-AP-I'))).toEqual([expect.stringContaining('too few compatible PoE++ ports')]);
  expect(issues(sw, part('UP-Siren-PoE', 9))[0]).toContain('too few compatible PoE ports');
  expect(issues(sw, part('C4-CORE3', 10))[0]).toContain('11 connections for 10');
  expect(issues(sw, part('U7-PRO'))).toEqual([]);
  expect(issues(sw, part('C4-CORE3', 9))).toEqual([]);
  expect(issues(part('UDM-SE'), part('U7-PRO', 3))[0]).toContain('PoE+');
  expect(issues(sw, part('AN-530-AP-I', 1, { note: 'Optional' }))).toEqual([]);
  expect(issues(sw, part('U7-PRO', 501))[0]).toContain('Split the network');
});

it('does not assume one switch takes every device on a split or externally powered system', () => {
  const sw = part('USW-16-POE');
  const ap = part('U7-PRO', 3);
  expect(issues(sw, ap, part('UDM-SE'))).toEqual([]);
  expect(issues(sw, sw, part('U7-PRO', 5))[0]).toContain('105 W across 84 W');
  expect(issues(sw, sw, part('AN-530-AP-I'))[0]).toContain('PoE++');
  expect(issues(sw, sw, ap)).toEqual([]);
  expect(issues(sw, ap, part('USW-Pro-24-PoE'))).toEqual([]);
  expect(issues(sw, part('AN-220-RT'), ap)[0]).toContain('63 W');
  expect(checkFinalDesign(plan(sw, ap), 'Keep the existing PoE switch.', [], []).findings).toEqual([]);
  expect(checkFinalDesign(plan(sw, ap), 'We have injectors.', [], []).findings).toEqual([]);
  expect(issues(sw, part('U7-PRO', 3, { note: 'Supply only' }))).toEqual([]);
});

it('rechecks the drive against the final camera count, duration and dual imagers', () => {
  const drive = part('UACC-HDD-E-8TB');
  const recorder = part('UNVR');
  const cams = part('UVC-G6-180', 3);
  expect(issues(recorder, drive, cams)[0]).toContain('11.82 TB');
  const pair = plan(recorder, drive, part('UVC-G6-Turret-W', 2));
  expect(checkFinalDesign(pair, '', [], []).findings).toEqual([]);
  expect(checkFinalDesign(pair, 'Keep 180 days of footage.', [], []).findings[0]).toContain('180 days');
  expect(checkFinalDesign(pair, 'Record continuously.', [], []).findings[0]).toContain('continuous');
  expect(checkFinalDesign(pair, 'Do not record continuously.', [], []).findings).toEqual([]);
  expect(checkFinalDesign(pair, 'Record continuously? We just need motion recording.', [], []).findings).toEqual([]);
  expect(issues(recorder, drive, drive, cams)).toEqual([]);
  expect(issues(recorder, drive, part('UVC-G6-180', 10))[0]).toContain('Size recorder capacity');
  expect(issues(recorder, part('UACC-HDD-E-16TB'), cams)).toEqual([]);
});

it('compares only independent stereo zones with matched amplifier channels', () => {
  const rooms = ['Kitchen', 'Patio', 'Den'].map((room) =>
    part('D85', 2, { key: room, room, manufacturer: 'Origin Acoustics', name: 'Ceiling speaker' }),
  );
  const amp = part('PROA125.2');
  const amps = [{ name: amp.sku, lowZChannels: 4 }] as Parameters<typeof checkFinalDesign>[2];
  const run = (s: string, ...lines: DraftLine[]) =>
    checkFinalDesign(plan(...rooms, amp, ...lines), s, amps, []).findings;
  expect(run('Install three independent stereo zones.')[0]).toContain('at least 6 channels');
  expect(run('Install three independent stereo zones.', amp)).toEqual([]);
  expect(run('Install three independent stereo zones. Keep our existing amplifier.')).toEqual([]);
  expect(run('Install three zones.')).toEqual([]);
  expect(run('Could we do three independent stereo zones?')).toEqual([]);
  expect(run('Install three separate stereo zones.', part('Other', 1, { name: 'Other amplifier' }))).toEqual([]);
});

it('preserves the accessory rule but catches standalone work with no labor', () => {
  const disk = part('UACC-HDD-E-16TB', 1, { laborHoursPerUnit: 0 });
  const run = (s: string, ...lines: DraftLine[]) => checkFinalDesign(plan(disk, ...lines), s, [], []).findings;
  expect(run('Replace the hard drive.')[0]).toContain('standalone');
  expect(run('Replace the hard drive.', part('UNVR'))).toEqual([]);
  expect(run('Supply only.')).toEqual([]);
  expect(run('Do not install the hard drive.')).toEqual([]);
});

const rackText = 'Add an enclosed rack in the den.';
function unresolvedRack() {
  const draft = {
    plan: plan(part('touchscreen')),
    evidence: [] as { lineKey: string; quote: string }[],
    searches: ['audio controller'],
  };
  compileDesign(
    draft.plan,
    [{ role: 'rack', room: 'Den', quantity: 1, cites: [1], state: 'include', model: '' }],
    [part('RP1U-BLANK-CE')],
    rackText,
    draft.evidence,
    [],
  );
  expect(draft.plan.lines.map((l) => l.sku)).toContain('RP1U-BLANK-CE');
  return draft;
}
it('holds an automatic branded blank while the rack is unresolved, even during specialty sourcing', () => {
  const draft = unresolvedRack();
  const holds = [...draft.plan.openQuestions];
  expect(creditIncludedParts(draft, rackText + ' We have to run the wiring into a new rack.')).toEqual([
    expect.stringContaining('blank panel'),
  ]);
  expect(draft.plan.lines.map((l) => l.sku)).toEqual(['touchscreen']);
  expect(draft.evidence).toEqual([]);
  expect(draft.plan.openQuestions).toEqual(holds);
  expect(creditIncludedParts(draft, rackText)).toEqual([]);
});
it('preserves explicitly requested panels, existing or priced racks and lines without automatic provenance', () => {
  const draft = unresolvedRack();
  for (const extra of [
    'Include our panel.',
    'Add the custom rack panel.',
    'Keep our rack.',
    'We have a 12U rack.',
    'The rack is in place.',
    'The rack is supplied by others.',
  ]) {
    expect(creditIncludedParts(draft, rackText + ' ' + extra)).toEqual([]);
  }
  draft.plan.lines.push(part('SR-WMS-12U'));
  expect(creditIncludedParts(draft, rackText)).toEqual([]);
  draft.plan.lines.pop();
  draft.plan.lines[1].key = 'L1';
  draft.evidence[0].lineKey = 'L1';
  expect(creditIncludedParts(draft, rackText)).toEqual([]);
});

const touch = 'The Control4 CORE Lite bundle includes one Halo Touch remote.';
function kit(quote = touch) {
  const bundle = part('C4-CORE-LITE-TS-V-BL', 1, { manufacturer: 'Control4' });
  const remote = part('C4-HALO-TS-BL', 1, { manufacturer: 'Control4' });
  return {
    plan: plan(bundle, remote),
    searches: [] as string[],
    evidence: [bundle, remote].map((l) => ({ lineKey: l.key, quote })),
  };
}
it('credits only a confirmed duplicate bundle charge before rechecking and retaining unrelated holds', () => {
  const draft = kit();
  draft.plan.openQuestions = ['Confirm dimensions.'];
  expect(standardsGaps(draft.plan, touch).map((g) => g.key)).toContain('standards.remote');
  expect(creditIncludedParts(draft, touch)).toEqual([expect.stringContaining('Halo Touch')]);
  expect(draft.plan.lines.map((l) => l.sku)).toEqual(['C4-CORE-LITE-TS-V-BL']);
  expect(draft.evidence.map((e) => e.lineKey)).toEqual(['C4-CORE-LITE-TS-V-BL']);
  expect(standardsGaps(draft.plan, touch)).toEqual([]);
  expect(draft.plan.openQuestions).toEqual(['Confirm dimensions.']);
  expect(creditIncludedParts(draft, touch)).toEqual([]);
  const sentence = 'The PROA7Plus panel includes built-in Wi-Fi.';
  const panel = kit(sentence);
  for (const l of panel.plan.lines) l.manufacturer = 'Resideo';
  panel.plan.lines[0].sku = 'QC-PROA7PLUS-FA';
  panel.plan.lines[1].sku = 'QC-PROWIFI';
  expect(creditIncludedParts(panel, sentence)[0]).toContain('Wi-Fi module');
});
it('rejects substitutions, optional requests, split locations, extra units and unsupported evidence', () => {
  for (const s of [
    touch + ' Please add another.',
    touch + ' One remote for the patio.',
    'Previous example only, ' + touch,
    'We will order a bundle.',
  ]) {
    const draft = kit();
    expect(creditIncludedParts(draft, s)).toEqual([]);
    expect(draft.plan.lines).toHaveLength(2);
  }
  for (const changes of [
    { sku: 'C4-HALO-BL' },
    { manufacturer: 'Unrelated' },
    { room: 'Patio' },
    { clientSupplied: true as const },
    { note: 'Optional upgrade' },
    { quantity: 2 },
  ]) {
    const draft = kit();
    Object.assign(draft.plan.lines[1], changes);
    expect(creditIncludedParts(draft, touch)).toEqual([]);
  }
  const unconfirmed = kit();
  unconfirmed.evidence.pop();
  expect(creditIncludedParts(unconfirmed, touch)).toEqual([]);
  const unknown = kit();
  unknown.searches.push('Second remote');
  expect(creditIncludedParts(unknown, touch)).toEqual([]);
});

it('keeps private design checks in the rehearsal report, with charges calculated from corrected lines', async () => {
  await resetDb();
  setProposalsContext(undefined);
  try {
    await os();
    const admin = await createUser({ email: 'checker@example.com', role: 'admin' });
    const session = await loggedIn(admin.email);
    const token = (
      await session
        .post('/api/admin/tokens')
        .send({
          userId: admin.id,
          scopes: ['proposals:write'],
          name: 'Private review',
        })
        .expect(201)
    ).body.token;
    await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,sku,sku_norm,model,category,pricing_status,search_text,cost_cents,price_cents,labor_hours,created_at,updated_at) values
      ('bundle','protech','Control4 CORE Lite and Halo Touch Bundle (Black)','Control4','C4-CORE-LITE-TS-V-BL','c4corelitetsvbl','CORE Lite','Controls','verified','control4 core lite halo touch bundle',38000,78000,2.58,'2026','2026'),
      ('remote','protech','Control4 Halo Touch Remote (Black)','Control4','C4-HALO-TS-BL','c4halotsbl','Halo Touch','Controls','verified','control4 halo touch remote',15000,30000,0.25,'2026','2026')`);
    const provider = vi.fn(async () => {
      throw Error('No provider calls');
    });
    vi.stubGlobal('fetch', provider);
    const transcript = 'Install the Control4 CORE Lite bundle in the Den. ' + touch;
    const reading = {
      title: 'Den controls',
      summary: 'Control4 controls',
      scope: transcript,
      assumptions: [],
      questions: [],
      items: ['bundle', 'remote'].map((productId) => ({
        productId,
        quantity: 1,
        room: 'Den',
        system: 'Controls',
        basis: 'requested',
        citations: [touch],
        reason: '',
      })),
      options: [],
      searches: [],
      prewire: [],
      clientInstallations: [],
      requirements: [],
    };
    const result = (
      await request(app)
        .post('/api/agent/tools/proposals_rehearse_estimate')
        .set('Authorization', 'Bearer ' + token)
        .send({ synthetic: true, transcript, readings: [JSON.stringify(reading)] })
        .expect(200)
    ).body.result;
    expect(result).toMatchObject({ status: 'review', paidRunStarted: false, saved: false });
    expect(result.report.designReview.corrections).toHaveLength(1);
    expect(result.report.items.map((i: { sku: string }) => i.sku)).toContain('C4-CORE-LITE-TS-V-BL');
    expect(result.report.items.map((i: { sku: string }) => i.sku)).not.toContain('C4-HALO-TS-BL');
    expect(JSON.stringify(result.proposal)).not.toMatch(/designReview|duplicate|C4-HALO-TS-BL/);
    await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,sku,sku_norm,model,category,pricing_status,search_text,cost_cents,price_cents,labor_hours,created_at,updated_at) values
      ('switch','protech','UniFi 16-port PoE switch','UniFi','USW-16-POE','usw16poe','USW-16-POE','Network','verified','unifi usw-16-poe switch',30000,50000,0.50,'2026','2026'),
      ('ap','protech','UniFi U7 Pro access point','UniFi','U7-PRO','u7pro','U7-PRO','Network','verified','unifi u7-pro access point',12500,18000,0.5,'2026','2026')`);
    const order = 'Install one UniFi USW-16-POE switch and three UniFi U7-Pro access points.';
    const network = {
      ...reading,
      title: 'Wi-Fi',
      summary: 'Install network equipment.',
      scope: order,
      items: ['ap', 'switch'].map((productId) => ({
        productId,
        quantity: productId === 'ap' ? 3 : 1,
        room: 'Den',
        system: 'Network',
        basis: 'requested',
        citations: [order],
        reason: '',
      })),
    };
    const checked = (
      await request(app)
        .post('/api/agent/tools/proposals_rehearse_estimate')
        .set('Authorization', 'Bearer ' + token)
        .send({ synthetic: true, transcript: order + ' Keep the current router.', readings: [JSON.stringify(network)] })
        .expect(200)
    ).body.result;
    expect(checked.status).toBe('review');
    expect(checked.report.designReview.findings).toEqual([expect.stringContaining('63 W for a 42 W')]);
    const warning = checked.report.designReview.findings[0];
    expect(checked.report.completeness).toMatchObject({
      status: 'incomplete',
      blockers: expect.arrayContaining([warning]),
    });
    expect(checked.report.gaps).toContainEqual({ question: warning, critical: true });
    expect(checked.review).toContain('Critical · ' + warning);
    expect(JSON.stringify(checked.proposal)).not.toContain(warning);
    expect(provider).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    setProposalsContext(undefined);
  }
});

it('flags separate surveillance and alarm packages once, retaining the priced lines for review', () => {
  const camera = part('UVC-G6-Turret-W', 2);
  const panel = part('QC-PROA7PLUS-FA');
  const base = plan(camera, panel);
  const before = JSON.stringify(base);
  const video = 'Separate security package: two hardwired cameras and a recorder.';
  const alarm = 'Present the intrusion package separately for review.';
  const options = [video, alarm, 'Present the surveillance system separately from the network.'];
  const report = checkFinalDesign(base, '', [], [], options);
  expect(report.gaps.filter(g => g.key === 'design.options')).toEqual([
    expect.objectContaining({ critical: true, question: expect.stringContaining('Camera and alarm packages') }),
  ]);
  expect(JSON.stringify(base)).toBe(before);
  expect(checkFinalDesign(base, '', [], [], [video]).findings[0]).toContain('Camera package');
  expect(checkFinalDesign(base, '', [], [], [alarm]).findings[0]).toContain('Alarm package');
  expect(checkFinalDesign(plan(panel), '', [], [], [video]).findings).toEqual([]);
  expect(checkFinalDesign(plan({ ...camera, clientSupplied: true }), '', [], [], [video]).findings).toEqual([]);
  expect(checkFinalDesign(plan({ ...camera, priceCents: 0 }), '', [], [], [video]).findings).toEqual([]);
  for (const choice of [
    'Separate professional monitoring on the alarm system.',
    'Offer additional camera hardware separately.',
    'Do not separate the surveillance package.',
    'Present the service plan separately for the camera system.',
    'Quote the existing alarm system maintenance separately.',
    'Consider adding a second camera later.',
  ]) expect(checkFinalDesign(base, '', [], [], [choice]).gaps.some(g => g.key === 'design.options')).toBe(false);
});

it('reviews independent whole-system choices even when only a peripheral has been priced', () => {
  const motion = part('detector', 2, { system:'Alarm' });
  const bell = part('entry station', 1, { system:'Video Entry' });
  const view = part('junction', 3, { system:'Surveillance' });
  const choices = [
    'Security alarm hardware is an independently priced bundle.',
    'Offer the cameras and video entry as a separately selectable package.',
  ];
  const overlap = (parts: DraftLine[], alternatives: string[]) =>
    checkFinalDesign(plan(...parts), '', [], [], alternatives).gaps.filter(g => g.key === 'design.options');
  expect(overlap([motion, bell], choices)).toEqual([
    expect.objectContaining({ critical:true, question:expect.stringContaining('Camera and alarm packages') }),
  ]);
  expect(overlap([view], choices)[0].question).toContain('Camera package');
  expect(overlap([motion], choices)[0].question).toContain('Alarm package');
  expect(overlap([motion, view, bell], [
    'Present a separate support package for the alarm.',
    'Quote an additional camera system separately.',
    'Offer the lighting package separately from the alarm.',
    'An independently priced bundle for the patio speakers alongside the surveillance system.',
  ])).toEqual([]);
  expect(overlap([{...view, clientSupplied:true}, {...motion, priceCents:0}], choices)).toEqual([]);
});

it('recognizes separately priced systems without charging or dropping anything in review', () => {
  const theater = part('projector', 1, {system:'Home Theater'});
  const base = plan(theater, part('speaker', 2, {system:'Audio'}), part('entry', 1, {system:'Video Entry'}),
    part('contact', 3, {system:'Alarm'}));
  const saved = JSON.stringify(base);
  const overlap = (s:string) => checkFinalDesign(base, '', [], [], [s]).gaps.filter(g => g.key === 'design.options');
  for (const option of [
    'Quote the home theater package separately.',
    'The audio system is independently priced.',
    'Price the audio hardware separately from the landscape package.',
  ]) expect(overlap(option), option).toEqual([expect.objectContaining({critical:true})]);
  for (const plural of ['systems', 'packages', 'bundles']) {
    const warning = overlap('Video entry and intrusion are separately selectable ' + plural + '.');
    expect(warning[0].question).toContain('Camera and alarm packages');
  }
  for (const option of [
    'Quote the patio audio package separately.',
    'Offer the lighting package separately from the audio system.',
    'Quote the audio package for the loft separately.',
    'Do not quote the audio system separately.',
    'Offer an additional home theater package separately.',
    'Quote the audio support package separately.',
    'Quote the audio upgrades separately.',
    'Quote the audio from a separately priced system.',
  ]) expect(overlap(option), option).toEqual([]);
  expect(JSON.stringify(base)).toBe(saved);
});
