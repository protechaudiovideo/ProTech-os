import { describe, expect, it } from 'vitest';
import type { PrewireRoute } from '@shared/schema/consultations';
import { completeRoutes } from '../../server/proposals/consultations/prewire-extraction';

const lead = 'We will supply a six-foot HDMI lead for your Roku.';
const local = 'Everything will stay behind the screen.';
const recap = 'Only one new cable for the Roku.';
function check(transcript: string[], routes: PrewireRoute[] = []) {
  const questions = new Set<string>();
  const result = completeRoutes(routes, transcript, questions);
  return { result, questions: [...questions] };
}

describe('local HDMI recap versus a building cable', () => {
  it.each([
    [lead, local, recap],
    [
      'Installer: Okay, I’ll bring a meter and a half HDMI for the Apple TV.',
      'We watch everything through a streaming app.',
      'The soundbar comes with its own lead.',
      'A short distance, all behind the set.',
      'So just the one new cable for your Apple.',
    ],
    [
      "We'll provide a short HDMI cable for the game console.",
      'The connections are all behind the television.',
      'One new cable for your game console.',
    ],
  ])('does not ask for a building route when the sole lead is local (%s)', (...turns) => {
    expect(check(turns)).toEqual({ result: [], questions: [] });
  });

  it.each([
    [recap],
    [lead, recap],
    [local, recap],
    [lead, 'It might fit behind the screen.', recap],
    [lead, 'Not all behind the set.', recap],
    [lead, 'Nothing at all behind the set.', recap],
    [lead, local, 'One new cable for the office for the Roku.'],
    [lead, local, 'One new cable for the screen and a separate cable for the Roku.'],
    [lead, '', local, recap],
    [lead, 'No, we changed our minds.', local, recap],
    [lead, local, recap, 'I want it routed through the drywall.'],
    [lead, local, recap, 'Feed it into conduit.'],
    [lead, local, recap, 'We may need a network jack there instead.'],
    [lead, local, 'One new cable for the Roku in the office.'],
    [lead, local, 'One new cable for the Apple.'],
    [lead, local, 'One new cable for the game console.'],
    ['Maybe we will supply a short HDMI lead for your Roku.', local, recap],
    ['We will supply a short HDMI lead for your Roku?', local, recap],
    ['On a previous project we will supply a short HDMI lead for your Roku.', local, recap],
    [lead, local, 'Only one new cable for your Apple TV.'],
    [lead, local, 'One new cable for the Roku through the wall.'],
    [lead, local, 'Two new cables for the Roku.'],
    [lead, local, 'One new network cable for the Roku.'],
    ['I might bring a short HDMI lead for the Roku.', local, recap],
    ['We will bring a twenty foot HDMI lead for the Roku.', local, recap],
    ['We will supply a 16-foot HDMI lead for the Roku.', local, recap],
    ['We will supply a 10.2 m HDMI lead for the Roku.', local, recap],
    ['We will supply a 12.5 ft HDMI lead for the Roku.', local, recap],
    [lead, 'Actually, put it inside the wall.', local, recap],
    [lead, local, recap, 'Take it through the ceiling.'],
    [lead, local, recap, 'A new data drop at the desk.'],
    [lead, local, recap, 'We need a new cable for the Apple TV.'],
  ])('preserves unresolved data, ambiguous or routed work (%s)', (...turns) => {
    const { result, questions } = check(turns);
    expect(result).toMatchObject([{ status: 'unknown' }]);
    expect(questions).toHaveLength(1);
  });

  it('leaves an explicit unrelated cable order priced once and preserves an existing hold', () => {
    const pull = 'Pull one Cat 6 cable to the office.';
    const turns = [pull, lead, local, recap];
    const priced = check(turns);
    expect(priced.result).toMatchObject([{ room: 'Office', status: 'new', locations: 1, cablesPerLocation: 1 }]);
    const hold = { ...priced.result[0], room: 'Studio', status: 'unknown' as const };
    expect(check([lead, local, recap], [hold]).result).toEqual([hold]);
  });
});
