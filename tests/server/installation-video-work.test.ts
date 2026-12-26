import { describe, expect, it } from 'vitest';
import type { EstimateHistory } from '@shared/estimating';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { estimateLabor } from '../../server/proposals/consultations/estimate-labor';
import { installationScope } from '../../server/proposals/consultations/installation-scope';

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

const request = [
  'Tech: I will set up your Roku in the Library.',
  'I will reconnect your DVD player to the TV.',
  'I will hook up your existing document camera.',
  'I’ll reuse the existing Ethernet cable for your Roku.',
  'I’ll write a card with the input numbers.',
  'Owner: In big writing please.',
  'Tech: We’ll let you practice switching sources.',
  'Customer: Sure.',
  'Tech: I’ll show you how to turn on captions.',
  'I’ll show you how to start and stop sharing photos from your phone.',
  'We measured the space between the door and the drawers.',
].join('\n');
const scope = [
  'Set up your Roku in the Library.',
  'Reconnect your DVD player to the TV.',
  'Connect the existing document camera over HDMI.',
  'Use your existing Ethernet cable for the Roku.',
  'Provide a large-print card with the input numbers.',
  'Practice switching sources.',
  'Show how to turn on subtitles.',
  'Walk through starting and stopping phone photo sharing.',
  'Check screen clearance for the door and drawers.',
  'Private directions. Do not copy reference 7041.',
].join(' ');
const gear = (...more: DraftLine[]) =>
  visit({ ...item('Roku Ultra', 'Library', 0.5), clientSupplied: true, priceCents: 0, costCents: 0 }, ...more);
const work = (p: DraftPlan, text = request, suggestion = scope) => {
  const tasks = estimateLabor(p, history, text, suggestion);
  installationScope(p, text, tasks, [], suggestion);
  return p.labor.filter((t) => t.key.startsWith('task-video')).map((t) => [t.key, t.hours]);
};
const manual = (description: string, hours: number, room = 'Library') => ({
  description,
  hours,
  room,
  note: '',
  key: description,
});
const training = ['task-video-training', 0.5];
const both = [['task-video-inputs', 0.5], training];

describe('retained video service credits, handover and scope', () => {
  it('counts only the additional sources, including practice once across retries', () => {
    const p = gear();
    const original = structuredClone(p.lines);
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(work(p)).toEqual(both);
      expect(p.lines).toEqual(original);
      expect(p.summary).toContain('your disc player');
      expect(p.scope).toContain('your disc player and document camera');
      expect(p.scope).toContain('existing Ethernet');
      expect(p.scope).toContain('large-print guide');
      expect(p.scope).toContain('captions where available');
      expect(p.scope).toContain('stop sharing photos');
      expect(p.scope).toContain('door and drawers');
      expect(p.scope).not.toMatch(/7041|private|walk through the finished work/i);
      expect(p.scope.match(/adjust the volume/g) || []).toHaveLength(1);
    }
  });
  it('omits the withdrawn work after a new decision and does not rely on the old scope', () => {
    const p = gear();
    expect(work(p)).toEqual(both);
    expect(work(p, request + '\nClient: Cancel that.')).toEqual([]);
    expect(p.scope).not.toMatch(/disc player|guide|phone|captions|camera/i);
  });
  it('preserves fully credited work and avoids a second fee', () => {
    const p = gear();
    p.labor.push(manual('Video input setup', 0.5), manual('User training', 0.5));
    expect(work(p)).toEqual([]);
    expect(p.scope).toContain('your disc player and document camera');
    expect(p.scope).toContain('large-print guide');
    expect(p.labor.reduce((h, t) => h + t.hours, 0)).toBe(1);
  });
  it('credits the remainder separately and checks other-room and unknown labor', () => {
    const p = gear();
    p.labor.push(manual('Video source setup', 0.25));
    expect(work(p)).toEqual([['task-video-inputs', 0.25], training]);
    for (const existing of [
      manual('General labor', 1),
      manual('User training', 0.5, 'Kitchen'),
      manual('Video input setup and training', 1),
    ]) {
      const q = gear();
      q.labor.push(existing);
      expect(work(q)).toEqual([]);
      expect(q.scope).not.toMatch(/large-print|disc player|practice|document camera/);
      expect(q.openQuestions.join(' ')).toContain('Reconcile existing standalone labor');
    }
  });
  it('holds rather than stacking on top of a catalog package', () => {
    for (const label of ['Labor for setup', 'Source setup and training']) {
      const p = gear({ ...item(label), category: 'Service' });
      expect(work(p)).toEqual([]);
      expect(p.scope).not.toContain('large-print');
      expect(p.openQuestions.join(' ')).toContain('Verify whether the existing service covers');
    }
    const covered = gear({ ...item('Video input setup', 'Library', 0.5), category: 'Service' });
    expect(work(covered)).toEqual([training]);
    expect(covered.scope).toContain('document camera');
  });
  it('allows only a quarter hour for one additional confirmed source and no time for a routine demo', () => {
    const p = gear();
    const text = request
      .replace('I will hook up your existing document camera.', '')
      .replace('let you practice switching sources', 'test switching sources');
    expect(work(p, text)).toEqual([['task-video-inputs', 0.25]]);
    expect(p.scope).toContain('disc player');
    expect(p.scope).not.toMatch(/document camera|guide|captions|phone/);
  });
  it('cannot bill on the written suggestion alone or when replacing the player', () => {
    expect(work(visit(item('Roku Ultra holder')))).toEqual([]);
    expect(work(visit(item('Roku Ultra')))).toEqual([]);
    expect(work(gear(), '', scope)).toEqual([]);
    expect(work(gear(), request, 'Install a display.')).toEqual([]);
    expect(work(gear(item('Control4 Core controller')))).toEqual([]);
  });
  it('keeps access checks and print size separate from equipment and confirmed teaching', () => {
    for (const edit of ['Owner: Skip the door, it will be gone.', 'We will remove the door.']) {
      const p = gear();
      work(p, request + '\n' + edit);
      expect(p.scope).not.toMatch(/door/);
    }
    const p = gear();
    work(p, request.replace('In big writing please.', 'Thanks.'));
    expect(p.scope).toContain('guide to switching');
    expect(p.scope).not.toContain('large-print');
    const q = gear(item('65-inch OLED TV', 'Office', 1));
    work(q);
    expect(q.scope).not.toContain('door and drawers');
  });
});
