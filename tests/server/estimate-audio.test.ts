import { beforeAll, expect, it } from 'vitest';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign } from '../../server/proposals/consultations/design';
import { matchAudio } from '../../server/proposals/consultations/audio-matching';
import { ensureOriginCatalog, loadCatalog } from '../../server/origin/catalog';
import type { Catalog } from '../../server/origin/engine';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { os } from '../../server/proposals/os/context';

let origin: Catalog;
beforeAll(async () => {
  await resetDb();
  await ensureOriginCatalog(db);
  origin = await loadCatalog(db);
});

function product(sku: string, quantity = 1, room = 'Kitchen'): DraftLine {
  const k = sku.startsWith('G');
  const amp = /^(?:GA|PROA)/.test(sku);
  return {
    sku,
    quantity,
    room,
    key: sku,
    manufacturer: k ? 'KGEAR' : 'Origin Acoustics',
    name: amp ? 'Amplifier' : 'Ceiling speaker',
    category: amp ? 'Amplifiers' : 'Speakers',
    model: sku,
    system: 'Audio',
    priceCents: amp ? 92050 : 7900,
    laborHoursPerUnit: 0.75,
    source: 'pricelist',
    productId: sku,
    costCents: 0,
    msrpCents: null,
    taxable: true,
    imageUrl: '',
    note: '',
  };
}
const d85 = product('D85', 2);
const gh4 = product('GH4', 2);
const ga = product('GA41');
const pro = product('PROA125.1');
const plan = (): DraftPlan => ({
  lines: [],
  rooms: [],
  summary: '',
  title: '',
  scope: '',
  assumptions: [],
  openQuestions: [],
  finished: false,
  labor: [],
});

it('matches D85 with priced active ProA channels, labor and evidence while compiling the consultation', () => {
  const p = plan();
  const proof: { lineKey: string; quote: string }[] = [];
  const text = 'Install two ceiling speakers in the kitchen.';
  compileDesign(
    p,
    [{ room: 'Kitchen', state: 'include', cites: [1], role: 'ceilingSpeaker', quantity: 2, model: '' }],
    [d85, pro],
    text,
    proof,
    [],
    origin,
  );
  expect(p.lines.map((l) => l.sku)).toEqual(['D85', 'PROA125.1']);
  expect(p.lines[1]).toMatchObject({ quantity: 1, priceCents: 92050, laborHoursPerUnit: 0.75, system: 'Audio' });
  expect(proof).toContainEqual({ lineKey: p.lines[1].key, quote: text });
  expect(p.assumptions.join(' ')).toContain('ProA125.1');
});

it('uses numeric D-Tools SKUs only with exact ProA model, expands sold pairs, and preserves stereo', () => {
  const amp = { ...product('PROA125.2'), sku: '1588447' };
  const pc60 = { ...product('PC60', 2), name: 'Professional Ceiling Speakers (Pair)' };
  const result = matchAudio([pc60], [amp], origin, '70V stereo at 30 watt taps');
  expect(result.amplifiers).toEqual([{ sku: '1588447', speakerKey: 'PC60', quantity: 1 }]);
  expect(result.notes.join(' ')).toMatch(/Kitchen L.*Kitchen R/);
  expect(matchAudio([pc60], [amp], origin, '70V').amplifiers).toEqual([]);
  expect(matchAudio([pc60], [amp], origin, '70V at 77 watt taps').amplifiers).toEqual([]);
  expect(matchAudio([pc60], [amp], origin, '').amplifiers).toEqual([]);
});

it('withholds missing, ambiguous and unsafe combinations, and preserves prior amplification', () => {
  for (const lines of [
    [d85, pro],
    [{ ...d85, room: 'Whole house' }],
    [{ ...d85, quantity: 510 }],
    [{ ...d85, sku: 'D855', model: 'D855' }],
  ]) {
    const result = matchAudio(lines, [pro], origin, '');
    expect(result.amplifiers).toEqual([]);
    expect(result.questions).not.toHaveLength(0);
  }
  for (const items of [[], [pro, pro], [{ ...pro, priceCents: 0 }], [{ ...pro, laborHoursPerUnit: -1 }]]) {
    expect(matchAudio([d85], items, origin, '').amplifiers).toEqual([]);
  }
  for (const text of [
    'Use the existing amp',
    'This is a surround system',
    'No new amplifier',
    'We need Dante',
    'Speakers only',
    'Use a Sonos Amp',
  ]) {
    expect(matchAudio([d85], [pro], origin, text).amplifiers).toEqual([]);
  }
});

it('holds optional amplification, mixed-zone constraints and contradictory model identifiers', () => {
  for (const text of [
    'Future amplifier',
    'Maybe add an amp',
    'Amplification provided by others',
    'Use 100V',
    'mixed zones',
  ]) {
    expect(matchAudio([d85], [pro], origin, text).amplifiers).toEqual([]);
  }
  expect(matchAudio([d85], [{ ...pro, model: 'PROA1200.2' }], origin, '').amplifiers).toEqual([]);
  expect(matchAudio([d85], [{ ...pro, sku: '1588467' }], origin, '').amplifiers).toEqual([]);
  expect(matchAudio([d85], [pro], origin, 'Replace a television. Add ceiling speakers.').amplifiers).toHaveLength(1);
  expect(matchAudio([gh4], [ga], origin, 'background music with a long speaker wire run').amplifiers).toEqual([]);
});

it('uses KGEAR for specialty-only equipment, excludes unpriced GA201 and packs shared channels by room', () => {
  const p = plan();
  p.lines = [gh4];
  const quote = 'Install two KGEAR GH4 for background music.';
  compileDesign(p, [], [ga], quote, [{ lineKey: gh4.key, quote }], [], origin);
  expect(p.lines.map((l) => l.sku)).toEqual(['GH4', 'GA41']);
  const result = matchAudio([gh4, { ...gh4, room: 'Dining' }], [ga], origin, quote);
  expect(result.amplifiers).toEqual([{ sku: 'GA41', speakerKey: 'GH4', quantity: 1 }]);
  expect(result.notes.join(' ')).toMatch(/Kitchen.*Dining/);
  expect(matchAudio([gh4], [ga], origin, '').questions.join(' ')).toContain('application');
  expect(matchAudio([{ ...gh4, model: 'GH4R' }], [ga], origin, quote).amplifiers).toEqual([]);
  expect(matchAudio([{ ...gh4, sku: 'GH12', model: 'GH12s' }], [ga], origin, quote).amplifiers).toEqual([]);
});

it('checks exact speaker SKUs through the proposal-editor MCP tool without exposing costs or accepting arbitrary overrides', async () => {
  await os();
  const admin = await createUser({ email: 'sound@example.com', role: 'admin' });
  const session = await loggedIn(admin.email);
  const token = async (scope: string) =>
    (
      await session
        .post('/api/admin/tokens')
        .send({ userId: admin.id, scopes: [scope], name: 'Audio fixture' })
        .expect(201)
    ).body.token;
  const edit = await token('proposals:write');
  const call = (input: object, key = edit) =>
    request(app)
      .post('/api/agent/tools/proposals_audio_match')
      .set('Authorization', 'Bearer ' + key)
      .send(input);
  const payload = { speakers: [{ sku: 'D85', quantity: 2, room: 'Kitchen' }] };
  await call(payload, await token('proposals:read')).expect(403);
  await call({ ...payload, priceCents: 0 }).expect(400);
  await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,model,sku,sku_norm,pricing_status,search_text,price_cents,labor_hours,created_at,updated_at)
    values('od85','protech','Ceiling Speaker','Origin Acoustics','Director D85','D85','d85','verified','d85',80000,0.5,'2026','2026'),
    ('amp','protech','Amplifier','Origin Acoustics','ProA125.1','PROA125.1','proa1251','verified','proa',95000,1,'2026','2026')`);
  await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,model,sku,sku_norm,pricing_status,search_text,price_cents,labor_hours,created_at,updated_at)
    values('gh','protech','Full-Range Speaker','KGEAR','GH4','GH4','gh4','verified','gh4',50000,0.5,'2026','2026'),
    ('ga','protech','Four-Channel Amplifier (150 W)','KGEAR','GA41','GA41','ga41','verified','ga41',200000,0.5,'2026','2026')`);
  const kgear = await call({
    speakers: [{ sku: 'GH4', quantity: 2, room: 'Dining' }],
    application: 'background-music',
  }).expect(200);
  expect(kgear.body.result.amplifiers).toEqual([{ sku: 'GA41', quantity: 1 }]);
  const res = (await call(payload).expect(200)).body.result;
  expect(res.amplifiers).toEqual([{ sku: 'PROA125.1', quantity: 1 }]);
  expect(JSON.stringify(res)).not.toMatch(/costCents|priceCents/);
});
