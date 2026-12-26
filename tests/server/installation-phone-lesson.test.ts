import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { estimateLabor } from '../../server/proposals/consultations/estimate-labor';
import { installationLabor } from '../../server/proposals/consultations/installation-labor';
import { guidedPhonePlayback } from '../../server/proposals/consultations/installation-listening';

function item(name: string, room: string): DraftLine {
  return {
    name,
    room,
    sku: name,
    model: name,
    productId: name,
    source: 'catalog',
    key: room + name,
    category: 'Music',
    manufacturer: 'Sonos',
    system: 'Audio',
    quantity: 1,
    priceCents: 25000,
    costCents: 13000,
    laborHoursPerUnit: 0.5,
    taxable: true,
    msrpCents: null,
    note: '',
    imageUrl: '',
  };
}
const second = item('Sonos Era 300', 'Studio');
function quote(...extra: DraftLine[]): DraftPlan {
  return {
    title: '',
    summary: '',
    scope: '',
    assumptions: [],
    rooms: [],
    labor: [],
    openQuestions: [],
    finished: true,
    lines: [item('Sonos One', 'Library'), ...extra],
  };
}
const visit = [
  'Technician: Bring both phones so we can practice together.',
  'We will start music in one room, group the rooms, lower just the studio volume, then ungroup the studio.',
  'I’ll let each of you try it.',
  'Client: We’ll both be there for the phone lesson.',
];
const reading = [
  'Practice on both phones.',
  'Start music in the library, add the studio and lower its volume independently.',
  'Ungroup the studio while the music continues in the library.',
];
const transcript = visit.join(' ');
const scope = reading.join(' ');
const tasks = (text = transcript, work = scope, plan = quote(second)) => installationLabor(plan, text, work);

describe('agreed phone practice with independent room volume', () => {
  it('counts the lesson once and credits catalog and manual instruction', () => {
    expect(tasks(transcript + ' ' + transcript)).toMatchObject([{ key: 'audio-training', target: 0.5 }]);
    const history = { eligible: 0, matches: [], notes: [], adjustments: [], accessories: [] };
    const p = quote(second, { ...item('Music training', 'Library'), category: 'Service', laborHoursPerUnit: 0.25 });
    p.labor.push({ key: 'paid', room: '', description: 'Sonos lesson', note: '', hours: 0.25 });
    expect(estimateLabor(p, history, transcript, scope)).toMatchObject([{ hours: 0, credit: 0.5 }]);
    expect(p.labor.map((l) => l.key)).toEqual(['paid']);
  });

  it('accepts a two-person session after attendance is confirmed, including multi-sentence instructions', () => {
    const steps = [
      '[00:01] Guide: You can forget it’s under the desk.',
      '[00:05] Guide: If she’s here we’ll do it together on both phones.',
      'Select the rooms you want playing together.',
      'Client: Can I stop just one room?',
      'Guide: Yes. We’ll practice doing that.',
      'We’ll start in the office, bring the loft in, turn the loft down by itself, then take it off and stop it.',
      'I’ll have you do it.',
    ].join(' ');
    const work =
      'Walk both of you through the app on your own phones. Practice starting music, adding the loft, adjusting just its volume and ungrouping the rooms.';
    const agreed = steps + ' Client: I’ll make sure we’re both around for our phone lesson.';
    expect(tasks(steps, work)).toEqual([]);
    expect(guidedPhonePlayback(agreed)).toBe(true);
    expect(tasks(agreed, work)).toMatchObject([{ key: 'audio-training' }]);
    expect(tasks(agreed.replace('If she’s here', 'If time permits'), work)).toEqual([]);
  });

  it('requires all commitments from separate speakers and corresponding priced rooms', () => {
    for (const s of visit) expect(tasks(transcript.replace(s, '')), s).toEqual([]);
    for (const s of reading) expect(tasks(transcript, scope.replace(s, '')), s).toEqual([]);
    for (const change of [
      transcript.replace('I’ll let', 'I might let'),
      transcript.replace('Technician:', 'Homeowner:'),
      transcript.replace('Client:', 'Technician:'),
      transcript.replace('We’ll both be there', 'Maybe we’ll both be there'),
      transcript.replace('We’ll both be there', 'We’ll both be out of town'),
      transcript.replace('We’ll both be there', 'We’ll see if we can both be there'),
      transcript.replace('lower just the studio volume', 'adjust the volume'),
      transcript.replace('group the rooms,', 'check a speaker,'),
      transcript.replace('ungroup the studio', 'pause the song'),
      transcript.replace('try it', 'watch the demo'),
    ])
      expect(tasks(change), change).toEqual([]);
    for (const change of [
      scope.replace('Practice', 'Sign in'),
      scope.replace('independently', ''),
      scope.replace('add the studio', 'check the studio'),
    ])
      expect(tasks(transcript, change), change).toEqual([]);
    for (const stub of [
      { ...second, priceCents: 0 },
      { ...second, note: 'Alternative' },
      { ...second, room: 'Library' },
      item('Sonos Era stand', 'Loft'),
    ])
      expect(tasks(transcript, scope, quote(stub))).toEqual([]);
    expect(tasks(transcript, scope, quote(second, item('Control4 Core', 'Library')))).toEqual([]);
  });

  it('honors cancellation or reassignment in either source', () => {
    for (const s of [
      'Cancel the lesson.',
      'Skip that.',
      'Forget it.',
      'He won’t be there after all.',
      'I’ll teach her.',
      'Training by others.',
      'Just me this time.',
      'We’ll learn it ourselves.',
      'We’ll handle the phone lesson.',
      'Only one phone is available.',
      'The walkthrough is optional.',
      'We’ll postpone the lesson.',
      'No installation.',
      'Internal: add training.',
    ]) {
      expect(tasks(transcript + ' ' + s), s).toEqual([]);
      expect(tasks(transcript, scope + ' ' + s), s).toEqual([]);
    }
  });
});
