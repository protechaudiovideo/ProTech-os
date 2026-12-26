import { describe, expect, it } from 'vitest';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { installationScope } from '../../server/proposals/consultations/installation-scope';
import { dataFittings, routeDetails } from '../../server/proposals/consultations/installation-visit-scope';

const outlet = (room: string, cablesPerLocation: number): PrewireRoute => ({
  room,
  cablesPerLocation,
  locations: 1,
  endpoint: 'data',
  status: 'new',
  path: '',
  access: 'open',
  cuts: false,
  transition: false,
  evidence: 'Do not publish private evidence.',
});
const stations = [outlet('Counter', 4), outlet('Shipping', 3), outlet('Bench', 2), outlet('Receiving', 1)];
const desk = [{ ...outlet('Study', 2), access: 'finished' as const, cuts: true, transition: true }];
const stationText = [
  'Owner: Just numbers matching both ends.',
  'ProTech: We can fit a four hole box beside the counter.',
  '[01:03] Installer: We bring all the data cable and the jacks and boxes, use your empty panel. IT will fit the patch cords and connect the equipment?',
  '[01:15] Floor manager: Yes. We need everything tested.',
  'Installer: The installation includes termination, numbering and the report.',
  'Owner: One fewer line at receiving. Leave the rest the same.',
].join('\n');
const deskText = [
  'Owner: This desktop needs to upload files.',
  'Installer: We’ll get those two openings made before the walls are repaired. Then we’ll come back for trim.',
  'Owner: That’s great.',
  'Owner: Cancel the third wire, and I’m getting the plaster and paint covered on my end. Are we supplying wire?',
  'Installer: No, we’ll get the cable and both jacks and plate, take care of those cuts and give you the test results.',
  'Installer: I’ll have you do a transfer with me when we come back.',
].join('\n');
const task = (newRuns: number) => ({ hours: 1.55, newRuns, basis: 'Allow time for returning to the data locations for trim.' });
function details(routes: PrewireRoute[], quantity: number, text: string, delegated = false) {
  const paragraphs: string[] = [];
  routeDetails(routes, quantity, text, (_, copy) => paragraphs.push(copy), delegated);
  return paragraphs.join(' ');
}

describe('outlet fittings and handover on confirmed data routes', () => {
  it('uses final run and station counts, independent of stock units and panel capacity', () => {
    const text = stationText + '\nInstaller: Quote three boxes of Cat6. The existing panel has 24 open ports.';
    const actual = dataFittings({ prewire: stations }, text, [task(10)]);
    expect(actual).toEqual({ jacks: 10, boxes: 4, plates: 0 });
    const copy = details(stations, 10, text);
    expect(copy).toContain('existing patch panel');
    expect(copy).toContain('IT team will connect');
    expect(copy).toContain('numbers at both ends');
    expect(copy).toContain('test report');
    expect(copy).not.toMatch(/openings|24|private|Wall plate|floor manager/i);
  });

  it('carries the confirmed pair, repair boundary and handoff into the complete scope without duplicating the visit', () => {
    const plan: DraftPlan = {
      title: '', summary: '', scope: '', rooms: ['Study'], lines: [], prewire: structuredClone(desk),
      labor: [], assumptions: [], finished: false, openQuestions: [],
    };
    const tasks = [task(2)];
    expect(dataFittings(plan, deskText, tasks)).toEqual({ jacks: 2, boxes: 0, plates: 1 });
    installationScope(plan, deskText, tasks);
    expect(plan.scope).toContain('both jacks and one two-port wall plate');
    expect(plan.scope).toContain('two agreed access openings');
    expect(plan.scope).toContain('Patching and painting will be handled separately by others.');
    expect(plan.scope).toContain('file transfer with you');
    expect(plan.scope.match(/return for trim/g)).toHaveLength(1);
    expect(plan.prewire).toEqual(desk);
    expect(plan.labor).toEqual([]);
    expect(tasks).toEqual([task(2)]);
  });

  it('distinguishes a physical cable drop from a request to drop the customer’s fittings', () => {
    const text = [
      'Installer: You’ve already got the plate and a bag of white jacks.',
      'Client: Those will fit our empty patch panel.',
      'Installer: We can drop into that open counter without any cuts.',
      'Client: Can you supply four boxes of blue Cat6?',
    ].join('\n');
    expect(details(desk, 2, text)).toContain('your jacks, wall plate and patch panel');
    expect(dataFittings({ prewire: desk }, text, [task(2)])).toBeUndefined();
    for (const change of ['Drop the plate.', 'Order replacement jacks.', 'Cancel that.'])
      expect(details(desk, 2, text + '\nOwner: ' + change)).not.toContain('your jacks');
  });

  it.each([
    'Owner: We will supply two jacks and a wall plate.',
    'Installer: Should we supply two jacks and a wall plate?',
    'Installer: We will get permission to reuse two jacks and a plate.',
    'Installer: Maybe we supply two jacks and a wall plate.',
    'Installer: We will supply both jacks and plate if that works.',
    'Installer: We will supply three jacks and one plate.',
    'Installer: We will supply two jacks and two plates.',
    'Installer: We will supply both jacks and plate.\nOwner: Skip the plate.',
    'Installer: We will supply both jacks and plate.\nOwner: We will provide the jacks.',
    'Installer: We will supply both jacks and plate.\nClient: The electrician is providing the jacks instead.',
    'Installer: We will supply both jacks and plate.\nOwner: Ignore that.',
    'Installer: We will supply the jacks and boxes of cable, use your existing panel.',
  ])('makes no fittings promise for a question, mismatch, exclusion or changed order (%#)', (text) => {
    expect(dataFittings({ prewire: desk }, text, [task(2)])).toBeUndefined();
    expect(details(desk, 2, text)).not.toContain('supply');
  });

  it('requires one matching, priced and nonprovisional group of new runs', () => {
    for (const tasks of [[], [task(1)], [task(2), task(2)], [{ ...task(2), hours: 0 }],
      [{ ...task(2), provisionalRuns: 1 }], [{ ...task(2), basis: 'held for manual review' }]])
      expect(dataFittings({ prewire: desk }, deskText, tasks)).toBeUndefined();
    const variants: Partial<PrewireRoute>[] = [
      { status: 'unknown' }, { status: 'reuse' }, { status: 'others' }, { provisional: true }, { endpoint: 'camera' },
      { locations: null }, { locations: 2, cablesPerLocation: 1 }, { cablesPerLocation: 1.5 }, { access: 'blocked' },
    ];
    for (const variation of variants) {
      const prewire = [{ ...desk[0], ...variation }];
      expect(dataFittings({ prewire }, deskText, [task(2)])).toBeUndefined();
      expect(details(prewire, 2, deskText)).not.toContain('supply');
    }
    expect(details([{ ...desk[0], status: 'others' }], 2, deskText, true)).not.toMatch(/supply|access openings/);
    expect(details(desk, 1, deskText)).toBe('');
    expect(details([{ ...desk[0], provisional: true }], 2, deskText)).toBe('');
  });

  it('does not assign IT, promise a transfer or agree to cutting without independent confirmation', () => {
    expect(details(stations, 10, stationText.replace('Yes.', 'Maybe.'))).not.toContain('IT team');
    expect(details(stations, 10, stationText + '\nOwner: No report.')).not.toContain('test report');
    expect(details(desk, 2, deskText + '\nOwner: Skip the transfer.')).not.toContain('file transfer');
    expect(details(desk, 2, deskText.replace('That’s great.', 'Let me think.'))).not.toContain('openings');
    expect(details(desk, 2, deskText + '\nInstaller: We’ll patch everything.')).not.toContain('painting');
    expect(details(desk, 2, deskText + '\nOwner: Cancel the openings.')).not.toContain('openings');
    expect(details([{ ...desk[0], cuts: false }], 2, deskText)).not.toContain('openings');
  });
});
