import { describe, expect, it } from 'vitest';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';
import { reconcileWiringChecks, confirmedDeviceRooms } from '../../server/proposals/consultations/prewire-confirmed';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';

const common = { locations: 1, cablesPerLocation: 1, cuts: false, transition: false, path: '' };
const transcript = [
  'Ben: One ceiling access point in the Studio.',
  'One access point in the Office.',
  'Two indoor access points.',
  "Those are the only devices we're running new cable to.",
  'Client: Yes.',
  "Ben: We'll pull two new Cat6 home runs from the rack.",
  'One cable per access point.',
  'Both are separate routes through open studs.',
  "We'll terminate both ends, label and test both runs.",
  "Client: That's exactly what I want.",
];
const evidence = transcript.slice(5, 8).join(' ').replace('Ben: ', '');
const devices = ['Studio', 'Office'].map((room, i) => ({
  room,
  ...common,
  status: 'new' as const,
  endpoint: 'ap' as const,
  access: 'open' as const,
  evidence,
  cites: [1 + i, 3, 4, 6, 7, 8, 9],
}));
const verify = (rows: Parameters<typeof verifyPrewire>[0], text: string[]) => {
  const questions = new Set<string>();
  const routes = completeRoutes(verifyPrewire(rows, text, /redacted/i, questions), text, questions);
  return { routes, questions: [...questions] };
};
const review = 'Verify the 2 new cable runs, shared pulls, access and terminations before presentation.';
const other = 'Design review · Confirm safe mounting and adequate power.';
const task = { task: 'Wire', newRuns: 2, hours: 1.2, credit: 0, basis: '' };
function plan(routes: PrewireRoute[], questions = [review, other]): DraftPlan {
  return {
    title: 'Project',
    rooms: [],
    summary: '',
    scope: '',
    assumptions: [],
    finished: false,
    openQuestions: questions,
    lines: [],
    labor: [],
    prewire: routes,
  };
}
describe('settled wiring', () => {
  it('accepts a shared, counted commitment once per independently cited room', () => {
    const { routes, questions } = verify(devices, transcript);
    expect(routes.map((r) => r.room)).toEqual(['Studio', 'Office']);
    expect(questions).toEqual([]);
    const draft = plan(routes);
    reconcileWiringChecks(draft, transcript, [task]);
    expect(draft.openQuestions).toEqual([other]);
  });
  it('does not allocate a second pull on a repeated, uncorroborated, or conflicting room', () => {
    const count = (word: string) => (word.toLowerCase() === 'two' ? 2 : 1);
    for (const text of [
      transcript.map((s) => s.replace('Office', 'Studio')),
      transcript.map((s) => s.replace("Ben: We'll", "Client: We'll")),
      transcript.map((s) => s.replace('Two indoor', 'Three indoor')),
      [...transcript, 'Client: Actually, skip the Studio.'],
      [...transcript, 'Client: Our electrician will pull these.'],
      [...transcript, 'Ben: Change that to three.'],
    ])
      expect(confirmedDeviceRooms(devices, text, count).size).toBe(0);
    expect(confirmedDeviceRooms([...devices, devices[0]], transcript, count).size).toBe(0);
  });
  it('keeps access, termination, provisional and unpriced questions open', () => {
    for (const route of [{ access: 'unknown' as const }, { provisional: true }, { status: 'unknown' as const }]) {
      const draft = plan([{ ...devices[0], ...route }, devices[1]]);
      reconcileWiringChecks(draft, transcript, [task]);
      expect(draft.openQuestions).toContain(review);
    }
    for (const [text, work] of [
      [transcript, { ...task, newRuns: 1 }],
      [transcript, { ...task, provisionalRuns: 1 }],
      [transcript.filter((s) => !s.includes('terminate')), task],
      [transcript, { ...task, hours: 0 }],
    ] as const) {
      const draft = plan(devices);
      reconcileWiringChecks(draft, text, [work]);
      expect(draft.openQuestions).toContain(review);
    }
  });
  it('keeps uncounted tested leads uncounted and respects a later new pull', () => {
    const quote =
      'All the HDMI leads, speaker wires and network cables are already connected. I tested them. They are good to reuse.';
    const text = [
      'Ben: At the Den.',
      ...quote.split(/(?<=\.) /),
      'No rack work or new wiring.',
      'No other rooms, lighting devices or new cable to supply.',
    ];
    const rows = (['display', 'speaker', 'data'] as const).map((endpoint) => ({
      ...common,
      room: 'Den',
      endpoint,
      status: 'reuse' as const,
      locations: null,
      cablesPerLocation: null,
      access: 'finished' as const,
      evidence: quote,
      cites: [1, 2, 3, 4, 5, 6],
    }));
    const { routes, questions } = verify(rows, text);
    expect(routes).toHaveLength(3);
    expect(routes.every((r) => r.status === 'reuse' && !r.cablesPerLocation && !r.locations)).toBe(true);
    expect(questions).toEqual([]);
    const reminder = 'Verify existing or separately supplied dataWire in Den and any contracted installation labor.';
    const draft = plan(routes, [reminder, other]);
    reconcileWiringChecks(draft, text, []);
    expect(draft.openQuestions).toEqual([other]);
    const damaged = plan(routes, [reminder]);
    reconcileWiringChecks(damaged, [...text, 'Ben: One network cable failed.'], []);
    expect(damaged.openQuestions).toContain(reminder);
    expect(
      verify(rows, [...text, "Ben: We'll pull a new Cat6 cable to the office."]).routes.some(
        (r) => r.status !== 'reuse',
      ),
    ).toBe(true);
  });
});
