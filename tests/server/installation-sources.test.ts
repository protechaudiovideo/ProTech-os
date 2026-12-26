import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { installationLabor } from '../../server/proposals/consultations/installation-labor';
import { estimateLabor } from '../../server/proposals/consultations/estimate-labor';
import { commissioning } from '../../server/proposals/consultations/installation-commissioning';
import { retainedSources } from '../../server/proposals/consultations/installation-sources';

const history = { eligible: 0, matches: [], notes: [], adjustments: [], accessories: [] };
function item(name: string, overrides: Partial<DraftLine> = {}): DraftLine {
  return {
    name,
    source: 'catalog',
    key: name,
    productId: name,
    manufacturer: 'Sonos',
    sku: name,
    model: name,
    quantity: 1,
    room: 'Den',
    category: 'Audio',
    system: 'Music',
    priceCents: 40000,
    costCents: 20000,
    laborHoursPerUnit: 0.5,
    msrpCents: null,
    imageUrl: '',
    taxable: true,
    note: '',
    ...overrides,
  };
}
const amps = item('Sonos Amp', { quantity: 2 });
const speaker = item('Sonos One', { room: 'Studio' });
function plan(...lines: DraftLine[]): DraftPlan {
  return {
    title: '',
    summary: '',
    scope: '',
    assumptions: [],
    rooms: ['Den', 'Studio'],
    lines,
    labor: [],
    openQuestions: [],
    finished: true,
  };
}

const visit = [
  'Installer: Two Sonos Amps in the den.',
  'Your turntable has a built-in preamp. Set the player to line output.',
  'The CD player has left and right outputs.',
  'I’ll label both inputs Vinyl and CDs.',
  'We will match levels on both sources.',
  'We’ll disable autoplay on both.',
  'We’ll connect both your players.',
  'Client: Can you teach us to group the rooms and ungroup them while music keeps playing?',
  'Installer: Sure. I’ll let each of you practice on your own phone.',
];
const work = [
  'Install the two Sonos Amps in the den.',
  'Connect your turntable at line level to the first amp.',
  'Connect the existing CD player to the second amp via RCA.',
  'Name the inputs Vinyl and CDs. Turn off automatic playback on both.',
  'Test both sources and balance their levels.',
  'Guide both listeners on their phones.',
  'Practice grouping and separating the rooms while a record continues.',
];
const speech = visit.join('\n');
const scope = work.join(' ');
const quote = () => plan(amps, speaker);
const keys = (t = speech, s = scope, p = quote()) => installationLabor(p, t, s).map((v) => v.key);
const setup = ['retained-sources'];
const both = [...setup, 'audio-training'];

describe('two retained analog inputs and guided playback', () => {
  it('counts one setup allowance and one exercise regardless of repeated promises or priced leads', () => {
    for (const count of [0, 1, 2]) {
      const p = quote();
      if (count) p.lines.push(item('Stereo RCA cable', { quantity: count, laborHoursPerUnit: 0.1 }));
      const before = structuredClone(p.lines);
      const report = estimateLabor(p, history, speech + '\n' + speech, scope);
      expect(report).toMatchObject([
        { hours: 0.5, credit: 0 },
        { hours: 0.5, credit: 0 },
      ]);
      expect(p.labor).toMatchObject([{ key: 'task-retained-sources', room: 'Den' }, { key: 'task-audio-training' }]);
      expect(report[0].basis).toContain('Provisional');
      expect(estimateLabor(p, history, speech, scope)).toEqual(report);
      expect(p.lines).toEqual(before);
      expect(p.labor).toHaveLength(2);
    }
  });

  it('keeps named room and switching facts separate from one retained turntable with a reused lead', () => {
    const jobs = [{ line: amps, room: 'Den', role: 'amp' as const, owned: false, units: 2, evidence: '' }];
    const facts = commissioning(jobs, [], speech, scope, false);
    expect(facts.turntable).toBeUndefined();
    expect(facts.retainedSources).toEqual({ room: 'Den', manual: true, turntable: true, cd: true, lesson: true });
    expect(commissioning(jobs, [], speech, scope, true).retainedSources).toBeUndefined();
    expect(retainedSources([amps], speech + ' Turn autoplay on.', scope)?.manual).toBe(false);
    expect(retainedSources([amps], speech.replace(visit[5], ''), scope)?.manual).toBe(false);
  });

  it('supports another pair of retained sources and an adjacent hands-on request', () => {
    const t = speech
      .replace('CD player', 'tape deck')
      .replace('CDs', 'Tapes')
      .replace(
        visit[7],
        'Client: Add the studio, take the studio away and leave music playing. If you can make me do that twice I’ll remember.',
      );
    const s = scope.replace('CD player', 'tape deck').replace('CDs', 'Tapes');
    expect(keys(t, s)).toEqual(both);
    expect(retainedSources([amps], t, s)?.cd).toBe(false);
    expect(keys(t.replace('Client:', 'Installer:'), s)).toEqual(setup);
  });

  it('requires explicit installer commitments, scoped connections, safe outputs and priced equipment', () => {
    for (const i of [0, 1, 2, 3, 4, 6]) expect(keys(speech.replace(visit[i], '')), 'speech ' + i).toEqual([]);
    for (const i of [0, 1, 2, 3, 4]) expect(keys(speech, scope.replace(work[i], '')), 'scope ' + i).toEqual([]);
    for (const change of [
      'Skip the player setup.',
      'I’ll hook them up myself.',
      'Do not connect those players.',
      'Cancel that.',
      'The old player is digital-only.',
      'Replace the CD player.',
      'The turntable is optional.',
      'The owner will set up the sources.',
      'The player is broken.',
      'Supply only.',
      'Owner: I’ll handle setup.',
      'Client: We’ll hook them up.',
      'Owner: I will set them up.',
      'No labor.',
    ]) {
      expect(keys(speech + '\n' + change), change).toEqual([]);
      expect(keys(speech, scope + ' ' + change), change).toEqual([]);
    }
    for (const line of [
      { ...amps, quantity: 1 },
      { ...amps, priceCents: 0 },
      { ...amps, note: 'Alternative only' },
      { ...amps, note: 'Customer will set up both inputs.' },
      { ...amps, clientSupplied: true as const },
      item('Sonos Amp shelf', { quantity: 2 }),
    ])
      expect(keys(speech, scope, plan(line, speaker))).toEqual([]);
    expect(keys(speech, scope, plan(amps, speaker, item('CD player', { clientSupplied: true })))).toEqual([]);
    expect(keys(speech.replace('Installer: Two', 'Owner: Two'))).toEqual([]);
    expect(keys(speech.replace('We’ll connect', 'We might connect'))).toEqual([]);
    expect(installationLabor(quote(), speech, scope, ['Den'])).toEqual([]);
  });

  it('keeps analog output evidence with its own player and requires separate inputs at the agreed location', () => {
    expect(keys(speech.replace('has left and right outputs', 'is downstairs'))).toEqual([]);
    expect(keys(speech, scope.replace('second amp', 'first amp'))).toEqual([]);
    expect(keys(speech.replace('in the den', 'in the hall'))).toEqual([]);
    expect(keys(speech, scope.replace('in the den', 'in the hall'))).toEqual([]);
    expect(keys(speech, scope.replace('via RCA', 'with a new stereo RCA cable'))).toEqual(both);
    expect(keys(speech, scope.replace('the existing CD player', 'your new CD player'))).toEqual([]);
    expect(keys(speech + ' Use one shared input for both players.')).toEqual([]);
    expect(keys(speech.replace('match levels', 'check power'))).toEqual([]);
    expect(keys(speech.replace('Installer: Sure.', 'Installer: On the cameras.'))).toEqual(setup);
  });

  it('does not bill practice for a demo, unsupported room, conditional offer or declined exercise', () => {
    for (const change of [
      'Skip the lesson.',
      'Training by others.',
      'Only one phone is available.',
      'We’ll learn grouping ourselves.',
    ]) {
      expect(keys(speech + ' ' + change), change).toEqual(setup);
      expect(keys(speech, scope + ' ' + change), change).toEqual(setup);
    }
    for (const t of [
      speech.replace(visit[7], ''),
      speech.replace(visit[8], ''),
      speech.replace('I’ll let', 'I might let'),
      speech.replace('Installer: Sure.', 'Client: Sure.'),
      speech.replace('practice on your own phone', 'watch a demonstration'),
    ])
      expect(keys(t)).toEqual(setup);
    expect(keys(speech, scope.replace('Practice', 'Check'))).toEqual(setup);
    for (const extra of [
      { ...speaker, priceCents: 0 },
      { ...speaker, room: 'Den' },
      { ...speaker, note: 'Optional' },
    ])
      expect(keys(speech, scope, plan(amps, extra))).toEqual(setup);
  });

  it('preserves the single-player lesson with separate sign-ins without adding input setup', () => {
    const visit = [
      'Installer: Your turntable has a built-in preamp.',
      'We can group the rooms for vinyl. Records can continue while you stream in the studio.',
      'Client: We have separate accounts.',
      'Installer: Bring both phones.',
      'Client: Can you show us how to play vinyl in both rooms?',
      'Installer: I will have both of you try it.',
    ].join(' ');
    const reading = [
      'Connect your turntable to the line input.',
      'Use separate accounts on both phones.',
      'Practice grouping the rooms to hear vinyl.',
      'Ungroup them to stream in the studio while the record continues.',
    ].join(' ');
    expect(keys(visit, reading, plan({ ...amps, quantity: 1 }, speaker))).toEqual(['audio-training']);
  });

  it('credits existing manual and catalog time once and holds combined coverage for review', () => {
    const p = quote();
    p.labor.push({ key: 'existing', room: 'Den', description: 'Analog source setup', hours: 0.25, note: '' });
    p.lines.push(item('Audio training', { category: 'Service' }));
    expect(estimateLabor(p, history, speech, scope)).toMatchObject([
      { hours: 0.25, credit: 0.25 },
      { hours: 0, credit: 0.5 },
    ]);
    const combined = quote();
    combined.lines.push(item('Existing players and Sonos lesson', { category: 'Service', laborHoursPerUnit: 1 }));
    estimateLabor(combined, history, speech, scope);
    expect(combined.labor).toEqual([]);
    expect(combined.openQuestions.join(' ')).toContain('combined');
    const manual = quote();
    manual.labor.push({ key: 'paid', room: '', description: 'Analog inputs and music training', hours: 1, note: '' });
    estimateLabor(manual, history, speech, scope);
    expect(manual.labor.map((l) => l.key)).toEqual(['paid']);
  });
});
