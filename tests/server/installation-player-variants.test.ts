import { describe, expect, it } from 'vitest';
import type { EstimateHistory } from '@shared/estimating';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { estimateLabor } from '../../server/proposals/consultations/estimate-labor';
import { installationLabor } from '../../server/proposals/consultations/installation-labor';

const history: EstimateHistory = { eligible: 0, matches: [], notes: [], adjustments: [], accessories: [] };
function item(name: string, room = 'Library', hours = 1): DraftLine {
  return {
    key: room + name,
    name,
    room,
    quantity: 1,
    source: 'pricelist',
    sku: name,
    productId: name,
    model: name,
    manufacturer: '',
    system: '',
    category: '',
    laborHoursPerUnit: hours,
    taxable: true,
    priceCents: 10000,
    costCents: 5000,
    msrpCents: null,
    note: '',
    imageUrl: '',
  };
}
function visit(...more: DraftLine[]): DraftPlan {
  return {
    title: '',
    summary: '',
    scope: '',
    lines: [item('55-inch OLED TV'), item('TV tilt mount'), ...more],
    rooms: ['Library'],
    labor: [],
    assumptions: [],
    openQuestions: [],
    finished: false,
  };
}
const work = 'Secure your Apple TV 4K on the shelf. Join Wi-Fi and verify power and volume using your remote.';
const site =
  'Installer: Back in the library. Are we keeping your Apple TV? Owner: Yes. It’s the 4K one. ' +
  'Installer: I’ll get your box back online over Wi-Fi and test volume and power with the Apple remote. ' +
  'We’ll hook your Apple TV back up.';
const lessons =
  'Set the other speaker up and teach us how to group rooms. We’ll make sure you’ve both had a turn with the remote.';
const lessonScope =
  'Demonstrate grouping and separating the rooms. Allow time for both of you to practice with the controls.';
const system = () => visit(item('Sonos Arc'), item('Sonos Move 2', 'Workshop'));
const keys = (p: DraftPlan, t: string, s: string) => installationLabor(p, t, s).map((v) => v.key);

describe('setup of a retained Apple TV without a resolved storage option', () => {
  it('uses the supplied-player allowance once in the agreed room and adds no product', () => {
    const p = visit();
    const before = structuredClone(p.lines);
    const report = estimateLabor(p, history, site, work);
    expect(p.labor).toMatchObject([{ key: 'task-apple-reconnect', room: 'Library', hours: 0.58 }]);
    expect(p.openQuestions.join(' ')).toContain('Verify the supplied Apple TV 4K model');
    expect(p.lines).toEqual(before);
    expect(estimateLabor(p, history, site, work)).toEqual(report);
    expect(p.labor).toHaveLength(1);
    expect(JSON.stringify(p)).not.toContain('Installer');
  });
  it('requires a positive order and a room match in the conversation, even with an exact scope', () => {
    const signed =
      'We will reconnect your Apple TV 4K in the Library and test Wi-Fi, volume and power with the remote.';
    expect(keys(visit(), signed, work)).toEqual(['apple-reconnect']);
    for (const t of [
      signed.replace('Library', 'Study'),
      signed.replace('Library', 'Library upstairs'),
      signed.replace('We will', 'Maybe we will'),
      signed.replace('We will', 'Owner: I will'),
      signed.replace('We will', 'The homeowner will'),
      signed.replace('We will', 'Off the record, we will'),
      signed.replace('We will', 'We will not'),
      signed.replace('We will', 'Will we').replace('.', '?'),
      signed.replace('Apple TV 4K', 'Apple TV 4K remote'),
      signed.replace('Apple TV 4K', 'Apple TV'),
      signed.replace('volume and power', 'volume'),
      signed.replace('reconnect', 'retain'),
      site.replace('4K one', 'HD one'),
      site.replace('Owner: Yes.', 'Installer: Yes.'),
      site.replace('Owner: Yes.', 'Owner: No.'),
      site.replace('Installer: I’ll', 'Owner: I’ll'),
      site.replace('We’ll hook', 'Back in the bedroom. We’ll hook'),
      site.replace('back up.', 'back up in the garage.'),
      site.replace('back up.', 'back up in the Library and move it to the den.'),
    ])
      expect(keys(visit(), t, work), t).toEqual([]);
    expect(keys(visit(), site, work.replace('Secure', 'Keep'))).toEqual([]);
    expect(keys(visit(), site, work.replace('shelf', 'shelf in the bedroom'))).toEqual([]);
    expect(keys(visit(), site, work.replace('Wi-Fi', 'Ethernet'))).toEqual([]);
    expect(keys(visit(), site, work.replace('Join', 'In the theater, join'))).toEqual([]);
    expect(installationLabor(visit(), site, work, ['Library'])).toEqual([]);
  });
  it('distinguishes a new cable from a new player', () => {
    const cable = work.replace('the shelf.', 'the shelf and connect one new 1.5 m HDMI cable.');
    expect(keys(visit(), site, cable)).toEqual(['apple-reconnect']);
    expect(keys(visit(), site + ' Replace the Apple TV.', cable)).toEqual([]);
    expect(keys(visit(), site + ' Buy a new Apple TV instead.', cable)).toEqual([]);
  });
  it.each([
    'Skip the Apple TV.',
    'I’ll hook it up myself.',
    'Forget that.',
    'Cancel the player setup at $200.',
    'We want the Apple TV left alone.',
    'Send that setup to my IT guy.',
    'Do not reconnect the Apple TV.',
    'Actually put that player in the bedroom.',
    'The Apple TV is optional.',
    'No remote setup.',
    'The Apple TV is already connected.',
    'Leave the Apple TV alone.',
    'Owner: I’ll handle it.',
    'Owner: I will move the Apple TV.',
    'Owner: I can reconnect the Apple TV.',
    'Don’t hook it up.',
    'I’ll do that on my own.',
  ])('does not charge after %s', (cancellation) => {
    expect(keys(visit(), site + ' ' + cancellation, work)).toEqual([]);
  });
  it('avoids duplicate player work or an uncertain destination and credits other labor', () => {
    const supplied = { ...item('Apple TV 4K', 'Library', 0.58), priceCents: 0, clientSupplied: true as const };
    for (const p of [
      visit(item('Apple TV 4K')),
      visit(supplied),
      visit(item('Apple TV 4K', 'Game Room')),
      visit(item('Other TV', 'Bedroom')),
      visit({ ...item('Second TV'), clientSupplied: true }),
    ])
      expect(keys(p, site, work)).toEqual([]);
    const p = visit();
    p.labor.push({ key: 'existing', description: 'Apple TV setup', hours: 0.25, room: 'Library', note: '' });
    estimateLabor(p, history, site, work);
    expect(p.labor.find((l) => l.key === 'task-apple-reconnect')?.hours).toBe(0.33);
    const paid = visit({ ...item('Media player setup', 'Library', 0.58), category: 'Service' });
    estimateLabor(paid, history, site, work);
    expect(paid.labor).toEqual([]);
  });
});

describe('hands-on multiroom audio training', () => {
  it('needs independent practice, explicitly requested grouping and more than one priced room', () => {
    expect(keys(system(), lessons, lessonScope)).toEqual(['audio-training']);
    expect(keys(system(), lessons, lessonScope.replace('practice', 'watch'))).toEqual([]);
    expect(keys(system(), lessons.replace('teach us', 'we know'), lessonScope)).toEqual([]);
    expect(keys(system(), lessons.split('.')[0], lessonScope)).toEqual([]);
    expect(keys(visit(item('Sonos Arc'), item('Sonos Move 2')), lessons, lessonScope)).toEqual([]);
    expect(keys(visit(item('Sonos Arc'), item('Sonos Move 2 wall mount', 'Studio')), lessons, lessonScope)).toEqual([]);
    expect(keys(visit(item('Sonos Arc'), item('Sonos Sub Mini', 'Studio')), lessons, lessonScope)).toEqual([]);
    expect(
      keys(visit(item('Sonos Arc'), { ...item('Sonos Move 2', 'Studio'), clientSupplied: true }), lessons, lessonScope),
    ).toEqual([]);
    expect(keys(system(), 'Owner: ' + lessons, lessonScope)).toEqual([]);
    expect(keys(system(), lessons.replace('group rooms', 'group rooms for the shades'), lessonScope)).toEqual([]);
    expect(keys(system(), lessons, lessonScope.replace('controls', 'shade controls'))).toEqual([]);
    expect(
      keys(visit(item('Sonos Arc'), item('Sonos Move 2', 'Studio'), item('Control4 remote')), lessons, lessonScope),
    ).toEqual([]);
  });
  it('can credit an existing lesson and does not bill a general explanation or declined practice', () => {
    const p = system();
    p.labor.push({ key: 'existing', description: 'Audio training', hours: 0.5, room: '', note: '' });
    estimateLabor(p, history, lessons, lessonScope);
    expect(p.labor).toHaveLength(1);
    const included = system();
    included.lines.push({ ...item('Sonos lesson', 'Workshop', 0.5), category: 'Training' });
    estimateLabor(included, history, lessons, lessonScope);
    expect(included.labor).toHaveLength(0);
    for (const s of ['Skip the lesson.', 'No practice needed.', 'I can handle grouping myself.', 'Cancel that.'])
      expect(keys(system(), lessons + ' ' + s, lessonScope), s).toEqual([]);
    expect(keys(system(), lessons, 'Demonstrate the remote and play a song.')).toEqual([]);
  });
  it('never adds a second allowance on top of a combined setup and lesson', () => {
    const p = system();
    const s = work + ' ' + lessonScope;
    const t = site + ' ' + lessons;
    expect(keys(p, t, s)).toEqual(['apple-reconnect', 'audio-training']);
    p.labor.push({ key: 'combo', description: 'Apple TV setup and Sonos lesson', hours: 1, room: '', note: '' });
    estimateLabor(p, history, t, s);
    expect(p.labor).toHaveLength(1);
    const paid = system();
    paid.lines.push({ ...item('Apple TV setup and Sonos lesson', 'Library', 1), category: 'Service' });
    estimateLabor(paid, history, t, s);
    expect(paid.labor).toHaveLength(0);
  });
});
