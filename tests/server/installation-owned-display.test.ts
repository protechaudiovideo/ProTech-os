import { expect, it } from 'vitest';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { ownedDisplay } from '../../server/proposals/consultations/installation-owned-display';

const evidence = 'The HDMI cable worked during our test.';
const route: PrewireRoute = {
  room: 'Studio',
  endpoint: 'display',
  status: 'unknown',
  locations: null,
  cablesPerLocation: null,
  path: '',
  access: 'unknown',
  cuts: false,
  transition: false,
  evidence,
};
const make = (): DraftPlan => ({
  title: 'Studio TV',
  summary: 'Rehang the TV on your bracket.',
  scope: 'Mount the screen using the existing bracket. Connect your streaming player using HDMI.',
  assumptions: [],
  rooms: ['Studio'],
  lines: [],
  labor: [],
  finished: false,
  openQuestions: ['Verify mount fit and load rating.'],
  prewire: [{ ...route }],
});
const source = [
  '[00:10] Owner: Here in the studio I own the television. The bracket is mine.',
  '[00:26] Installer: The wall mount fits your screen. The blocking is solid and the outlet is ready.',
  '[00:33] Owner: I have a streaming player. ' + evidence,
  '[00:45] Installer: We will hang your TV on your bracket. Reuse the HDMI and existing power. Reconnect the player and test video and audio.',
  '[00:52] Owner: Please do.',
].join('\n');

it('uses independent installation evidence, with no duration or model required and no mutation', () => {
  const p = make(),
    saved = structuredClone(p);
  const result = ownedDisplay(p, source);
  expect(result).toMatchObject({ room: 'Studio', workRoutes: [{ ...route, status: 'reuse' }] });
  expect(result?.scope).toMatch(/fit.*backing.*existing outlet.*HDMI.*picture and sound/);
  expect(result?.scope).not.toMatch(/price|hours?|new cable|electrical|load rating|rate/i);
  expect(p).toEqual(saved);
  expect(result?.workRoutes[0]).not.toBe(p.prewire![0]);
});
it('accepts follow-up ownership statements and a clearly dropped secondary request', () => {
  const text =
    source
      .replace(
        'I own the television. The bracket is mine.',
        "there is a 48-inch display. I bought it. The bracket is here. It's mine.",
      )
      .replace('Please do.', 'Could you also add a shelf?') + '\nOwner: Skip the shelf. Go ahead with the TV.';
  const p = make();
  p.prewire = [{ ...route, status: 'reuse', locations: 1, cablesPerLocation: 1 }];
  expect(ownedDisplay(p, text)?.workRoutes).toEqual(p.prewire);
  expect(ownedDisplay(p, text)?.scope).not.toMatch(/shelf/);
});
it.each([
  ['I own the television.', 'I might buy the television.'],
  ['I own the television.', 'I own the Apple TV.'],
  ['I own the television.', 'I own the TV mount.'],
  ['The bracket is mine.', 'I need to buy the bracket for my TV.'],
  ['The wall mount fits your screen.', 'The wall mount is wrong. The box fits.'],
  ['Please do.', 'Yes. Need you to move the power jack.'],
  ['Please do.', 'Please add a data line.'],
  ['Please do.', 'Please do. We already installed this yesterday.'],
  ['Please do.', 'Yes, only if it is safe.'],
  ['Please do.', 'Yes but it was intermittent yesterday.'],
  ['The bracket is mine.', 'I need a bracket.'],
  ['The bracket is mine.', 'I do not have the bracket.'],
  ['The wall mount fits your screen.', 'Can you check the wall mount fit?'],
  ['The wall mount fits your screen.', 'The mount is not compatible.'],
  ['The blocking is solid', 'Is there blocking?'],
  ['The blocking is solid', 'There is no backing'],
  ['the outlet is ready.', 'we need to move the outlet.'],
  ['I have a streaming player.', 'I want a new box.'],
  [evidence, 'The cable was here.'],
  ['Reuse the HDMI and existing power.', 'Install new cable and power.'],
  ['We will hang', 'We might hang'],
  ['We will hang', 'You will hang'],
  ['Reconnect the player', 'Leave the player alone'],
  ['test video and audio.', 'look at the wall.'],
  ['Please do.', 'Maybe later.'],
  ['Please do.', 'Please do, but only if it works.'],
  ['Please do.', 'Sounds good. I will do it myself.'],
  ['Please do.', 'Skip the TV. Please do the shelf.'],
  ['Please do.', 'Yes. We already paid for this visit.'],
  ['Please do.', 'Yes. Add an outlet.'],
  ['Please do.', 'Yes. Include a second TV.'],
  ['Please do.', 'Yes. Return trip to set up a speaker.'],
  ['Please do.', 'Go ahead. Supply the cables.'],
  ['Please do.', 'Yes. Can you add a shelf?'],
  ['Please do.', 'Yes. Can you also add a camera?'],
  ['Please do.', 'Yes. Charge for another room.'],
  ['studio', 'garage'],
])('does not transfer consent past a missing or conflicting fact (%#)', (a, b) => {
  expect(ownedDisplay(make(), source.replace(a, b))).toBeUndefined();
});
it('requires a cited working HDMI and holds mixed or already priced work', () => {
  const p = make();
  for (const changed of [
    { status: 'new' as const },
    { status: 'others' as const },
    { endpoint: 'data' as const },
    { room: 'Attic' },
    { cuts: true },
    { transition: true },
    { provisional: true },
    { path: 'Above ceiling' },
    { locations: 2 },
    { cablesPerLocation: 2 },
    { evidence: 'That is HDMI.' },
    { access: 'blocked' as const },
  ])
    expect(ownedDisplay({ ...p, prewire: [{ ...route, ...changed }] }, source)).toBeUndefined();
  for (const change of [
    { prewire: [] },
    { prewire: [route, route] },
    { rooms: ['Lobby'] },
    { scope: p.scope + ' Install a new cable.' },
    { scope: p.scope + ' Add a shelf.' },
    { scope: p.scope + ' Install a 70-inch TV.' },
    { pendingProducts: [{ name: 'New mount', query: 'mount', status: 'needs_match' as const }] },
    { labor: [{ key: 'manual', room: 'Studio', description: 'Existing setup', hours: 1, note: '' }] },
  ])
    expect(ownedDisplay({ ...p, ...change }, source)).toBeUndefined();
  const negative = { ...route, evidence: "The HDMI didn't work." };
  expect(ownedDisplay({ ...p, prewire: [negative] }, source.replace(evidence, negative.evidence))).toBeUndefined();
  const broken = { ...route, evidence: 'The HDMI cable failed.' };
  expect(ownedDisplay({ ...p, prewire: [broken] }, source.replace(evidence, broken.evidence))).toBeUndefined();
});
